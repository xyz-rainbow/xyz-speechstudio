from __future__ import annotations

import argparse
import asyncio
import json
import os
import socket
import sys
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Optional

parser = argparse.ArgumentParser(description="faster-whisper isolated STT worker")
parser.add_argument("--device", choices=["gpu", "cpu"], default="gpu")
args, _ = parser.parse_known_args()

# Ensure nvidia/*/bin DLLs inside this venv are discoverable by CTranslate2 on Windows.
# Use Path.iterdir() instead of glob.glob() because bracket chars ([🛠️]) break glob wildcards.
nvidia_root = Path(sys.prefix) / "Lib" / "site-packages" / "nvidia"
if sys.platform == "win32" and nvidia_root.is_dir():
    for pkg_dir in nvidia_root.iterdir():
        bin_dir = pkg_dir / "bin"
        if bin_dir.is_dir():
            bin_str = str(bin_dir)
            if hasattr(os, "add_dll_directory"):
                os.add_dll_directory(bin_str)
            os.environ["PATH"] = bin_str + os.pathsep + os.environ.get("PATH", "")

if args.device == "cpu":
    os.environ["CUDA_VISIBLE_DEVICES"] = ""

import numpy as np
import uvicorn
from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from faster_whisper import WhisperModel
from pydantic import BaseModel

state: dict = {
    "model": None,
    "model_size": "",
    "compute_type": "",
    "port": 0,
    "pid": os.getpid(),
}


class LoadSttRequest(BaseModel):
    model_size: str = "base"
    compute_type: Optional[str] = None
    download_root: str = ""


class TranscribeRequest(BaseModel):
    audio_path: str
    language: Optional[str] = None
    vad_filter: bool = True


@asynccontextmanager
async def lifespan(app: FastAPI):
    print(
        json.dumps(
            {
                "port": state["port"],
                "worker": "stt",
                "device": args.device,
                "pid": state["pid"],
            }
        ),
        flush=True,
    )
    yield
    state["model"] = None


app = FastAPI(title="STT Worker (faster-whisper)", lifespan=lifespan)


@app.get("/health")
def health():
    return {
        "ok": True,
        "worker": "stt",
        "device": args.device,
        "pid": state["pid"],
        "loaded": state["model"] is not None,
        "model_size": state["model_size"],
        "compute_type": state["compute_type"],
    }


@app.post("/load")
def load_model(req: LoadSttRequest):
    t0 = time.perf_counter()
    ctype = req.compute_type or ("int8_float16" if args.device == "gpu" else "int8")
    if (
        state["model"] is not None
        and state["model_size"] == req.model_size
        and state["compute_type"] == ctype
    ):
        return {"loaded": True, "cached": True, "elapsed_s": 0.0}

    state["model"] = None
    dev = "cuda" if args.device == "gpu" else "cpu"
    dl_root = Path(req.download_root) if req.download_root else None
    if dl_root:
        dl_root.mkdir(parents=True, exist_ok=True)

    state["model"] = WhisperModel(
        req.model_size,
        device=dev,
        compute_type=ctype,
        download_root=str(dl_root) if dl_root else None,
    )
    state["model_size"] = req.model_size
    state["compute_type"] = ctype
    return {"loaded": True, "cached": False, "elapsed_s": round(time.perf_counter() - t0, 3)}


@app.post("/transcribe")
def transcribe(req: TranscribeRequest):
    model: WhisperModel | None = state["model"]
    if model is None:
        raise HTTPException(status_code=400, detail="STT model is not loaded yet.")

    audio_p = Path(req.audio_path)
    if not audio_p.exists():
        raise HTTPException(status_code=404, detail=f"Audio file not found: {audio_p}")

    lang = req.language.strip() if req.language and req.language.strip() and req.language.lower() != "auto" else None
    t0 = time.perf_counter()
    try:
        segments_iter, info = model.transcribe(
            str(audio_p),
            language=lang,
            vad_filter=req.vad_filter,
        )
        segments = [
            {"start": round(s.start, 2), "end": round(s.end, 2), "text": s.text.strip()}
            for s in segments_iter
            if s.text.strip()
        ]
    except ValueError as exc:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid STT language '{lang}': {exc}. Use ISO codes (es, en) or omit for auto-detect.",
        ) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Faster-Whisper transcribe failed: {exc}") from exc
    full_text = " ".join(s["text"] for s in segments).strip()
    elapsed = time.perf_counter() - t0

    return {
        "text": full_text,
        "language": info.language,
        "duration_s": round(float(info.duration), 2),
        "elapsed_s": round(elapsed, 3),
        "segments": segments,
    }


# Loopback / compressed app audio is quieter than mic input; keep the gate soft.
STREAM_VOICE_RMS = 0.004
STREAM_MIN_BYTES = int(16000 * 0.35) * 2  # ~0.35 s of 16 kHz mono s16le
# Wait longer before the first auto language lock so short noisy clips don't pin English.
STREAM_LANG_LOCK_BYTES = int(16000 * 1.2) * 2
STREAM_PARTIAL_SECONDS = 0.7
STREAM_PAUSE_SECONDS = 0.4


def _transcribe_pcm(pcm: bytes, language: str | None) -> tuple[str, Optional[str]]:
    model: WhisperModel | None = state["model"]
    if model is None or len(pcm) < 1600:
        return "", None
    audio = np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768.0
    # Captions already RMS-gates speech; Silero VAD often drops loopback clips to empty.
    segments_iter, info = model.transcribe(
        audio,
        language=language,
        vad_filter=False,
        beam_size=1,
        condition_on_previous_text=False,
        without_timestamps=True,
    )
    text = " ".join(segment.text.strip() for segment in segments_iter if segment.text.strip()).strip()
    detected = getattr(info, "language", None)
    return text, (str(detected) if detected else None)


@app.websocket("/stream")
async def stream_audio(ws: WebSocket):
    """100 ms PCM frames in, partial/final text out (0.2.3-style refining partials).

    Keep draining the socket while Whisper runs (avoids TCP/mutex deadlock), but always
    queue the *latest* PCM snapshot so partials keep auto-correcting like before.
    Language starts as ``auto`` and locks to the first stable detection for the session.
    """
    await ws.accept()
    if state["model"] is None:
        await ws.send_text(json.dumps({"type": "error", "text": "STT model is not loaded yet."}))
        await ws.close()
        return

    language: str | None = None  # None == auto until locked
    language_locked = False
    want_auto = True
    pcm = bytearray()
    speech = False
    last_voice = 0.0
    last_partial = 0.0
    loop = asyncio.get_running_loop()
    transcribe_lock = asyncio.Lock()
    inflight: set[asyncio.Task] = set()
    pending: dict[str, bytes | None] = {"partial": None, "final": None}

    async def run_clip(kind: str, payload: bytes) -> None:
        nonlocal language, language_locked
        if len(payload) < STREAM_MIN_BYTES:
            return
        async with transcribe_lock:
            try:
                text, detected = await asyncio.to_thread(_transcribe_pcm, payload, language)
            except Exception as exc:
                await ws.send_text(json.dumps({"type": "error", "text": str(exc)}))
                return
            if (
                want_auto
                and not language_locked
                and detected
                and len(payload) >= STREAM_LANG_LOCK_BYTES
                and text
            ):
                language = detected
                language_locked = True
            if text:
                await ws.send_text(json.dumps({"type": kind, "text": text}, ensure_ascii=False))

    def pump_pending(_task: asyncio.Task | None = None) -> None:
        if _task is not None:
            inflight.discard(_task)
        if transcribe_lock.locked():
            return
        final_payload = pending.get("final")
        if isinstance(final_payload, (bytes, bytearray)):
            pending["final"] = None
            pending["partial"] = None
            task = asyncio.create_task(run_clip("final", bytes(final_payload)))
            inflight.add(task)
            task.add_done_callback(pump_pending)
            return
        partial_payload = pending.get("partial")
        if isinstance(partial_payload, (bytes, bytearray)):
            pending["partial"] = None
            task = asyncio.create_task(run_clip("partial", bytes(partial_payload)))
            inflight.add(task)
            task.add_done_callback(pump_pending)

    def schedule_clip(kind: str, payload: bytes) -> None:
        # Always keep the newest snapshot (refining captions / autocorrect).
        pending[kind] = payload
        if kind == "final":
            pending["partial"] = None
        pump_pending()

    try:
        while True:
            message = await ws.receive()
            if message.get("type") == "websocket.disconnect":
                break
            if message.get("text"):
                try:
                    body = json.loads(message["text"])
                except json.JSONDecodeError:
                    continue
                if body.get("type") == "start":
                    raw = str(body.get("language") or "").strip()
                    want_auto = not raw or raw.lower() == "auto"
                    language = None if want_auto else raw
                    language_locked = not want_auto
                elif body.get("type") == "stop":
                    if speech and pcm:
                        schedule_clip("final", bytes(pcm))
                    # Flush queued work.
                    while pending["partial"] is not None or pending["final"] is not None or inflight:
                        pump_pending()
                        if inflight:
                            await asyncio.gather(*list(inflight), return_exceptions=True)
                        else:
                            break
                    break
                continue
            chunk = message.get("bytes")
            if not chunk:
                continue
            pcm.extend(chunk)
            now = loop.time()
            samples = np.frombuffer(chunk, dtype=np.int16).astype(np.float32) / 32768.0
            loud = float(np.sqrt(np.mean(samples * samples))) if samples.size else 0.0
            if loud >= STREAM_VOICE_RMS:
                speech = True
                last_voice = now
                if last_partial == 0.0:
                    last_partial = now
            if not speech:
                if len(pcm) > 32000:
                    del pcm[:-16000]
                continue
            seconds = len(pcm) / 32000
            if now - last_partial >= STREAM_PARTIAL_SECONDS and seconds >= 0.3:
                last_partial = now
                schedule_clip("partial", bytes(pcm))
            elif now - last_voice >= STREAM_PAUSE_SECONDS and seconds >= 0.3:
                snapshot = bytes(pcm)
                pcm.clear()
                speech = False
                last_partial = 0.0
                schedule_clip("final", snapshot)
            if len(pcm) > 16000 * 20 * 2:
                del pcm[: 16000 * 5 * 2]
    except WebSocketDisconnect:
        return
    finally:
        for task in list(inflight):
            if not task.done():
                task.cancel()


if __name__ == "__main__":
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    sock.listen(128)
    state["port"] = sock.getsockname()[1]
    config = uvicorn.Config(
        app,
        host="127.0.0.1",
        port=state["port"],
        log_level="warning",
        access_log=False,
    )
    server = uvicorn.Server(config)
    asyncio.run(server.serve(sockets=[sock]))
