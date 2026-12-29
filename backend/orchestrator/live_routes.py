"""FastAPI routes for managed runtimes, unified LLMs, VRAM planning, and Live S2S sessions."""

from __future__ import annotations

import asyncio
import json
import os
import re
import time
import uuid
from pathlib import Path
from typing import Any, Literal, Optional

import threading

import httpx
import websockets
from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.routing import APIRoute
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field

from . import downloader, profiles
from .catalog_capabilities import default_parameter_schema_for_engine
from .config import DATA_DIR, DEFAULT_TMP_DIR, load_settings, resolved_models_dir
from .persistence import write_json_atomic
from .default_live_preset import default_live_preset
from .runtimes import (
    llama_cpp_manager,
    llm_registry,
    runtime_manager,
    speech_cpp_manager,
    vram_arbiter,
)
from .runtimes.llm import LlmProviderId
from .runtimes.lmstudio_downloads import LMStudioDownloads, LMStudioDownloadError
from .runtimes.manager import ManagedEngine
from .runtimes.vram_arbiter import query_gpu_info
from .supervisor import InsufficientVramError, LiveCaptionsProtectedError, query_nvidia_vram

router = APIRouter(tags=["live"])

_PRESET_ID_RE = re.compile(r"[^a-z0-9_-]+")
_ALLOWED_AVATAR_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".gif"}


def _presets_dir() -> Path:
    d = DATA_DIR / "live_presets"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _presets_index_path() -> Path:
    return _presets_dir() / "presets.json"


def _load_presets() -> list[dict[str, Any]]:
    idx = _presets_index_path()
    if not idx.is_file():
        return [default_live_preset()]
    try:
        raw = json.loads(idx.read_text(encoding="utf-8"))
        return raw if isinstance(raw, list) else []
    except Exception:
        return []


def _save_presets(items: list[dict[str, Any]]) -> None:
    write_json_atomic(_presets_index_path(), items)


def _safe_preset_id(raw: str) -> str:
    cleaned = _PRESET_ID_RE.sub("-", (raw or "").strip().lower()).strip("-")
    return cleaned or f"preset-{uuid.uuid4().hex[:8]}"


def _resolve_model_gguf(settings, model_id: str, expected_kind: Literal["live", "llm"], quant_id: Optional[str] = None) -> tuple[downloader.CatalogModelEntry, Path, int]:
    catalog = downloader.build_catalog(settings)
    entry = next((m for m in catalog if m.id == model_id and m.kind == expected_kind), None)
    if entry is None:
        raise FileNotFoundError(f"Unknown {expected_kind} model: {model_id}")
    if entry.download_only:
        raise HTTPException(status_code=501, detail="These weights are downloadable, but local runtime compatibility is not verified.")
    if not entry.installed or not entry.install_dir:
        raise FileNotFoundError(f"Model is not installed locally: {model_id}")

    install_dir = Path(entry.install_dir)
    chosen_quant = next((q for q in entry.quants if q.id == quant_id), None) if quant_id else None
    if chosen_quant is None and entry.installed_quant:
        chosen_quant = next((q for q in entry.quants if q.id == entry.installed_quant), None)
    if chosen_quant is None and entry.quants:
        chosen_quant = next((q for q in entry.quants if q.id in entry.installed_quants), entry.quants[0])

    gguf_path: Optional[Path] = None
    if chosen_quant and chosen_quant.files:
        for fn in chosen_quant.files:
            candidate = install_dir / fn
            if candidate.is_file() and candidate.suffix.lower() == ".gguf":
                gguf_path = candidate
                break
    if gguf_path is None:
        hits = sorted(install_dir.rglob("*.gguf"))
        if hits:
            gguf_path = hits[0]
    if gguf_path is None:
        raise FileNotFoundError(f"No .gguf weight file found for model '{model_id}' in {install_dir}")

    vram_est = int((chosen_quant.vram_mib if chosen_quant else entry.vram_mib) or (4600 if expected_kind == "live" else 2800))
    return entry, gguf_path, vram_est


class LlmTestRequest(BaseModel):
    provider: Optional[LlmProviderId] = None
    model: Optional[str] = None


class LlmLoadRequest(BaseModel):
    model_id: str
    quant_id: Optional[str] = None
    device: Literal["gpu", "cpu"] = "gpu"
    ctx_size: int = Field(default=4096, ge=512, le=32768)
    force_stop_captions: bool = False


class LlmUnloadRequest(BaseModel):
    provider: Optional[LlmProviderId] = None
    model: Optional[str] = None


class OllamaPullRequest(BaseModel):
    model: str


class OllamaRegisterGgufRequest(BaseModel):
    name: str
    model_id: Optional[str] = None
    gguf_path: Optional[str] = None
    quant_id: Optional[str] = None


class VramPlanRequest(BaseModel):
    mode: Literal["session", "live_call"] = "session"
    live_vram_mib: int = 0
    stt_vram_mib: int = 0
    llm_vram_mib: int = 0
    tts_vram_mib: int = 0


class LivePresetPayload(BaseModel):
    id: Optional[str] = None
    name: str
    mode: Literal["session", "live_call"] = "session"
    model_id: str = ""
    quant_id: str = ""
    profile_id: str = ""
    params: dict[str, Any] = Field(default_factory=dict)


class LiveSessionStartRequest(BaseModel):
    model_id: str
    quant_id: Optional[str] = None
    device: Literal["gpu", "cpu"] = "gpu"
    profile_id: Optional[str] = None
    params: dict[str, Any] = Field(default_factory=dict)
    force_stop_captions: bool = False


class LiveCallChatRequest(BaseModel):
    messages: list[dict[str, str]] = Field(default_factory=list)
    system_prompt: str = ""
    language: str = "auto"
    reaction: Optional[str] = None
    speak_first: bool = False
    provider: Optional[LlmProviderId] = None
    model: Optional[str] = None
    temperature: float = Field(default=0.7, ge=0.0, le=2.0)
    top_p: float = Field(default=0.9, ge=0.05, le=1.0)
    max_tokens: int = Field(default=220, ge=16, le=4096)


_CLAUSE_BOUNDARY_RE = re.compile(r"([.!?;:\n]+)(?:\s+|$)")
_SILENT_TOKEN = "[SILENT]"


def pop_spoken_clauses(buffer: str, *, min_len: int = 18, final: bool = False) -> tuple[list[str], str]:
    """Extract speakable clauses from a streaming LLM text buffer."""
    clauses: list[str] = []
    remaining = buffer
    while True:
        match = _CLAUSE_BOUNDARY_RE.search(remaining)
        if not match:
            break
        end_pos = match.end()
        candidate = remaining[:end_pos].strip()
        if len(candidate) < min_len and not final:
            next_match = _CLAUSE_BOUNDARY_RE.search(remaining, end_pos)
            if not next_match:
                break
            candidate = remaining[: next_match.end()].strip()
            end_pos = next_match.end()
        if candidate:
            clauses.append(candidate)
        remaining = remaining[end_pos:]
    if final:
        tail = remaining.strip()
        if tail:
            clauses.append(tail)
        remaining = ""
    return clauses, remaining


def build_live_call_messages(req: LiveCallChatRequest) -> list[dict[str, str]]:
    """Build chat messages with concise voice guidance, speak-first, and reaction handling."""
    sys_parts: list[str] = [
        "You are in a live voice call. Keep responses concise, natural, and conversational without markdown, lists, or emoji."
    ]
    if req.language and req.language != "auto":
        sys_parts.append(f"Always respond in language code '{req.language}'.")
    if req.system_prompt.strip():
        sys_parts.append(req.system_prompt.strip())
    if req.reaction:
        sys_parts.append(
            "The user sent a non-verbal emoji reaction during a live voice call. "
            "If a short, natural vocal reaction fits the conversation, respond in one brief spoken sentence; "
            "if staying silent is more natural, respond with the exact token [SILENT]."
        )

    messages: list[dict[str, str]] = [{"role": "system", "content": "\n".join(sys_parts)}]
    for m in req.messages:
        role = str(m.get("role") or "user")
        content = str(m.get("content") or "").strip()
        if role in ("user", "assistant") and content:
            messages.append({"role": role, "content": content})

    if req.reaction:
        messages.append({"role": "user", "content": f"[Non-verbal user reaction: {req.reaction}]"})
    elif req.speak_first and len(messages) == 1:
        messages.append({"role": "user", "content": "[Call connected. Start the conversation with one brief, natural greeting.]"})
    return messages


def _get_supervisor():
    from .main import supervisor

    return supervisor


@router.get("/api/vram")
def get_vram_status():
    return query_gpu_info()


_speech_cpp_lifecycle_lock = threading.Lock()


@router.get("/api/runtimes/status")
def get_runtimes_status():
    settings = load_settings()
    sup = _get_supervisor()
    return {
        "speech_cpp": {
            **speech_cpp_manager.status(),
            "devices": speech_cpp_manager.list_devices() if speech_cpp_manager.is_available() else [],
        },
        "llama_cpp": llama_cpp_manager.status(),
        "ptts": runtime_manager.metadata("ptts"),
        "llm_providers": llm_registry.providers_status(settings),
        "installs": [j.model_dump() for j in runtime_manager.list_jobs()],
        "vram": vram_arbiter.snapshot(settings, supervisor=sup),
        "live_captions_active": sup.live_captions_active,
    }


@router.get("/api/runtimes/installs")
def list_runtime_installs():
    return {"jobs": [j.model_dump() for j in runtime_manager.list_jobs()]}


@router.post("/api/runtimes/{engine}/install")
def install_managed_runtime(engine: ManagedEngine):
    try:
        job = runtime_manager.start_install(engine)
        return {"job": job.model_dump()}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/api/runtimes/installs/{job_id}/cancel")
def cancel_runtime_install(job_id: str):
    if not runtime_manager.cancel_job(job_id):
        raise HTTPException(status_code=404, detail="Install job not found.")
    return {"cancelled": True}


@router.get("/api/llm/providers")
def get_llm_providers():
    settings = load_settings()
    return {"providers": llm_registry.providers_status(settings)}


@router.get("/api/llm/models")
def get_llm_models(provider: Optional[LlmProviderId] = None):
    settings = load_settings()
    try:
        return {"models": llm_registry.list_models(settings, provider=provider)}
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc))


@router.get("/api/llm/ollama/cloud/catalog")
def get_ollama_cloud_catalog():
    from .ollama_cloud import cloud_catalog

    try:
        return {"models": cloud_catalog()}
    except (ValueError, httpx.HTTPError) as exc:
        raise HTTPException(status_code=502, detail="Ollama Cloud catalog unavailable.") from exc


@router.get("/api/llm/ollama/cloud/check")
def get_ollama_cloud_model_check(model: str):
    from .ollama_cloud import check_cloud_model

    return check_cloud_model(load_settings().ollama_base_url, model)


@router.post("/api/llm/test")
def test_llm_connection(req: LlmTestRequest):
    settings = load_settings()
    return llm_registry.test_connection(settings, provider=req.provider, model=req.model)


@router.post("/api/llm/load")
def load_builtin_llm(req: LlmLoadRequest):
    settings = load_settings()
    entry = next((m for m in downloader.build_catalog(settings) if m.id == req.model_id and m.kind == "llm"), None)
    if entry is not None and entry.download_only:
        raise HTTPException(status_code=501, detail="These model weights can be downloaded, but local runtime compatibility is not verified.")
    if not llama_cpp_manager.is_available():
        runtime_manager.start_install("llama.cpp")
        raise HTTPException(
            status_code=409,
            detail="Installing llama.cpp runtime automatically. Try loading again once it finishes.",
        )
    try:
        _, gguf_path, vram_est = _resolve_model_gguf(settings, req.model_id, "llm", req.quant_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))

    sup = _get_supervisor()
    total_mib, free_mib = query_nvidia_vram()
    evicted = sup.ensure_vram_or_evict(
        target_family="llama_cpp",
        device=req.device,
        vram_est_mib=vram_est,
        free_vram_mib=free_mib,
        total_vram_mib=total_mib,
        force_stop_captions=req.force_stop_captions,
    )
    try:
        st = llama_cpp_manager.start(
            model_id=req.model_id,
            model_path=gguf_path,
            device=req.device,
            ctx_size=req.ctx_size,
            vram_est_mib=vram_est,
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))
    return {"status": st, "evicted": evicted}


@router.post("/api/llm/unload")
def unload_llm(req: LlmUnloadRequest):
    settings = load_settings()
    if req.provider == "local":
        ok = llama_cpp_manager.eject()
        return {"unloaded": ["llama.cpp"] if ok else []}
    if req.provider == "ollama":
        try:
            unloaded = llm_registry.ollama.unload(settings, model=req.model)
            return {"unloaded": unloaded}
        except Exception as exc:
            raise HTTPException(status_code=502, detail=str(exc))
    return {"unloaded": llm_registry.unload_all(settings)}


class LMStudioDownloadRequest(BaseModel):
    model: str = Field(min_length=1, max_length=220)
    quantization: str | None = Field(default=None, max_length=32)


def _lmstudio_download_client() -> LMStudioDownloads:
    return LMStudioDownloads(load_settings().lmstudio_base_url, os.environ.get("LMSTUDIO_API_TOKEN", ""))


@router.post("/api/llm/lmstudio/download")
def begin_lmstudio_download(req: LMStudioDownloadRequest):
    try:
        return _lmstudio_download_client().start(req.model.strip(), req.quantization)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except LMStudioDownloadError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.get("/api/llm/lmstudio/download/{job_id}")
def lmstudio_download_status(job_id: str):
    try:
        return _lmstudio_download_client().status(job_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except LMStudioDownloadError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post("/api/llm/ollama/pull")
def start_ollama_pull(req: OllamaPullRequest):
    settings = load_settings()
    try:
        job = llm_registry.ollama.start_pull(settings, req.model)
        return {"job": job.model_dump()}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.get("/api/llm/ollama/pulls")
def list_ollama_pulls():
    return {"jobs": [j.model_dump() for j in llm_registry.ollama.list_pulls()]}


@router.delete("/api/llm/ollama/models/{name:path}")
def delete_ollama_model(name: str):
    settings = load_settings()
    try:
        llm_registry.ollama.delete_model(settings, name)
        return {"deleted": name}
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc))


@router.post("/api/llm/ollama/register-gguf")
def register_gguf_in_ollama(req: OllamaRegisterGgufRequest):
    settings = load_settings()
    gguf_path: Optional[Path] = None
    if req.model_id:
        try:
            _, gguf_path, _ = _resolve_model_gguf(settings, req.model_id, "llm", req.quant_id)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc))
    elif req.gguf_path:
        gguf_path = Path(req.gguf_path)
    if gguf_path is None:
        raise HTTPException(status_code=400, detail="Provide model_id or gguf_path.")
    try:
        return llm_registry.ollama.register_gguf(settings, name=req.name, gguf_path=gguf_path)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc))


@router.get("/api/live/schema/{model_id}")
def get_live_model_schema(model_id: str):
    settings = load_settings()
    catalog = downloader.build_catalog(settings)
    entry = next((m for m in catalog if m.id == model_id), None)
    if entry is None:
        raise HTTPException(status_code=404, detail=f"Unknown model: {model_id}")

    meta: dict[str, Any] = {}
    schema = entry.parameter_schema or default_parameter_schema_for_engine(entry.engine)
    if entry.kind == "live" and entry.installed and entry.install_dir and speech_cpp_manager.is_available():
        try:
            _, gguf_path, _ = _resolve_model_gguf(settings, model_id, "live")
            meta, parsed_schema = speech_cpp_manager.inspect_gguf_schema(gguf_path)
            if parsed_schema:
                schema = parsed_schema
        except Exception:
            pass

    return {
        "model_id": entry.id,
        "kind": entry.kind,
        "engine": entry.engine,
        "capabilities": entry.capabilities.model_dump(),
        "parameter_schema": [p.model_dump() for p in schema],
        "metadata": meta,
    }


@router.get("/api/live/presets")
def list_live_presets():
    return {"presets": _load_presets()}


@router.post("/api/live/presets")
def create_live_preset(req: LivePresetPayload):
    items = _load_presets()
    pid = _safe_preset_id(req.id or req.name)
    if any(p.get("id") == pid for p in items):
        pid = f"{pid}-{uuid.uuid4().hex[:4]}"
    now = time.time()
    rec = {
        "id": pid,
        "name": req.name.strip() or pid,
        "mode": req.mode,
        "model_id": req.model_id,
        "quant_id": req.quant_id,
        "profile_id": req.profile_id,
        "params": req.params,
        "avatar_ext": "",
        "created_at": now,
        "updated_at": now,
    }
    items.append(rec)
    _save_presets(items)
    return {"preset": rec}


@router.put("/api/live/presets/{preset_id}")
def update_live_preset(preset_id: str, req: LivePresetPayload):
    items = _load_presets()
    target = next((p for p in items if p.get("id") == preset_id), None)
    if target is None:
        raise HTTPException(status_code=404, detail="Preset not found.")
    target["name"] = req.name.strip() or target["name"]
    target["mode"] = req.mode
    target["model_id"] = req.model_id
    target["quant_id"] = req.quant_id
    target["profile_id"] = req.profile_id
    target["params"] = req.params
    target["updated_at"] = time.time()
    _save_presets(items)
    return {"preset": target}


@router.delete("/api/live/presets/{preset_id}")
def delete_live_preset(preset_id: str):
    items = _load_presets()
    next_items = [p for p in items if p.get("id") != preset_id]
    if len(next_items) == len(items):
        raise HTTPException(status_code=404, detail="Preset not found.")
    _save_presets(next_items)
    for ext in _ALLOWED_AVATAR_EXTS:
        avatar = _presets_dir() / f"{_safe_preset_id(preset_id)}{ext}"
        avatar.unlink(missing_ok=True)
    return {"deleted": preset_id}


@router.post("/api/live/presets/{preset_id}/avatar")
async def upload_live_preset_avatar(preset_id: str, file: UploadFile = File(...)):
    items = _load_presets()
    target = next((p for p in items if p.get("id") == preset_id), None)
    if target is None:
        raise HTTPException(status_code=404, detail="Preset not found.")
    ext = Path(file.filename or "avatar.png").suffix.lower()
    if ext not in _ALLOWED_AVATAR_EXTS:
        raise HTTPException(status_code=400, detail="Unsupported image format.")
    raw = await file.read()
    if len(raw) > 8 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Avatar image exceeds 8 MB limit.")
    safe_id = _safe_preset_id(preset_id)
    for old_ext in _ALLOWED_AVATAR_EXTS:
        (_presets_dir() / f"{safe_id}{old_ext}").unlink(missing_ok=True)
    dest = _presets_dir() / f"{safe_id}{ext}"
    dest.write_bytes(raw)
    target["avatar_ext"] = ext
    target["updated_at"] = time.time()
    _save_presets(items)
    return {"preset": target}


@router.get("/api/live/presets/{preset_id}/avatar")
def get_live_preset_avatar(preset_id: str):
    safe_id = _safe_preset_id(preset_id)
    for ext in _ALLOWED_AVATAR_EXTS:
        candidate = _presets_dir() / f"{safe_id}{ext}"
        if candidate.is_file():
            return FileResponse(candidate)
    raise HTTPException(status_code=404, detail="Avatar not found.")


@router.post("/api/live/vram-plan")
def plan_live_vram(req: VramPlanRequest):
    gpu = query_gpu_info()
    return vram_arbiter.plan_call(
        total_vram_mib=int(gpu.get("total_mib") or 0),
        mode=req.mode,
        live_vram_mib=req.live_vram_mib,
        stt_vram_mib=req.stt_vram_mib,
        llm_vram_mib=req.llm_vram_mib,
        tts_vram_mib=req.tts_vram_mib,
    )


@router.get("/api/live/session/status")
def get_live_session_status():
    return speech_cpp_manager.status()


@router.post("/api/live/session/start")
def start_live_session(req: LiveSessionStartRequest):
    with _speech_cpp_lifecycle_lock:
        return _start_live_session_locked(req)


def _start_live_session_locked(req: LiveSessionStartRequest):
    settings = load_settings()
    entry = next((m for m in downloader.build_catalog(settings) if m.id == req.model_id and m.kind == "live"), None)
    if entry is not None and entry.download_only:
        raise HTTPException(status_code=501, detail="These dialogue weights are downloadable, but local runtime compatibility is not verified.")
    if not speech_cpp_manager.is_available():
        runtime_manager.start_install("speech.cpp")
        raise HTTPException(
            status_code=409,
            detail="Installing speech.cpp runtime automatically. Try starting again once it finishes.",
        )
    try:
        entry, gguf_path, vram_est = _resolve_model_gguf(settings, req.model_id, "live", req.quant_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))

    sup = _get_supervisor()
    total_mib, free_mib = query_nvidia_vram()
    evicted = sup.ensure_vram_or_evict(
        target_family="speech_cpp",
        device=req.device,
        vram_est_mib=vram_est,
        free_vram_mib=free_mib,
        total_vram_mib=total_mib,
        force_stop_captions=req.force_stop_captions,
    )

    voice_wav: Optional[Path] = None
    if req.profile_id:
        try:
            prof = profiles.get_profile(req.profile_id)
            if prof:
                candidate = Path(prof.ref_24k_path or prof.ref_audio_path or "")
                if candidate.is_file():
                    voice_wav = candidate
        except Exception:
            pass

    try:
        st = speech_cpp_manager.start(
            model_id=entry.id,
            model_path=gguf_path,
            device=req.device,
            vram_est_mib=vram_est,
            params=req.params,
            voice_wav=voice_wav,
            settings=settings,
        )
    except (LiveCaptionsProtectedError, InsufficientVramError):
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))

    return {"status": st, "evicted": evicted}


@router.delete("/api/runtimes/speech.cpp")
def uninstall_speech_cpp():
    with _speech_cpp_lifecycle_lock:
        if speech_cpp_manager.status()["running"]:
            raise HTTPException(status_code=409, detail="Stop the live dialogue before removing speech.cpp.")
        try:
            removed = runtime_manager.uninstall_speech_cpp()
        except RuntimeError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except (OSError, ValueError) as exc:
            raise HTTPException(status_code=409, detail="Cannot safely remove the managed speech.cpp runtime.") from exc
        return {"removed": removed, "status": speech_cpp_manager.status()}


@router.post("/api/live/session/stop")
def stop_live_session():
    with _speech_cpp_lifecycle_lock:
        stopped = speech_cpp_manager.eject()
        return {"stopped": stopped}


_dialogue_bridge = asyncio.Lock()


@router.websocket("/api/live/session/ws")
async def proxy_live_dialogue_ws(ws: WebSocket):
    """Bidirectional WebSocket bridge between the desktop UI and the local speech.cpp dialogue server."""
    await ws.accept()
    st = speech_cpp_manager.status()
    upstream_url = st.get("ws_url")
    if not st.get("running") or not upstream_url:
        await ws.send_text(json.dumps({"type": "error", "detail": "No active speech.cpp dialogue session."}))
        await ws.close(code=1011)
        return

    # Browser close can precede the completion of the upstream close handshake.
    async with _dialogue_bridge:
        await _bridge_dialogue(ws, upstream_url)


async def _bridge_dialogue(ws: WebSocket, upstream_url: str):
    try:
        async with websockets.connect(upstream_url, max_size=None, origin=None) as upstream:
            async def _client_to_upstream() -> None:
                while True:
                    msg = await ws.receive()
                    if msg.get("type") == "websocket.disconnect":
                        break
                    if msg.get("bytes") is not None:
                        await upstream.send(msg["bytes"])
                    elif msg.get("text") is not None:
                        await upstream.send(msg["text"])

            async def _upstream_to_client() -> None:
                async for payload in upstream:
                    if isinstance(payload, (bytes, bytearray)):
                        await ws.send_bytes(bytes(payload))
                    else:
                        await ws.send_text(str(payload))

            tasks = [
                asyncio.create_task(_client_to_upstream()),
                asyncio.create_task(_upstream_to_client()),
            ]
            done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for t in pending:
                t.cancel()
            if pending:
                await asyncio.gather(*pending, return_exceptions=True)
            for t in done:
                exc = t.exception()
                if exc and not isinstance(exc, (WebSocketDisconnect, asyncio.CancelledError)):
                    raise exc
    except WebSocketDisconnect:
        pass
    except Exception as exc:
        try:
            await ws.send_text(json.dumps({"type": "error", "detail": str(exc)}))
        except Exception:
            pass
    finally:
        try:
            await ws.close()
        except Exception:
            pass


_history_transcription_lock = threading.Lock()
_HISTORY_TRACK_LIMIT = 58 * 1024 * 1024


def _history_model(settings):
    """Only the app's configured installed, supported GGUF; no user-supplied path."""
    from . import crispasr

    if settings.stt_source != "local":
        raise HTTPException(status_code=409, detail="Select an installed local GGUF first")
    target = settings.active_stt_model.strip()
    root = resolved_models_dir(settings).resolve()
    for entry in downloader.build_catalog(settings):
        if entry.kind != "stt" or not entry.installed or not entry.runtime_supported or not entry.install_dir:
            continue
        selected = (entry.installed_quant if target == entry.id else
                    target[len(entry.id) + 1:] if target.startswith(entry.id + "-") else None)
        if not selected:
            continue
        model_id = next((key for key in (entry.engine, target) if crispasr.stt_backend_for_model(key)), None)
        quant = next((q for q in entry.quants if q.id == selected), None)
        install_dir = Path(entry.install_dir).resolve()
        if not model_id or not quant or not install_dir.is_relative_to(root):
            continue
        ggufs = [f for f in quant.files if f.lower().endswith(".gguf")]
        if len(ggufs) == 1:
            model = (install_dir / ggufs[0]).resolve()
            if model.is_relative_to(install_dir) and model.is_file() and str(model).isascii():
                return model, model_id
    raise HTTPException(status_code=409, detail="No installed local CrispASR GGUF is selected")


_HISTORY_MULTIPART_LIMIT = 2 * _HISTORY_TRACK_LIMIT + 64 * 1024


class _BoundedHistoryRoute(APIRoute):
    """Limit the aggregate body before the multipart parser sees it."""

    def get_route_handler(self):
        delegate = super().get_route_handler()

        async def bounded(request: Request):
            content_length = request.headers.get("content-length")
            if content_length is not None:
                if not content_length.isascii() or not content_length.isdecimal() or len(content_length) > 12:
                    raise HTTPException(status_code=400, detail="Invalid recording upload length")
                if int(content_length) > _HISTORY_MULTIPART_LIMIT:
                    raise HTTPException(status_code=413, detail="History upload is too large")
            seen = 0

            async def receive():
                nonlocal seen
                message = await request.receive()
                if message["type"] == "http.request":
                    seen += len(message.get("body", b""))
                    if seen > _HISTORY_MULTIPART_LIMIT:
                        raise HTTPException(status_code=413, detail="History upload is too large")
                return message

            return await delegate(Request(request.scope, receive=receive))

        return bounded


_history_router = APIRouter(route_class=_BoundedHistoryRoute)


@_history_router.post("/api/live/history/local-transcript")
def local_history_transcript(
    request: Request, user_audio: UploadFile = File(...), assistant_audio: UploadFile = File(...),
):
    import ipaddress
    import wave
    from .live_history_gguf import transcribe_history_offline

    try:
        local = request.client is not None and ipaddress.ip_address(request.client.host).is_loopback
    except ValueError:
        local = False
    if not local:
        raise HTTPException(status_code=403, detail="History transcription is available only on this device")
    if not _history_transcription_lock.acquire(blocking=False):
        raise HTTPException(status_code=409, detail="A history transcription is already running")
    try:
        model_file, model_id = _history_model(load_settings())
        user = user_audio.file.read(_HISTORY_TRACK_LIMIT + 1)
        assistant = assistant_audio.file.read(_HISTORY_TRACK_LIMIT + 1)
        if max(len(user), len(assistant)) > _HISTORY_TRACK_LIMIT:
            raise HTTPException(status_code=413, detail="Recording tracks are too large")
        DEFAULT_TMP_DIR.mkdir(parents=True, exist_ok=True)
        return transcribe_history_offline(user, assistant, DEFAULT_TMP_DIR.resolve(),
                                          model_file=model_file, model_id=model_id)
    except (ValueError, EOFError, wave.Error) as exc:
        raise HTTPException(status_code=400, detail="Invalid recording or local model unavailable") from exc
    finally:
        _history_transcription_lock.release()


router.include_router(_history_router)


@router.post("/api/live/session/local-transcript")
async def local_session_transcript(file: UploadFile = File(...), language: str = Form("auto")):
    return await _transcribe_utterance(file, language, "", continuity=True)


@router.post("/api/live/call/transcribe")
async def transcribe_live_call_utterance(
    file: UploadFile = File(...),
    language: str = Form("auto"),
    model_id: str = Form(""),
):
    return await _transcribe_utterance(file, language, model_id)


async def _transcribe_utterance(file: UploadFile, language: str, model_id: str, *, continuity: bool = False):
    from .main import _run_stt

    DEFAULT_TMP_DIR.mkdir(parents=True, exist_ok=True)
    tmp_wav = DEFAULT_TMP_DIR / f"call_utt_{uuid.uuid4().hex[:10]}.wav"
    max_bytes = 25 * 1024 * 1024
    try:
        chunks: list[bytes] = []
        total = 0
        while True:
            piece = await file.read(1024 * 1024)
            if not piece:
                break
            total += len(piece)
            if total > max_bytes:
                raise HTTPException(status_code=413, detail="Audio upload exceeds 25 MiB limit.")
            chunks.append(piece)
        if total == 0:
            return {"text": "", "language": language}
        raw = b"".join(chunks)
        await asyncio.to_thread(tmp_wav.write_bytes, raw)
        lang_opt = None if not language or language.lower() == "auto" else language
        res = await asyncio.to_thread(
            _run_stt,
            tmp_wav,
            language=lang_opt,
            model_id=model_id.strip() or None,
            **({"continuity": True} if continuity else {}),
        )
        return {
            "text": str(res.get("text") or "").strip(),
            "language": str(res.get("language") or language),
        }
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))
    finally:
        tmp_wav.unlink(missing_ok=True)


@router.post("/api/live/call/chat-stream")
def stream_live_call_chat(req: LiveCallChatRequest):
    settings = load_settings()
    messages = build_live_call_messages(req)

    def _sse(payload: dict[str, Any]) -> str:
        return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"

    def _iter_events():
        full_text = ""
        clause_buf = ""
        pending_tokens: list[str] = []
        sentence_idx = 0
        suppress_output = False
        try:
            for token in llm_registry.stream_chat(
                settings,
                messages=messages,
                provider=req.provider,
                model=req.model,
                temperature=req.temperature,
                top_p=req.top_p,
                max_tokens=req.max_tokens,
            ):
                full_text += token
                if _SILENT_TOKEN in full_text.upper():
                    suppress_output = True
                    pending_tokens.clear()
                    continue
                if req.reaction and len(full_text.strip()) < len(_SILENT_TOKEN) and _SILENT_TOKEN.startswith(full_text.strip().upper()):
                    # Hold initial characters briefly to detect [SILENT] before emitting spoken clauses
                    pending_tokens.append(token)
                    clause_buf += token
                    continue
                if pending_tokens:
                    for buffered in pending_tokens:
                        yield _sse({"type": "token", "text": buffered})
                    pending_tokens.clear()
                yield _sse({"type": "token", "text": token})
                clause_buf += token
                clauses, clause_buf = pop_spoken_clauses(clause_buf, final=False)
                for clause in clauses:
                    clean = clause.replace(_SILENT_TOKEN, "").strip()
                    if clean:
                        yield _sse({"type": "sentence", "index": sentence_idx, "text": clean})
                        sentence_idx += 1

            if suppress_output or full_text.strip().upper() == _SILENT_TOKEN:
                yield _sse({"type": "silent"})
                yield _sse({"type": "done", "full_text": ""})
                return

            if pending_tokens:
                for buffered in pending_tokens:
                    yield _sse({"type": "token", "text": buffered})
                pending_tokens.clear()

            final_clauses, _ = pop_spoken_clauses(clause_buf, final=True)
            for clause in final_clauses:
                clean = clause.replace(_SILENT_TOKEN, "").strip()
                if clean:
                    yield _sse({"type": "sentence", "index": sentence_idx, "text": clean})
                    sentence_idx += 1
            yield _sse({"type": "done", "full_text": full_text.strip()})
        except Exception as exc:
            yield _sse({"type": "error", "detail": str(exc)})

    return StreamingResponse(
        _iter_events(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


class PickPathRequest(BaseModel):
    directory: bool = False
    title: Optional[str] = None


def _native_pick_path_win32(directory: bool = False, title: Optional[str] = None) -> Optional[str]:
    import sys

    if sys.platform != "win32":
        return None
    import ctypes
    from ctypes import wintypes

    owner = ctypes.windll.user32.GetForegroundWindow() or 0
    max_path = 32768

    if directory:
        class BROWSEINFOW(ctypes.Structure):
            _fields_ = [
                ("hwndOwner", wintypes.HWND),
                ("pidlRoot", ctypes.c_void_p),
                ("pszDisplayName", wintypes.LPWSTR),
                ("lpszTitle", wintypes.LPCWSTR),
                ("ulFlags", wintypes.UINT),
                ("lpfn", ctypes.c_void_p),
                ("lParam", wintypes.LPARAM),
                ("iImage", ctypes.c_int),
            ]

        BIF_RETURNONLYFSDIRS = 0x0001
        BIF_NEWDIALOGSTYLE = 0x0040
        display_buf = ctypes.create_unicode_buffer(max_path)
        bi = BROWSEINFOW()
        bi.hwndOwner = owner
        bi.pszDisplayName = ctypes.cast(display_buf, wintypes.LPWSTR)
        bi.lpszTitle = title or "Select folder"
        bi.ulFlags = BIF_RETURNONLYFSDIRS | BIF_NEWDIALOGSTYLE

        shell32 = ctypes.windll.shell32
        ole32 = ctypes.windll.ole32
        shell32.SHBrowseForFolderW.restype = ctypes.c_void_p
        shell32.SHBrowseForFolderW.argtypes = [ctypes.POINTER(BROWSEINFOW)]
        shell32.SHGetPathFromIDListW.restype = wintypes.BOOL
        shell32.SHGetPathFromIDListW.argtypes = [ctypes.c_void_p, wintypes.LPWSTR]
        ole32.CoTaskMemFree.argtypes = [ctypes.c_void_p]
        ole32.CoInitializeEx.restype = ctypes.c_long
        ole32.CoInitializeEx.argtypes = [ctypes.c_void_p, wintypes.DWORD]

        hr = ole32.CoInitializeEx(None, 0x2)  # COINIT_APARTMENTTHREADED required for BIF_NEWDIALOGSTYLE
        try:
            pidl = shell32.SHBrowseForFolderW(ctypes.byref(bi))
            if not pidl:
                return None
            try:
                path_buf = ctypes.create_unicode_buffer(max_path)
                if shell32.SHGetPathFromIDListW(pidl, path_buf):
                    return path_buf.value or None
                return None
            finally:
                ole32.CoTaskMemFree(pidl)
        finally:
            if hr in (0, 1):
                ole32.CoUninitialize()

    class OPENFILENAMEW(ctypes.Structure):
        _fields_ = [
            ("lStructSize", wintypes.DWORD),
            ("hwndOwner", wintypes.HWND),
            ("hInstance", wintypes.HINSTANCE),
            ("lpstrFilter", wintypes.LPCWSTR),
            ("lpstrCustomFilter", wintypes.LPWSTR),
            ("nMaxCustFilter", wintypes.DWORD),
            ("nFilterIndex", wintypes.DWORD),
            ("lpstrFile", wintypes.LPWSTR),
            ("nMaxFile", wintypes.DWORD),
            ("lpstrFileTitle", wintypes.LPWSTR),
            ("nMaxFileTitle", wintypes.DWORD),
            ("lpstrInitialDir", wintypes.LPCWSTR),
            ("lpstrTitle", wintypes.LPCWSTR),
            ("Flags", wintypes.DWORD),
            ("nFileOffset", wintypes.WORD),
            ("nFileExtension", wintypes.WORD),
            ("lpstrDefExt", wintypes.LPCWSTR),
            ("lCustData", wintypes.LPARAM),
            ("lpfnHook", ctypes.c_void_p),
            ("lpTemplateName", wintypes.LPCWSTR),
            ("pvReserved", ctypes.c_void_p),
            ("dwReserved", wintypes.DWORD),
            ("FlagsEx", wintypes.DWORD),
        ]

    OFN_PATHMUSTEXIST = 0x00000800
    OFN_FILEMUSTEXIST = 0x00001000
    OFN_NOCHANGEDIR = 0x00000008
    OFN_EXPLORER = 0x00080000

    file_buf = ctypes.create_unicode_buffer(max_path)
    ofn = OPENFILENAMEW()
    ofn.lStructSize = ctypes.sizeof(OPENFILENAMEW)
    ofn.hwndOwner = owner
    ofn.lpstrFilter = "All Files (*.*)\0*.*\0GGUF Models (*.gguf)\0*.gguf\0\0"
    ofn.nFilterIndex = 1
    ofn.lpstrFile = ctypes.cast(file_buf, wintypes.LPWSTR)
    ofn.nMaxFile = max_path
    ofn.lpstrTitle = title or "Select file"
    ofn.Flags = OFN_EXPLORER | OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR

    comdlg32 = ctypes.windll.comdlg32
    comdlg32.GetOpenFileNameW.restype = wintypes.BOOL
    comdlg32.GetOpenFileNameW.argtypes = [ctypes.POINTER(OPENFILENAMEW)]
    if comdlg32.GetOpenFileNameW(ctypes.byref(ofn)):
        return file_buf.value or None
    return None


@router.post("/api/system/pick-path")
async def pick_local_path(req: PickPathRequest, request: Request):
    """Native local file/folder picker fallback for browser dev mode."""
    client_host = (request.client.host if request.client else "").lower()
    if client_host not in ("127.0.0.1", "::1", "localhost", "testclient"):
        raise HTTPException(status_code=403, detail="Local picker is only available from loopback.")
    chosen = await asyncio.to_thread(_native_pick_path_win32, req.directory, req.title)
    return {"path": chosen}
