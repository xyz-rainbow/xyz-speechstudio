"""STT worker /stream must keep draining PCM while Whisper runs (no receive-loop stall)."""

from __future__ import annotations

import asyncio
import importlib.util
import json
import math
import struct
import sys
import threading
from types import ModuleType

import pytest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))


@pytest.fixture
def isolated_stt_worker(monkeypatch):
    """Load fresh worker globals without importing or constructing real Whisper."""
    stub = ModuleType("faster_whisper")

    def unused_whisper(*args, **kwargs):
        raise AssertionError("Synthetic streaming tests must not construct Whisper")

    stub.WhisperModel = unused_whisper
    path = ROOT / "backend" / "workers" / "stt_worker.py"
    spec = importlib.util.spec_from_file_location("_synthetic_stt_worker", path)
    assert spec is not None and spec.loader is not None
    worker = importlib.util.module_from_spec(spec)
    with monkeypatch.context() as scope:
        scope.setitem(sys.modules, "faster_whisper", stub)
        scope.setattr(sys, "argv", [str(path)])
        spec.loader.exec_module(worker)
    return worker


def _sine_pcm(seconds: float = 1.2, sr: int = 16000, freq: float = 220.0, amp: float = 0.25) -> bytes:
    n = int(sr * seconds)
    out = bytearray()
    for i in range(n):
        sample = int(max(-1.0, min(1.0, amp * math.sin(2 * math.pi * freq * i / sr))) * 32767)
        out.extend(struct.pack("<h", sample))
    return bytes(out)


def test_stream_schedules_without_blocking_receive(monkeypatch, isolated_stt_worker):
    stt_worker = isolated_stt_worker

    # Fake a loaded model so /stream accepts the socket.
    monkeypatch.setitem(stt_worker.state, "model", object())
    # Open a partial window on the first voiced block, independent of wall-clock delay.
    monkeypatch.setattr(stt_worker, "STREAM_PARTIAL_SECONDS", 0.0)

    receive_count = {"n": 0}
    sent: list[dict] = []
    drained = asyncio.Event()
    inference_started = threading.Event()
    release_inference = threading.Event()
    observed_receive_while_processing: list[bool] = []

    class FakeWS:
        async def accept(self):
            return None

        async def send_text(self, text: str):
            sent.append(json.loads(text))

        async def close(self):
            return None

        async def receive(self):
            receive_count["n"] += 1
            if receive_count["n"] == 1:
                return {"type": "websocket.receive", "text": json.dumps({"type": "start", "language": "auto"})}
            if receive_count["n"] == 2:
                return {"type": "websocket.receive", "bytes": _sine_pcm(1.0)}
            if receive_count["n"] < 12:
                await asyncio.sleep(0.01)
                return {"type": "websocket.receive", "bytes": _sine_pcm(0.1, amp=0.2)}
            assert await asyncio.to_thread(inference_started.wait, 1.0), "transcription never started"
            release_inference.set()
            drained.set()
            return {"type": "websocket.receive", "text": json.dumps({"type": "stop"})}

    def fake_transcribe_pcm(pcm: bytes, language: str | None):
        inference_started.set()
        observed_receive_while_processing.append(release_inference.wait(timeout=2.0))
        return "hello captions", "es"

    monkeypatch.setattr(stt_worker, "_transcribe_pcm", fake_transcribe_pcm)

    async def run() -> None:
        ws = FakeWS()
        task = asyncio.create_task(stt_worker.stream_audio(ws))
        await asyncio.wait_for(drained.wait(), timeout=3.0)
        await asyncio.wait_for(task, timeout=3.0)

    asyncio.run(run())

    assert receive_count["n"] >= 12
    assert observed_receive_while_processing and observed_receive_while_processing[0]
    finals = [m for m in sent if m.get("type") in ("partial", "final") and m.get("text")]
    assert finals, f"expected caption text, got {sent!r}"


def test_stream_voice_rms_matches_capture_peak_gate(isolated_stt_worker):
    assert isolated_stt_worker.STREAM_VOICE_RMS <= 0.004 + 1e-9
