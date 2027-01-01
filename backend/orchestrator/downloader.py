from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Callable, Literal, Optional
from urllib.parse import unquote, urlparse

import httpx
from huggingface_hub import HfApi, hf_hub_url
from pydantic import BaseModel, Field

from .catalog_capabilities import (
    ModelCapabilities,
    ModelKind,
    ParameterSpec,
    capabilities_from_spec,
    default_parameter_schema_for_engine,
)
from .config import DEFAULT_TMP_DIR, AppSettings, resolved_models_dir
from hashlib import sha256


class QuantOption(BaseModel):
    id: str
    label: str
    disk_mb: int
    vram_mib: int
    files: list[str] = Field(default_factory=list)
    compute_type: Optional[str] = None
    recommended: bool = False
    speech_quality_warning: Optional[str] = None


class CatalogModelEntry(BaseModel):
    app_disabled: bool = False
    id: str
    name: str
    kind: ModelKind
    engine: str
    family_id: str = ""
    family_name: str = ""
    variant_label: str = ""
    repo_id: str
    description: str = ""
    runtime_supported: bool = True
    download_only: bool = False
    license_url: Optional[str] = None
    available_runtimes: list[str] = Field(default_factory=list)
    active_runtime: str = ""
    capabilities: ModelCapabilities = Field(default_factory=ModelCapabilities)
    parameter_schema: list[ParameterSpec] = Field(default_factory=list)
    quants: list[QuantOption] = Field(default_factory=list)
    installed: bool = False
    installed_quant: Optional[str] = None
    installed_quants: list[str] = Field(default_factory=list)
    install_dir: Optional[str] = None
    external: bool = False
    removable: bool = False
    custom: bool = False
    disk_mb: int = 0
    vram_mib: int = 0


class DownloadJob(BaseModel):
    job_id: str
    model_id: str
    name: str
    kind: ModelKind
    quant: str
    status: Literal["queued", "downloading", "completed", "failed", "cancelled"] = "queued"
    progress: int = 0
    downloaded_bytes: int = 0
    total_bytes: int = 0
    current_file: str = ""
    error: str = ""
    started_at: float = 0.0


from .catalog_data import BUILTIN_BY_ID, BUILTIN_MODELS
from .hub_inspect import (
    _ALLOWED_CONVERTER_SCRIPTS,
    _ALLOWED_HF_EXTS,
    _BACKEND_KEYWORDS,
    _CRISPASR_CONVERTERS,
    _META_HF_EXTS,
    HfInspectFile,
    HfInspectResponse,
    HubModelSummary,
    HubSearchResponse,
    _extract_quant_label,
    _hub_filter_parameters,
    _hub_gpu_estimates,
    _infer_crispasr_backend,
    _inspect_direct_url,
    _inspect_modelscope,
    _validate_converter_script,
    detect_crispasr_compatibility,
    inspect_hf_repo,
    inspect_model_url,
    parse_hf_repo_id,
    search_hf_hub,
)

def _slugify(value: str) -> str:
    slug = re.sub(r"[^a-zA-Z0-9._-]+", "-", value.strip().lower()).strip(".-")
    return slug or f"hf-{uuid.uuid4().hex[:6]}"


def _registry_path(settings: AppSettings) -> Path:
    return resolved_models_dir(settings) / "registry.json"


def _meta_file(folder: Path) -> Path:
    return folder / ".speech_studio_model.json"


def load_custom_registry(settings: AppSettings) -> list[dict[str, Any]]:
    p = _registry_path(settings)
    if not p.exists():
        return []
    try:
        raw = json.loads(p.read_text(encoding="utf-8"))
        if isinstance(raw, list):
            return [r for r in raw if isinstance(r, dict) and r.get("id")]
    except Exception:
        pass
    return []


def save_custom_registry(settings: AppSettings, items: list[dict[str, Any]]) -> None:
    p = _registry_path(settings)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(items, indent=2), encoding="utf-8")


def _is_within(child: Path, root: Path) -> bool:
    try:
        child.resolve().relative_to(root.resolve())
        return True
    except ValueError:
        return False


def _dir_size_mb(folder: Path) -> int:
    total = 0
    if not folder.exists():
        return 0
    for item in folder.rglob("*"):
        if item.is_file() and not item.name.endswith(".part"):
            try:
                total += item.stat().st_size
            except OSError:
                pass
    return max(1, round(total / (1024 * 1024))) if total > 0 else 0


def _detect_builtin_install(
    entry: dict[str, Any], settings: AppSettings, *, qwen_quant: Optional[str] = None
) -> tuple[bool, Optional[str], Optional[Path], bool, int]:
    """Return (installed, installed_quant, install_dir, external, disk_mb)."""
    models_root = resolved_models_dir(settings)
    mid = entry["id"]
    kind = entry["kind"]
    engine = entry["engine"]

    if mid == "xyz-ioquendo":
        from . import voice_packs

        pack_dir = voice_packs.pack_install_dir(models_root)
        if voice_packs.is_pack_installed(models_root):
            disk_mb = _dir_size_mb(pack_dir) if pack_dir.is_dir() else 1
            return True, "references", pack_dir, False, disk_mb
        return False, None, pack_dir if pack_dir.exists() else None, False, 0

    if engine == "sapi5":
        from . import sapi5_engine

        if mid == "loquendo-tts7":
            from . import loquendo

            return (True, "native", None, False, 0) if loquendo.installed_voices() else (False, None, None, False, 0)
        if sapi5_engine.is_available():
            return True, "native", None, False, 0
        return False, None, None, False, 0

    if engine == "qwen":
        dir_names: list[str] = entry.get("dir_names", [mid])
        candidates: list[Path] = []
        for dn in dir_names:
            candidates.append(models_root / "tts" / dn)
            candidates.append(models_root / dn)
        candidates.append(models_root)

        for base_dir in candidates:
            if not base_dir.is_dir():
                continue
            quants = entry["quants"]
            if qwen_quant is None:
                try:
                    saved_quant = json.loads(_meta_file(base_dir).read_text(encoding="utf-8")).get("quant")
                except (OSError, ValueError, AttributeError):
                    saved_quant = None
                quants = sorted(quants, key=lambda q: q["id"] != saved_quant)
            for q in quants:
                if qwen_quant is not None and q["id"] != qwen_quant:
                    continue
                q_files = q.get("files") or []
                if q_files and all((base_dir / f).is_file() for f in q_files):
                    size_mb = sum(
                        max(1, round((base_dir / f).stat().st_size / (1024 * 1024)))
                        for f in q["files"]
                    )
                    return True, q["id"], base_dir, False, size_mb
        return False, None, None, False, 0

    if kind == "stt":
        stt_root = models_root / "stt"
        direct_dir = stt_root / mid
        if direct_dir.is_dir():
            meta_q = entry["quants"][0]["id"] if entry["quants"] else "default"
            mf = _meta_file(direct_dir)
            if mf.is_file():
                try:
                    meta_q = json.loads(mf.read_text(encoding="utf-8")).get("quant") or meta_q
                except Exception:
                    pass
            quant_files = [
                f
                for q in entry.get("quants", [])
                for f in (q.get("files") or [])
            ]
            has_listed = bool(quant_files) and any((direct_dir / f).is_file() for f in quant_files)
            has_weights = (
                has_listed
                or (direct_dir / "model.bin").is_file()
                or any(direct_dir.rglob("*.gguf"))
                or any(direct_dir.rglob("*.onnx"))
            )
            if has_weights:
                if has_listed:
                    for q in entry.get("quants", []):
                        q_files = q.get("files") or []
                        if q_files and all((direct_dir / f).is_file() for f in q_files):
                            meta_q = q["id"]
                            break
                return True, meta_q, direct_dir, False, _dir_size_mb(direct_dir)

        repo_cache_name = f"models--{entry['repo_id'].replace('/', '--')}"
        cache_dir = stt_root / repo_cache_name
        if cache_dir.is_dir():
            if any(cache_dir.rglob("model.bin")):
                return True, "int8_float16", cache_dir, False, _dir_size_mb(cache_dir)
            if any(cache_dir.rglob("*.gguf")):
                cache_q = entry["quants"][0]["id"] if entry.get("quants") else "default"
                return True, cache_q, cache_dir, False, _dir_size_mb(cache_dir)

        # CrispASR STT backends can run from the registry cache (`-m auto`) without a
        # project-local copy — critical when models_dir paths contain non-ASCII chars.
        engine_l = (engine or "").lower()
        if engine_l in ("parakeet", "moonshine"):
            crisp_cache = Path.home() / ".cache" / "crispasr"
            registry_names = {
                "parakeet": ("parakeet-tdt-0.6b-v3-q4_k.gguf", "parakeet-tdt-0.6b-v3-q8_0.gguf"),
                "moonshine": ("moonshine-tiny-q4_k.gguf", "moonshine-base-q4_k.gguf"),
            }
            for name in registry_names.get(engine_l, ()):
                hit = crisp_cache / name
                if hit.is_file():
                    qid = entry["quants"][0]["id"] if entry.get("quants") else "auto"
                    return True, qid, crisp_cache, False, max(1, round(hit.stat().st_size / (1024 * 1024)))
        return False, None, None, False, 0

    # Live S2S & GGUF LLM models stored under models/live/<id> or models/llm/<id>
    if kind in ("live", "llm"):
        target_dir = models_root / kind / mid
        if target_dir.is_dir():
            matched_quants = []
            for q in entry.get("quants", []):
                q_files = q.get("files") or []
                if q_files and all((target_dir / f).is_file() for f in q_files):
                    matched_quants.append(q["id"])
            if matched_quants:
                meta_q = None
                mf = _meta_file(target_dir)
                if mf.is_file():
                    try:
                        meta_q = json.loads(mf.read_text(encoding="utf-8")).get("quant")
                    except Exception:
                        meta_q = None
                chosen_q = meta_q if meta_q in matched_quants else matched_quants[0]
                return True, chosen_q, target_dir, False, _dir_size_mb(target_dir)
        return False, None, None, False, 0

    # Other TTS (xtts-v2, fish-speech-1.5, f5-tts, kokoro, piper, kitten, etc.)
    tts_dirs = [models_root / "tts" / dn for dn in entry.get("dir_names", [mid])]
    quant_policy = (entry.get("quant_policy") or "").strip().lower()
    weight_exts = {".gguf"} if quant_policy == "gguf" else {".pth", ".pt", ".safetensors", ".gguf", ".onnx"}
    for tts_dir in tts_dirs:
        if not tts_dir.is_dir():
            continue
        meta_q = None
        mf = _meta_file(tts_dir)
        if mf.is_file():
            try:
                meta_q = json.loads(mf.read_text(encoding="utf-8")).get("quant")
            except Exception:
                meta_q = None
        matched_quants = []
        for q in entry.get("quants", []):
            q_files = q.get("files") or []
            if q_files and all((tts_dir / f).is_file() for f in q_files):
                matched_quants.append(q["id"])
        if matched_quants:
            chosen_q = meta_q if meta_q in matched_quants else matched_quants[0]
            return True, chosen_q, tts_dir, False, _dir_size_mb(tts_dir)
        has_quant_files_spec = any(q.get("files") for q in entry.get("quants", []))
        if has_quant_files_spec and quant_policy in ("gguf", "onnx", "post_quantize", "checkpoint"):
            continue
        has_weight = any(
            p.is_file() and p.suffix.lower() in weight_exts
            for p in tts_dir.rglob("*")
        )
        if has_weight:
            q_id = meta_q or (entry["quants"][0]["id"] if entry.get("quants") else "fp16")
            return True, q_id, tts_dir, False, _dir_size_mb(tts_dir)
    return False, None, None, False, 0


def resolve_xtts_dir(settings: AppSettings, model_id: Optional[str] = None) -> tuple[Path, str]:
    """Return the installed XTTS v2 checkpoint directory and catalog id."""
    preferred = model_id or "xtts-v2"
    if preferred.startswith("xtts"):
        preferred = "xtts-v2"
    entry = BUILTIN_BY_ID.get(preferred)
    if entry is None or entry.get("engine") != "xtts":
        raise FileNotFoundError(f"Unknown XTTS model: {model_id or 'xtts-v2'}")
    installed, _, install_dir, _, _ = _detect_builtin_install(entry, settings)
    if not installed or install_dir is None:
        raise FileNotFoundError(
            "XTTS v2 checkpoint is not installed. Download xtts-v2 from Models."
        )
    required = ("config.json", "model.pth", "vocab.json", "speakers_xtts.pth")
    missing = [name for name in required if not (install_dir / name).is_file()]
    if missing:
        raise FileNotFoundError(
            f"XTTS checkpoint at {install_dir} is missing {', '.join(missing)}."
        )
    return install_dir, entry["id"]


def resolve_qwen_paths(settings: AppSettings, model_id: Optional[str] = None) -> tuple[Path, Path, str]:
    """Find best installed Qwen3-TTS (talker_gguf, codec_gguf, resolved_model_id)."""
    preferred_id = model_id or settings.active_tts_model or "qwen3-1.7b-base"
    preferred_quant = None
    for entry in BUILTIN_MODELS:
        if entry["engine"] != "qwen":
            continue
        for quant in entry["quants"]:
            if preferred_id == f"{entry['id']}-{quant['id']}":
                preferred_id = entry["id"]
                preferred_quant = quant["id"]
                break
        if preferred_quant is not None:
            break

    order = [BUILTIN_BY_ID[preferred_id]] if BUILTIN_BY_ID.get(preferred_id, {}).get("engine") == "qwen" else []
    for m in BUILTIN_MODELS:
        if m["engine"] == "qwen" and m["id"] != preferred_id:
            order.append(m)

    for entry in order:
        requested_quant = preferred_quant if entry["id"] == preferred_id else None
        install = _detect_builtin_install(entry, settings, qwen_quant=requested_quant)
        if not install[0] and requested_quant is not None:
            # Legacy settings may name a default quant that was never downloaded.
            install = _detect_builtin_install(entry, settings)
        installed, q_id, install_dir, _, _ = install
        if installed and install_dir and q_id:
            for q in entry["quants"]:
                if q["id"] == q_id:
                    talker = install_dir / q["files"][0]
                    codec = install_dir / q["files"][1]
                    if talker.is_file() and codec.is_file():
                        return talker, codec, f"{entry['id']}-{q_id}"

    # Check custom installed GGUF TTS models in registry
    models_root = resolved_models_dir(settings)
    for custom in load_custom_registry(settings):
        if custom.get("kind") == "tts":
            cdir = models_root / "tts" / custom["id"]
            if cdir.is_dir():
                ggufs = sorted(cdir.glob("*.gguf"))
                if len(ggufs) >= 2:
                    talkers = [g for g in ggufs if "talker" in g.name.lower()]
                    codecs = [g for g in ggufs if "tokenizer" in g.name.lower() or "codec" in g.name.lower()]
                    if talkers and codecs:
                        return talkers[0], codecs[0], custom["id"]

    raise FileNotFoundError(
        f"Qwen3-TTS model not installed in {models_root}. Open Models (+) to download one."
    )


def resolve_stt_load_target(settings: AppSettings, model_id: str) -> tuple[str, Optional[str], int]:
    """Return (whisper_model_arg, compute_type_override, vram_est_mib)."""
    entry = BUILTIN_BY_ID.get(model_id)
    selected_quant = None
    if entry is None:
        entry = next(
            (candidate for candidate in BUILTIN_MODELS
             if candidate["kind"] == "stt" and model_id.startswith(candidate["id"] + "-")
             and any(model_id == f"{candidate['id']}-{q['id']}" for q in candidate.get("quants", []))),
            None,
        )
        if entry is not None:
            selected_quant = model_id[len(entry["id"]) + 1:]
    if entry and entry["kind"] == "stt":
        installed, q_id, install_dir, _, _ = _detect_builtin_install(entry, settings)
        compute_type: Optional[str] = None
        vram_est = entry["quants"][0]["vram_mib"] if entry.get("quants") else 350
        for q in entry.get("quants", []):
            if q["id"] == (selected_quant or q_id):
                compute_type = q.get("compute_type")
                vram_est = q["vram_mib"]
                break
        if installed and install_dir and (install_dir / "model.bin").is_file():
            return str(install_dir), compute_type, vram_est
        return entry.get("model_size", "base"), compute_type, vram_est

    for custom in load_custom_registry(settings):
        if custom["id"] == model_id and custom.get("kind") == "stt":
            cdir = resolved_models_dir(settings) / "stt" / model_id
            if cdir.is_dir() and (cdir / "model.bin").is_file():
                return str(cdir), None, 700
            return custom["repo_id"], None, 700

    return "base", None, 350


def _runtime_supported_for_builtin(m: dict) -> bool:
    """Honor catalog flag; promote genuinely runnable CrispASR GGUF engines when binary is present."""
    engine = (m.get("engine") or "").lower()
    if engine == "phonon-40m-es":
        from . import phonon_engine

        return phonon_engine.is_available()
    if engine == "fish-s2-pro-gguf":
        from . import fish_s2cpp_engine

        return fish_s2cpp_engine.is_available()
    if m.get("download_only"):
        return False
    if engine in ("parakeet-redux", "phonon2"):
        from .crispasr import pinned_stt_available

        return pinned_stt_available()
    if engine == "sapi5":
        from . import sapi5_engine

        return sapi5_engine.is_available()
    if m.get("runtime_supported", True):
        return True
    mid = (m.get("id") or "").lower()
    quant_policy = (m.get("quant_policy") or "").lower()
    try:
        from .crispasr import CRISPASR_READY_ENGINES, is_available

        if not is_available():
            return False
        # Non-GGUF F5 checkpoints (.pt / .safetensors) require a dedicated Python checkpoint setup.
        if engine in ("f5", "f5-tts") and quant_policy != "gguf":
            return False
        # Legacy ONNX-only ASR catalog stubs (no bundled ONNX worker).
        if engine == "onnx-asr":
            return False
        # CrispASR STT backends (Parakeet / Moonshine / …) become runnable when the binary exists.
        try:
            from .crispasr import stt_backend_for_model

            if stt_backend_for_model(mid) or stt_backend_for_model(engine):
                return True
        except Exception:
            pass
        if engine in CRISPASR_READY_ENGINES or engine == "kitten":
            return True
    except Exception:
        return False
    return False


def _runtimes_for_model(m: dict, settings: AppSettings) -> tuple[list[str], str]:
    """Return honest (available_runtimes, active_runtime) without exposing CrispASR on unsupported models."""
    engine = (m.get("engine") or "").strip().lower()
    quant_policy = (m.get("quant_policy") or "").strip().lower()
    available: list[str] = []
    if m.get("kind") == "tts":
        if engine == "qwen":
            available = ["crispasr", "python"]
        elif engine in ("f5", "f5-tts"):
            if quant_policy == "gguf":
                available = ["crispasr"]
            elif m.get("runtime_supported"):
                available = ["python"]
            else:
                available = []
        elif engine in ("piper", "kokoro", "chatterbox", "chatterbox-turbo", "cosyvoice3-tts", "indextts", "orpheus", "omnivoice", "voxcpm2-tts"):
            available = ["crispasr"]
        elif engine in ("xtts", "fish-audio", "fish", "kitten"):
            available = ["python"]
        elif engine in ("espeak", "sapi5"):
            available = []
    elif m.get("kind") == "stt":
        if engine == "faster-whisper":
            available = ["python"]
        elif engine in ("parakeet", "moonshine") or quant_policy == "gguf":
            available = ["crispasr"]
    elif m.get("kind") == "live":
        available = ["speech.cpp"]
    elif m.get("kind") == "llm":
        available = ["llama.cpp", "ollama"]
    default_rt = available[0] if available else ""
    preferred = (settings.model_runtimes or {}).get(m["id"], "")
    active = preferred if preferred in available else default_rt
    return available, active


def build_catalog(settings: AppSettings) -> list[CatalogModelEntry]:
    models_root = resolved_models_dir(settings)
    entries: list[CatalogModelEntry] = []

    for m in BUILTIN_MODELS:
        app_disabled = m["id"] == "windows-sapi5" and not settings.windows_sapi5_enabled
        if app_disabled:
            installed, q_id, install_dir, is_ext, disk_mb = False, None, None, False, 0
        else:
            installed, q_id, install_dir, is_ext, disk_mb = _detect_builtin_install(m, settings)
        installed_quants = []
        if m["engine"] == "qwen":
            installed_quants = [
                quant["id"]
                for quant in m["quants"]
                if _detect_builtin_install(m, settings, qwen_quant=quant["id"])[0]
            ]
        elif m["kind"] == "stt" and m["engine"] == "faster-whisper" and installed:
            # CTranslate2 compute types reuse one downloaded checkpoint.
            installed_quants = [q["id"] for q in m.get("quants", []) if q.get("compute_type")]
        elif install_dir and install_dir.is_dir():
            installed_quants = [
                quant["id"]
                for quant in m.get("quants", [])
                if quant.get("files") and all((install_dir / filename).is_file() for filename in quant["files"])
            ]
            if not installed_quants and q_id and not any(q.get("files") for q in m.get("quants", [])):
                installed_quants = [q_id]
        elif m["kind"] in ("live", "llm") and installed and install_dir is not None:
            installed_quants = [
                quant["id"]
                for quant in m.get("quants", [])
                if quant.get("files") and all((install_dir / filename).is_file() for filename in quant["files"])
            ]
            if not installed_quants and q_id:
                installed_quants = [q_id]
        elif q_id:
            installed_quants = [q_id]
        if m["kind"] == "tts" and m["engine"] != "sapi5" and not is_ext and m.get("quants") and any(q.get("files") for q in m["quants"]):
            installed = bool(installed_quants)
            if not installed:
                q_id = None
        quants = [QuantOption(**q) for q in m.get("quants", [])]
        rec_q = next((q for q in quants if q.recommended), quants[0] if quants else None)
        active_q = next((q for q in quants if q.id == q_id), rec_q)
        caps = capabilities_from_spec(m)
        if m["engine"] == "sapi5" and not app_disabled:
            from . import sapi5_engine

            if m["id"] == "loquendo-tts7":
                from . import loquendo

                langs = loquendo.installed_languages()
            else:
                langs = sapi5_engine.installed_languages()
            if langs:
                caps.languages = langs
        if m["id"] == "xyz-ioquendo":
            from . import voice_packs

            pack_langs = voice_packs.installed_locale_codes(models_root)
            if pack_langs:
                caps.languages = pack_langs
            if installed:
                installed_quants = ["references"]
                q_id = "references"
        rt_supported = _runtime_supported_for_builtin(m)
        is_download_only = bool(m.get("download_only")) and not rt_supported
        avail_rt, active_rt = ([], "") if is_download_only else _runtimes_for_model(m, settings)
        param_schema = default_parameter_schema_for_engine(m["engine"]) if m["kind"] in ("live", "llm") else []
        entries.append(
            CatalogModelEntry(
                id=m["id"],
                app_disabled=app_disabled,
                name=m["name"],
                kind=m["kind"],
                engine=m["engine"],
                family_id=m.get("family_id", m["id"]),
                family_name=m.get("family_name", m["name"]),
                variant_label=m.get("variant_label", m["name"]),
                repo_id=m["repo_id"],
                description=m.get("description", ""),
                runtime_supported=rt_supported,
                download_only=is_download_only,
                license_url=m.get("license_url"),
                available_runtimes=avail_rt,
                active_runtime=active_rt,
                capabilities=caps,
                parameter_schema=param_schema,
                quants=quants,
                installed=installed,
                installed_quant=q_id,
                installed_quants=installed_quants,
                install_dir=str(install_dir) if install_dir else None,
                external=is_ext,
                removable=installed and not is_ext and install_dir is not None and _is_within(install_dir, models_root),
                custom=False,
                disk_mb=disk_mb if installed else (active_q.disk_mb if active_q else 0),
                vram_mib=active_q.vram_mib if active_q else 0,
            )
        )

    for custom in load_custom_registry(settings):
        cid = custom["id"]
        kind = custom.get("kind", "stt")
        sub = kind if kind in ("tts", "stt", "live", "llm") else "tts"
        cdir = models_root / sub / cid
        installed = cdir.is_dir() and any(
            f.is_file() and f.suffix.lower() in _ALLOWED_HF_EXTS for f in cdir.rglob("*")
        )
        disk_mb = _dir_size_mb(cdir) if installed else int(custom.get("disk_mb", 0))
        files = [str(f) for f in custom.get("files", [])]
        source = custom.get("source", "huggingface")
        stored_backend = (custom.get("crispasr_backend") or "").strip().lower()
        has_gguf = any(f.lower().endswith(".gguf") for f in files) or (
            cdir.is_dir() and any(cdir.rglob("*.gguf"))
        )
        is_ct2 = kind == "stt" and (
            any(Path(f).name == "model.bin" for f in files) or (cdir / "model.bin").is_file()
        )
        if kind == "live":
            inferred_engine = "speech-cpp-dialogue"
        elif kind == "llm":
            inferred_engine = "gguf-llm"
        else:
            inferred_engine = stored_backend or (
                "faster-whisper" if is_ct2 else ("qwen" if (kind == "tts" and has_gguf) else f"custom-{source}")
            )
        if inferred_engine == "qwen3-tts":
            inferred_engine = "qwen"
        elif inferred_engine == "qwen3":
            inferred_engine = "qwen3-asr"
        is_crispasr_ready = bool(stored_backend) or has_gguf
        voice_mode = (
            "clone_profile"
            if (kind == "live" or (kind == "tts" and inferred_engine in {"qwen", "f5", "f5-tts", "chatterbox", "cosyvoice3-tts", "orpheus", "indextts"}))
            else "builtin_voices"
        )
        avail_rt = ["speech.cpp"] if kind == "live" else (["llama.cpp", "ollama"] if kind == "llm" else [])
        param_schema = default_parameter_schema_for_engine(inferred_engine) if kind in ("live", "llm") else []
        entries.append(
            CatalogModelEntry(
                id=cid,
                name=custom.get("name", cid),
                kind=kind,
                engine=inferred_engine,
                family_id=cid,
                family_name=custom.get("name", cid),
                variant_label=source,
                repo_id=custom.get("repo_id", source),
                description=f"{source}: {custom.get('repo_id', '')}",
                runtime_supported=(has_gguf if kind in ("live", "llm") else (is_ct2 or is_crispasr_ready)),
                available_runtimes=avail_rt,
                active_runtime=avail_rt[0] if avail_rt else "",
                capabilities=capabilities_from_spec(
                    {
                        "engine": inferred_engine,
                        "install_mode": "shared_weights",
                        "voice_mode": voice_mode,
                        "quant_policy": "gguf" if has_gguf else "checkpoint",
                        "languages": [],
                    }
                ),
                parameter_schema=param_schema,
                quants=[
                    QuantOption(
                        id=str(custom.get("quant") or source),
                        label=f"Imported ({custom.get('quant')})" if custom.get("quant") and custom.get("quant") != source else f"Imported ({source})",
                        disk_mb=int(custom.get("disk_mb", disk_mb or 500)),
                        vram_mib=int(custom.get("vram_mib", 1200)),
                        files=files,
                        recommended=True,
                    )
                ],
                installed=installed,
                installed_quant=str(custom.get("quant") or source) if installed else None,
                installed_quants=[str(custom.get("quant") or source)] if installed else [],
                install_dir=str(cdir) if installed else None,
                external=False,
                removable=installed and _is_within(cdir, models_root),
                custom=True,
                disk_mb=disk_mb,
                vram_mib=int(custom.get("vram_mib", 1200)),
            )
        )

    entries.sort(key=lambda e: (0 if e.installed else 1, e.kind))
    return entries


def _validate_rel_dest(dest_dir: Path, rel_path: str) -> Path:
    """Resolve a download relative path safely inside dest_dir, blocking traversal."""
    raw = (rel_path or "").strip()
    if not raw or raw.startswith(("/", "\\")) or ":" in raw:
        raise ValueError(f"Unsafe target path: {rel_path}")
    normalized = raw.replace("\\", "/")
    parts = [p for p in normalized.split("/") if p]
    if not parts or any(p in (".", "..") for p in parts):
        raise ValueError(f"Unsafe target path: {rel_path}")
    base = dest_dir.resolve()
    target = (base / Path(*parts)).resolve()
    if not target.is_relative_to(base):
        raise ValueError(f"Unsafe target path: {rel_path}")
    return target



def _link_or_copy_file(src: Path, dst: Path) -> None:
    """Hardlink on the same volume for instant zero-extra-disk imports; fall back to copy."""
    dst.parent.mkdir(parents=True, exist_ok=True)
    if dst.exists():
        try:
            if src.resolve() == dst.resolve():
                return
        except OSError:
            pass
    if dst.is_file():
        dst.unlink()
    try:
        os.link(src, dst)
    except OSError:
        shutil.copy2(src, dst)


def import_local_model(
    settings: AppSettings,
    *,
    source_path: str,
    name: str,
    kind: ModelKind,
) -> CatalogModelEntry:
    src = Path(source_path.strip()).expanduser().resolve()
    if not src.exists():
        raise FileNotFoundError(f"Path not found: {src}")

    # Auto-install the required self-contained runtime in the background for end users.
    try:
        from .runtimes import runtime_manager

        if kind == "live" and not runtime_manager.is_installed("speech.cpp"):
            runtime_manager.start_install("speech.cpp")
        elif kind == "llm" and not runtime_manager.is_installed("llama.cpp"):
            runtime_manager.start_install("llama.cpp")
    except Exception:
        pass

    models_root = resolved_models_dir(settings)

    # Recognize single-file weights matching a built-in catalog quant so importing
    # activates the existing catalog card instead of duplicating it as a custom entry.
    if src.is_file():
        src_name_l = src.name.lower()
        for m in BUILTIN_MODELS:
            if m.get("kind") != kind:
                continue
            for q in m.get("quants", []):
                q_files = q.get("files") or []
                if len(q_files) == 1 and q_files[0].lower() == src_name_l:
                    if kind in ("stt", "live", "llm"):
                        dest_dir = models_root / kind / m["id"]
                    else:
                        dn = m.get("dir_names", [m["id"]])[0]
                        dest_dir = models_root / "tts" / dn
                    canonical_name = q_files[0]
                    _link_or_copy_file(src, dest_dir / canonical_name)
                    _meta_file(dest_dir).write_text(
                        json.dumps(
                            {
                                "repo_id": m["repo_id"],
                                "quant": q["id"],
                                "files": [canonical_name],
                            },
                            indent=2,
                        ),
                        encoding="utf-8",
                    )
                    cat = build_catalog(settings)
                    entry = next((item for item in cat if item.id == m["id"]), None)
                    assert entry is not None
                    return entry

    clean_id = _slugify(name or src.stem)
    sub = kind if kind in ("tts", "stt", "live", "llm") else "tts"
    dest_dir = models_root / sub / clean_id
    dest_dir.mkdir(parents=True, exist_ok=True)

    copied_files: list[str] = []
    if src.is_file():
        dst = dest_dir / src.name
        _link_or_copy_file(src, dst)
        copied_files.append(src.name)
    else:
        for item in src.rglob("*"):
            if item.is_file():
                rel = item.relative_to(src)
                dst = dest_dir / rel
                _link_or_copy_file(item, dst)
                copied_files.append(rel.as_posix())

    if not copied_files:
        raise ValueError("Selected folder contains no files.")

    quant_id = (_extract_quant_label(src.name) if src.is_file() else "") or "local"
    disk_mb = _dir_size_mb(dest_dir)
    _meta_file(dest_dir).write_text(
        json.dumps({"source": "local", "quant": quant_id, "files": copied_files}, indent=2),
        encoding="utf-8",
    )

    reg = [r for r in load_custom_registry(settings) if r.get("id") != clean_id]
    reg.append(
        {
            "id": clean_id,
            "name": (name or src.stem).strip(),
            "kind": kind,
            "source": "local",
            "quant": quant_id,
            "repo_id": str(src),
            "files": copied_files,
            "disk_mb": disk_mb,
            "vram_mib": 4600 if kind == "live" else (2800 if kind == "llm" else (1200 if kind == "tts" else 800)),
        }
    )
    save_custom_registry(settings, reg)
    cat = build_catalog(settings)
    entry = next((m for m in cat if m.id == clean_id), None)
    assert entry is not None
    return entry


def remove_installed_model(
    settings: AppSettings, model_id: str, quant_id: Optional[str] = None
) -> dict[str, Any]:
    models_root = resolved_models_dir(settings).resolve()
    if model_id == "xyz-ioquendo":
        from . import voice_packs

        result = voice_packs.uninstall_pack(models_root)
        return {
            "removed": bool(result.get("removed")),
            "model_id": model_id,
            "untouched": result.get("untouched") or ["qwen_weights", "user_profiles"],
        }
    catalog = build_catalog(settings)
    target = next((m for m in catalog if m.id == model_id), None)
    if target is None:
        raise FileNotFoundError(f"Unknown model: {model_id}")
    if target.external:
        raise PermissionError("External models outside app models folder cannot be deleted.")
    if not target.installed or not target.install_dir:
        raise FileNotFoundError(f"Model is not installed locally: {model_id}")

    install_path = Path(target.install_dir).resolve()
    if not _is_within(install_path, models_root):
        raise PermissionError("Refusing to delete files outside Speech Studio models folder.")

    if quant_id is not None:
        quant = next((q for q in target.quants if q.id == quant_id), None)
        if quant is None or quant_id not in target.installed_quants or not quant.files:
            raise FileNotFoundError(f"Quantization is not installed: {model_id}/{quant_id}")
        other_files = {
            filename
            for other in target.quants
            if other.id != quant_id and other.id in target.installed_quants
            for filename in other.files
        }
        deleted = []
        for filename in quant.files:
            file_path = (install_path / filename).resolve()
            if filename not in other_files and _is_within(file_path, install_path) and file_path.is_file():
                file_path.unlink()
                deleted.append(filename)
        remaining = [q for q in target.installed_quants if q != quant_id]
        meta = _meta_file(install_path)
        if meta.is_file():
            try:
                data = json.loads(meta.read_text(encoding="utf-8"))
                if data.get("quant") == quant_id:
                    data["quant"] = remaining[0] if remaining else None
                    meta.write_text(json.dumps(data, indent=2), encoding="utf-8")
            except (OSError, ValueError, AttributeError):
                pass
        return {"removed": bool(deleted), "model_id": model_id, "quant_id": quant_id, "remaining": remaining}

    if install_path == models_root:
        removed_files = 0
        for q in target.quants:
            for fname in q.files:
                fp = install_path / fname
                if fp.is_file() and _is_within(fp, models_root):
                    fp.unlink()
                    removed_files += 1
        return {"removed": removed_files > 0, "model_id": model_id}

    for attempt in range(3):
        try:
            shutil.rmtree(install_path, ignore_errors=False)
            break
        except (PermissionError, OSError):
            if attempt == 2:
                raise
            time.sleep(0.2)

    if target.custom:
        reg = [r for r in load_custom_registry(settings) if r.get("id") != model_id]
        save_custom_registry(settings, reg)

    return {"removed": True, "model_id": model_id}


class _DownloadCancelled(Exception):
    pass


class DownloadManager:
    def __init__(self, notify_cb: Optional[Callable[[str, str, Optional[int]], None]] = None) -> None:
        self._lock = threading.Lock()
        self._jobs: dict[str, DownloadJob] = {}
        self._cancels: dict[str, threading.Event] = {}
        self._notify_cb = notify_cb

    def list_jobs(self) -> list[DownloadJob]:
        with self._lock:
            return [job.model_copy() for job in self._jobs.values()]

    def cancel_job(self, job_id: str) -> bool:
        with self._lock:
            ev = self._cancels.get(job_id)
            job = self._jobs.get(job_id)
            if ev is None or job is None:
                return False
            ev.set()
            if job.status in ("queued", "downloading"):
                job.status = "cancelled"
            return True

    def start_catalog_download(
        self,
        settings: AppSettings,
        model_id: str,
        quant_id: Optional[str] = None,
    ) -> DownloadJob:
        entry = BUILTIN_BY_ID.get(model_id)
        if entry is None:
            raise ValueError(f"Unknown built-in model: {model_id}")

        if not entry.get("download_only") and entry.get("engine") not in ("parakeet-redux", "phonon2") and not _runtime_supported_for_builtin(entry):
            raise ValueError(
                f"Model {model_id} has no compatible local runtime yet."
            )

        quants = entry.get("quants", [])
        if entry.get("engine") in ("parakeet-redux", "phonon2") and quant_id is not None:
            if not any(q["id"] == quant_id for q in quants):
                raise ValueError("Unsupported pinned STT quantization.")
        if model_id == "haru-122b-preview" and not any(q["id"] == quant_id for q in quants):
            raise ValueError("Choose the exact Haru 122B weight variant before downloading.")
        chosen = next((q for q in quants if q["id"] == quant_id), None) or next(
            (q for q in quants if q.get("recommended")), quants[0]
        )
        has_files_key = "files" in chosen
        explicit_files = list(chosen.get("files") or [])
        if has_files_key and not explicit_files:
            if (entry.get("quant_policy") or "").lower() == "post_quantize":
                base_q = next((q for q in quants if q.get("files")), None)
                base_label = base_q["label"] if base_q else "base weights"
                raise ValueError(
                    f"Post-quantize variant '{chosen['id']}' for {model_id} is not supported by the runtime yet; install {base_label} instead."
                )
            fallback = next((q for q in quants if q.get("files")), None)
            if fallback is None:
                raise ValueError(
                    f"Model {model_id} quant {chosen['id']} has no downloadable files yet "
                    "(bundled runtime or external binary)."
                )
            explicit_files = list(fallback["files"])
            chosen = {**chosen, "id": chosen["id"], "files": explicit_files}

        models_root = resolved_models_dir(settings)
        if entry["kind"] in ("stt", "live", "llm"):
            dest_dir = models_root / entry["kind"] / model_id
        else:
            dn = entry.get("dir_names", [model_id])[0]
            dest_dir = models_root / "tts" / dn

        # Auto-install the required self-contained runtime in the background for end users.
        try:
            from .runtimes import runtime_manager

            if entry["kind"] == "live" and not entry.get("download_only") and not runtime_manager.is_installed("speech.cpp"):
                runtime_manager.start_install("speech.cpp")
            elif entry["kind"] == "llm" and not entry.get("download_only") and not runtime_manager.is_installed("llama.cpp"):
                runtime_manager.start_install("llama.cpp")
            elif entry.get("engine") == "phonon-40m-es" and not runtime_manager.is_installed("ptts"):
                runtime_manager.start_install("ptts")
        except Exception:
            pass

        return self._enqueue(
            model_id=model_id,
            name=entry["name"],
            kind=entry["kind"],
            quant=chosen["id"],
            repo_id=entry["repo_id"],
            dest_dir=dest_dir,
            explicit_files=explicit_files,
            engine=entry["engine"],
            direct_urls=dict(entry.get("direct_urls") or {}),
            revision=entry.get("revision"),
            asset_sha256=dict(entry.get("asset_sha256") or {}),
        )

    def start_url_download(
        self,
        settings: AppSettings,
        *,
        source: Literal["huggingface", "modelscope", "direct"] = "huggingface",
        repo_id: str,
        name: str,
        kind: ModelKind,
        selected_files: list[str],
        direct_urls: Optional[dict[str, str]] = None,
        crispasr_backend: Optional[str] = None,
        convert_to_gguf: bool = False,
        convert_script: Optional[str] = None,
    ) -> DownloadJob:
        if convert_to_gguf or convert_script:
            if convert_script:
                convert_script = _validate_converter_script(convert_script)
            elif convert_to_gguf:
                raise ValueError("Missing converter script for GGUF conversion.")
        clean_id = _slugify(name or repo_id.split("/")[-1])
        models_root = resolved_models_dir(settings)
        sub = kind if kind in ("tts", "stt", "live", "llm") else "tts"
        dest_dir = models_root / sub / clean_id

        reg = [r for r in load_custom_registry(settings) if r.get("id") != clean_id]
        reg.append(
            {
                "id": clean_id,
                "name": name.strip() or clean_id,
                "kind": kind,
                "source": source,
                "repo_id": repo_id,
                "files": selected_files,
                "crispasr_backend": crispasr_backend or "",
                "disk_mb": 0,
                "vram_mib": 4600 if kind == "live" else (2800 if kind == "llm" else (1200 if kind == "tts" else 800)),
            }
        )
        save_custom_registry(settings, reg)

        try:
            from .runtimes import runtime_manager

            if kind == "live" and not runtime_manager.is_installed("speech.cpp"):
                runtime_manager.start_install("speech.cpp")
            elif kind == "llm" and not runtime_manager.is_installed("llama.cpp"):
                runtime_manager.start_install("llama.cpp")
        except Exception:
            pass

        return self._enqueue(
            model_id=clean_id,
            name=name.strip() or clean_id,
            kind=kind,
            quant=source,
            repo_id=repo_id,
            dest_dir=dest_dir,
            explicit_files=selected_files,
            engine=crispasr_backend or ("speech-cpp-dialogue" if kind == "live" else ("gguf-llm" if kind == "llm" else f"custom-{source}")),
            direct_urls=direct_urls or {},
            convert_script=convert_script if convert_to_gguf else None,
        )

    # Kept as an alias for older callers
    def start_custom_hf_download(
        self,
        settings: AppSettings,
        *,
        repo_id: str,
        name: str,
        kind: ModelKind,
        selected_files: list[str],
    ) -> DownloadJob:
        return self.start_url_download(
            settings,
            source="huggingface",
            repo_id=repo_id,
            name=name,
            kind=kind,
            selected_files=selected_files,
        )

    def _enqueue(
        self,
        *,
        model_id: str,
        name: str,
        kind: ModelKind,
        quant: str,
        repo_id: str,
        dest_dir: Path,
        explicit_files: list[str],
        engine: str,
        direct_urls: dict[str, str],
        convert_script: Optional[str] = None,
        revision: Optional[str] = None,
        asset_sha256: Optional[dict[str, str]] = None,
    ) -> DownloadJob:
        with self._lock:
            for existing in self._jobs.values():
                if existing.model_id == model_id and existing.status in ("queued", "downloading"):
                    return existing.model_copy()

            job_id = uuid.uuid4().hex[:10]
            job = DownloadJob(
                job_id=job_id,
                model_id=model_id,
                name=name,
                kind=kind,
                quant=quant,
                status="queued",
                started_at=time.time(),
            )
            ev = threading.Event()
            self._jobs[job_id] = job
            self._cancels[job_id] = ev

        t = threading.Thread(
            target=self._run_job,
            args=(job_id, repo_id, dest_dir, explicit_files, engine, quant, direct_urls, ev, convert_script, revision, asset_sha256),
            daemon=True,
        )
        t.start()
        return job.model_copy()

    def _run_job(
        self,
        job_id: str,
        repo_id: str,
        dest_dir: Path,
        explicit_files: list[str],
        engine: str,
        quant: str,
        direct_urls: dict[str, str],
        cancel_ev: threading.Event,
        convert_script: Optional[str] = None,
        revision: Optional[str] = None,
        asset_sha256: Optional[dict[str, str]] = None,
    ) -> None:
        part_files: list[Path] = []
        last_milestone = 0
        existed_before = dest_dir.exists()

        try:
            with self._lock:
                job = self._jobs[job_id]
                job.status = "downloading"
                job_name = job.name

            if self._notify_cb:
                from .toasts import say

                self._notify_cb(
                    say("app"),
                    say("download_started", name=job_name, quant=quant),
                    0,
                )

            dest_dir.mkdir(parents=True, exist_ok=True)
            size_map: dict[str, int] = {}

            if direct_urls:
                target_files = explicit_files or list(direct_urls.keys())
            else:
                api = HfApi()
                info = api.model_info(repo_id, files_metadata=True, **({"revision": revision} if revision else {}))
                all_repo_files: list[str] = []
                for s in info.siblings or []:
                    rf = getattr(s, "rfilename", "") or ""
                    if rf:
                        all_repo_files.append(rf)
                        size_map[rf] = int(getattr(s, "size", 0) or 0)

                if explicit_files:
                    target_files = explicit_files
                elif engine == "faster-whisper":
                    target_files = [
                        rf
                        for rf in all_repo_files
                        if rf == "model.bin"
                        or rf.endswith(_META_HF_EXTS)
                        or rf in ("config.json", "preprocessor_config.json", "tokenizer.json", "vocabulary.txt", "vocabulary.json")
                    ]
                else:
                    target_files = [
                        rf for rf in all_repo_files if rf.lower().endswith(_ALLOWED_HF_EXTS + _META_HF_EXTS)
                    ]

            if not target_files:
                raise RuntimeError(f"No matching downloadable files found in {repo_id}.")

            total_bytes = sum(max(size_map.get(f, 0), 1) for f in target_files)
            with self._lock:
                self._jobs[job_id].total_bytes = total_bytes

            downloaded_so_far = 0
            with httpx.Client(follow_redirects=True, timeout=httpx.Timeout(60.0, connect=20.0)) as client:
                for rel_path in target_files:
                    if cancel_ev.is_set():
                        raise _DownloadCancelled()

                    out_path = _validate_rel_dest(dest_dir, rel_path)
                    out_path.parent.mkdir(parents=True, exist_ok=True)
                    expected = (asset_sha256 or {}).get(rel_path)
                    if not expected and out_path.is_file() and size_map.get(rel_path, 0) > 0 and out_path.stat().st_size == size_map[rel_path]:
                        downloaded_so_far += out_path.stat().st_size
                        continue

                    part_path = out_path.with_name(out_path.name + ".part")
                    part_files.append(part_path)
                    url = direct_urls.get(rel_path) or hf_hub_url(repo_id=repo_id, filename=rel_path, **({"revision": revision} if revision else {}))
                    digest = sha256() if expected else None

                    with self._lock:
                        self._jobs[job_id].current_file = Path(rel_path).name

                    with client.stream("GET", url) as resp:
                        resp.raise_for_status()
                        file_len = int(resp.headers.get("content-length") or size_map.get(rel_path) or 0)
                        if size_map.get(rel_path, 0) == 0 and file_len > 0:
                            with self._lock:
                                self._jobs[job_id].total_bytes += file_len
                                total_bytes = self._jobs[job_id].total_bytes

                        with part_path.open("wb") as fh:
                            for chunk in resp.iter_bytes(chunk_size=1024 * 256):
                                if cancel_ev.is_set():
                                    raise _DownloadCancelled()
                                fh.write(chunk)
                                if digest is not None:
                                    digest.update(chunk)
                                downloaded_so_far += len(chunk)
                                pct = min(99, int((downloaded_so_far * 100) / max(total_bytes, 1)))
                                with self._lock:
                                    self._jobs[job_id].downloaded_bytes = downloaded_so_far
                                    self._jobs[job_id].progress = pct

                    if digest is not None and digest.hexdigest() != expected:
                        raise ValueError(f"SHA-256 mismatch for {rel_path}")
                    if part_path.exists():
                        part_path.replace(out_path)

            _meta_file(dest_dir).write_text(
                json.dumps({"repo_id": repo_id, "quant": quant, "files": target_files}, indent=2),
                encoding="utf-8",
            )

            if convert_script:
                safe_script = _validate_converter_script(convert_script)
                with self._lock:
                    self._jobs[job_id].current_file = f"Converting ({Path(safe_script).name})..."
                conv_dir = DEFAULT_TMP_DIR / "converters"
                conv_dir.mkdir(parents=True, exist_ok=True)
                script_path = conv_dir / Path(safe_script).name
                raw_url = f"https://raw.githubusercontent.com/CrispStrobe/CrispASR/main/{safe_script}"
                with httpx.Client(follow_redirects=True, timeout=30.0) as client:
                    resp = client.get(raw_url)
                    resp.raise_for_status()
                    script_path.write_text(resp.text, encoding="utf-8")
                gguf_out = dest_dir / f"{dest_dir.name}.gguf"
                run_kwargs: dict = {
                    "cwd": str(dest_dir),
                    "stdin": subprocess.DEVNULL,
                    "capture_output": True,
                    "text": True,
                    "timeout": 1800.0,
                }
                if sys.platform == "win32":
                    run_kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
                    if hasattr(subprocess, "STARTUPINFO"):
                        si = subprocess.STARTUPINFO()
                        si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
                        si.wShowWindow = subprocess.SW_HIDE
                        run_kwargs["startupinfo"] = si
                proc = subprocess.run(
                    [sys.executable, str(script_path), str(dest_dir), "--outfile", str(gguf_out)],
                    **run_kwargs,
                )
                if proc.returncode != 0 or not gguf_out.is_file():
                    err_tail = (proc.stderr or proc.stdout or "").strip()[-600:]
                    raise RuntimeError(
                        f"GGUF conversion failed ({Path(convert_script).name}): {err_tail or 'missing converter dependencies (torch/gguf)'}"
                    )

            with self._lock:
                j = self._jobs[job_id]
                j.status = "completed"
                j.progress = 100
                j.current_file = ""
            if self._notify_cb:
                from .toasts import say

                self._notify_cb(
                    say("app"),
                    say("download_ready", name=job_name, quant=quant),
                    100,
                )

        except _DownloadCancelled:
            for pf in part_files:
                try:
                    pf.unlink(missing_ok=True)
                except OSError:
                    pass
            if not existed_before and dest_dir.exists():
                try:
                    if not any(dest_dir.iterdir()):
                        shutil.rmtree(dest_dir, ignore_errors=True)
                except OSError:
                    pass
            with self._lock:
                self._jobs[job_id].status = "cancelled"
                self._jobs[job_id].current_file = ""

        except Exception as exc:
            for pf in part_files:
                try:
                    pf.unlink(missing_ok=True)
                except OSError:
                    pass
            with self._lock:
                self._jobs[job_id].status = "failed"
                self._jobs[job_id].error = str(exc)
                self._jobs[job_id].current_file = ""
            if self._notify_cb:
                from .toasts import say

                self._notify_cb(say("app"), say("download_failed", name=job_name), None)
