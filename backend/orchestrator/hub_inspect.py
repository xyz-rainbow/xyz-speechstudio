"""Hugging Face, ModelScope, and direct URL model inspection & Hub search."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any, Literal, Optional
from urllib.parse import unquote, urlparse

import httpx
from huggingface_hub import HfApi, hf_hub_url
from pydantic import BaseModel, Field

from .catalog_capabilities import ModelKind


_ALLOWED_HF_EXTS = (".gguf", ".onnx", ".bin", ".safetensors", ".pth", ".pt", ".tiktoken")
_META_HF_EXTS = (".json", ".txt", ".model")



class HfInspectFile(BaseModel):
    filename: str
    size_bytes: int
    size_mb: float
    recommended: bool = False
    download_url: Optional[str] = None
    quant_label: str = ""
    vram_fit: Literal["optimal", "tight", "cpu_only", "unknown"] = "unknown"


class HfInspectResponse(BaseModel):
    source: Literal["huggingface", "modelscope", "direct"] = "huggingface"
    repo_id: str
    suggested_name: str
    suggested_kind: ModelKind
    files: list[HfInspectFile]
    crispasr_ready: bool = False
    crispasr_backend: Optional[str] = None
    crispasr_reason: str = ""
    can_convert_gguf: bool = False
    convert_script: Optional[str] = None


class HubModelSummary(BaseModel):
    gpu_fit: Literal["likely_fits", "does_not_fit", "unknown"] = "unknown"
    gpu_vram_mib: Optional[int] = None
    gpu_quant: Optional[str] = None
    repo_id: str
    name: str
    author: str = ""
    downloads: int = 0
    likes: int = 0
    tags: list[str] = Field(default_factory=list)
    pipeline_tag: str = ""
    crispasr_ready: bool = False
    crispasr_backend: Optional[str] = None
    crispasr_reason: str = ""


class HubSearchResponse(BaseModel):
    gpu_total_mib: Optional[int] = None
    gpu_free_mib: Optional[int] = None
    gpu_candidate_limit: Optional[int] = None
    kind: ModelKind
    query: str = ""
    page: int = 1
    page_size: int = 6
    has_more: bool = False
    items: list[HubModelSummary] = Field(default_factory=list)



_CRISPASR_CONVERTERS: dict[str, str] = {
    "qwen3-tts": "models/convert-qwen3-tts-to-gguf.py",
    "f5-tts": "models/convert-f5-tts-to-gguf.py",
    "chatterbox": "models/convert-chatterbox-to-gguf.py",
    "cosyvoice3-tts": "models/convert-cosyvoice3-to-gguf.py",
    "orpheus": "models/convert-orpheus-to-gguf.py",
    "indextts": "models/convert-indextts-to-gguf.py",
    "kokoro": "models/convert-kokoro-to-gguf.py",
    "piper": "models/convert-piper-to-gguf.py",
    "bark": "models/convert-bark-to-gguf.py",
    "dia": "models/convert-dia-to-gguf.py",
    "zonos": "models/convert-zonos-to-gguf.py",
    "csm": "models/convert-csm-to-gguf.py",
    "parler-tts": "models/convert-parler-to-gguf.py",
    "outetts": "models/convert-outetts-to-gguf.py",
    "melotts": "models/convert-melotts-to-gguf.py",
    "pocket-tts": "models/convert-pocket-tts-to-gguf.py",
    "supertonic": "models/convert-supertonic3-to-gguf.py",
    "vibevoice": "models/convert-vibevoice-to-gguf.py",
    "parakeet": "models/convert-parakeet-to-gguf.py",
    "moonshine": "models/convert-moonshine-to-gguf.py",
    "canary": "models/convert-canary-to-gguf.py",
    "sensevoice": "models/convert-sensevoice-to-gguf.py",
    "granite": "models/convert-granite-speech-to-gguf.py",
    "voxtral": "models/convert-voxtral-to-gguf.py",
    "cohere": "models/convert-cohere-asr-to-gguf.py",
    "funasr": "models/convert-funasr-to-gguf.py",
    "paraformer": "models/convert-paraformer-to-gguf.py",
    "wav2vec2": "models/convert-wav2vec2-to-gguf.py",
    "qwen3": "models/convert-qwen3-asr-to-gguf.py",
}

_ALLOWED_CONVERTER_SCRIPTS: frozenset[str] = frozenset(_CRISPASR_CONVERTERS.values())



def _validate_converter_script(convert_script: str) -> str:
    cleaned = (convert_script or "").strip().lstrip("/")
    if cleaned not in _ALLOWED_CONVERTER_SCRIPTS:
        raise ValueError(f"Unsupported converter script: {convert_script}")
    return cleaned


_BACKEND_KEYWORDS: tuple[tuple[str, str], ...] = (
    ("qwen3-tts", "qwen3-tts"),
    ("qwen3_tts", "qwen3-tts"),
    ("qwen3-asr", "qwen3"),
    ("f5-tts", "f5-tts"),
    ("f5_tts", "f5-tts"),
    ("cosyvoice3", "cosyvoice3-tts"),
    ("cosyvoice", "cosyvoice3-tts"),
    ("chatterbox", "chatterbox"),
    ("orpheus", "orpheus"),
    ("indextts", "indextts"),
    ("index-tts", "indextts"),
    ("kokoro", "kokoro"),
    ("piper", "piper"),
    ("bark", "bark"),
    ("dia-tts", "dia"),
    ("nari-labs/dia", "dia"),
    ("zonos", "zonos"),
    ("sesame/csm", "csm"),
    ("csm-1b", "csm"),
    ("parler", "parler-tts"),
    ("outetts", "outetts"),
    ("melotts", "melotts"),
    ("pocket-tts", "pocket-tts"),
    ("supertonic", "supertonic"),
    ("vibevoice", "vibevoice"),
    ("parakeet", "parakeet"),
    ("moonshine", "moonshine"),
    ("canary", "canary"),
    ("sensevoice", "sensevoice"),
    ("granite", "granite"),
    ("voxtral", "voxtral"),
    ("cohere", "cohere"),
    ("funasr", "funasr"),
    ("paraformer", "paraformer"),
    ("wav2vec2", "wav2vec2"),
    ("whisper", "whisper"),
)


def _infer_crispasr_backend(
    repo_id: str,
    *,
    tags: Optional[list[str]] = None,
    files: Optional[list[str]] = None,
    config_json: Optional[dict[str, Any]] = None,
) -> Optional[str]:
    haystack_parts = [repo_id.lower()]
    if tags:
        haystack_parts.extend(str(t).lower() for t in tags)
    if files:
        haystack_parts.extend(str(f).lower() for f in files[:30])
    if config_json:
        for key in ("model_type", "architectures"):
            val = config_json.get(key)
            if isinstance(val, str):
                haystack_parts.append(val.lower())
            elif isinstance(val, list):
                haystack_parts.extend(str(x).lower() for x in val)
    haystack = " ".join(haystack_parts)
    for kw, backend in _BACKEND_KEYWORDS:
        if kw in haystack:
            return backend
    return None


def detect_crispasr_compatibility(
    repo_id: str,
    *,
    files: Optional[list[str]] = None,
    tags: Optional[list[str]] = None,
    config_json: Optional[dict[str, Any]] = None,
    inspect_files_known: bool = False,
) -> dict[str, Any]:
    from .crispasr import list_compiled_backends

    compiled = list_compiled_backends()
    backend = _infer_crispasr_backend(repo_id, tags=tags, files=files, config_json=config_json)
    low_repo = repo_id.lower()
    low_tags = {str(t).lower() for t in (tags or [])}
    gguf_files = [f for f in (files or []) if f.lower().endswith(".gguf")]
    has_gguf = bool(gguf_files) or ("gguf" in low_repo) or ("gguf" in low_tags)

    if backend and backend in compiled:
        if has_gguf:
            return {
                "crispasr_ready": True,
                "crispasr_backend": backend,
                "crispasr_reason": f"Ready · CrispASR ({backend})",
                "can_convert_gguf": False,
                "convert_script": None,
            }
        if not inspect_files_known and "auto-download" in compiled[backend] and backend in {
            "kokoro",
            "piper",
            "parakeet",
            "moonshine",
            "chatterbox",
            "cosyvoice3-tts",
            "orpheus",
            "indextts",
        }:
            return {
                "crispasr_ready": True,
                "crispasr_backend": backend,
                "crispasr_reason": f"Ready · CrispASR ({backend})",
                "can_convert_gguf": False,
                "convert_script": None,
            }
        script = _CRISPASR_CONVERTERS.get(backend)
        return {
            "crispasr_ready": False,
            "crispasr_backend": backend,
            "crispasr_reason": (
                f"Not ready: falta archivo .gguf para el backend CrispASR '{backend}'"
                + (f" (conversión disponible vía {Path(script).name})." if script else ".")
            ),
            "can_convert_gguf": bool(script),
            "convert_script": script,
        }

    if inspect_files_known and gguf_files:
        return {
            "crispasr_ready": True,
            "crispasr_backend": backend,
            "crispasr_reason": f"Ready · Archivo GGUF detectado ({gguf_files[0]})",
            "can_convert_gguf": False,
            "convert_script": None,
        }

    return {
        "crispasr_ready": False,
        "crispasr_backend": backend,
        "crispasr_reason": (
            "Not ready: arquitectura no implementada en CrispASR o sin archivos .gguf compatibles."
        ),
        "can_convert_gguf": False,
        "convert_script": None,
    }


_QUANT_TOKEN_RE = re.compile(
    r"(IQ\d+_[A-Za-z0-9]+|Q\d+_K(?:_[A-Z0-9]+)?|Q\d+_\d+|BF16|F16|FP16|F32)",
    re.IGNORECASE,
)


def _extract_quant_label(filename: str) -> str:
    m = _QUANT_TOKEN_RE.search(filename)
    return m.group(1).upper() if m else ""


def _hub_filter_parameters(format, language, license, library, sort):
    import re

    sort_values = {"downloads": "downloads", "trending": "trending_score",
                   "updated": "last_modified", "newest": "created_at", "likes": "likes"}
    licenses = {"mit", "apache-2.0", "cc-by-4.0", "cc-by-sa-4.0", "cc-by-nc-4.0",
                "cc-by-nc-sa-4.0", "cc0-1.0", "bsd-2-clause", "bsd-3-clause", "mpl-2.0",
                "cc-by-nc", "gpl-3.0", "agpl-3.0", "lgpl-3.0", "unlicense"}
    formats = {"gguf", "safetensors", "onnx"}
    if sort not in sort_values:
        raise ValueError("Unsupported Hub sort")
    if format and format not in formats:
        raise ValueError("Unsupported Hub format")
    if license and license not in licenses:
        raise ValueError("Unsupported Hub license")
    if language and not re.fullmatch(r"[a-z]{2,3}(?:-[a-z]{2,4})?", language):
        raise ValueError("Invalid Hub language")
    if library and not re.fullmatch(r"[a-z0-9][a-z0-9_.-]{0,31}", library):
        raise ValueError("Invalid Hub library")
    filters = list(dict.fromkeys(item for item in (
        format, library, f"language:{language}" if language else None,
        f"license:{license}" if license else None,
    ) if item))
    return filters, sort_values[sort]


def _hub_gpu_estimates(kind, catalog, total, free, format):
    if total <= 0 or free < 0 or free > total:
        return {}
    matches = {}
    for item in catalog:
        if item.kind != kind or item.custom or item.download_only or not item.runtime_supported:
            continue
        q = next((q for q in item.quants if item.installed_quant and q.id == item.installed_quant), None)
        q = q or next((q for q in item.quants if q.recommended), None)
        if not q or q.vram_mib <= 0 or q.compute_type in {"cpu", "cpu_only"}:
            continue
        if format and not any(f.lower().endswith("." + format) for f in q.files):
            continue
        status = "likely_fits" if q.vram_mib <= free else ("does_not_fit" if q.vram_mib > total else "unknown")
        matches.setdefault(item.repo_id.casefold(), []).append((status, q.vram_mib, q.id))
    # Conflicting published artifact choices are intentionally not guessed.
    return {repo: values[0] for repo, values in matches.items() if len(set(values)) == 1}


def search_hf_hub(
    kind: ModelKind,
    query: str = "",
    page: int = 1,
    page_size: int = 6,
    ready_only: bool = True,
    format: Optional[str] = None,
    language: Optional[str] = None,
    license: Optional[str] = None,
    library: Optional[str] = None,
    sort: str = "downloads",
    gpu_order: bool = False,
    gpu_catalog: tuple = (),
    gpu_memory: tuple[int, int] = (0, 0),
) -> HubSearchResponse:
    safe_page = max(1, page)
    safe_size = max(1, min(20, page_size))
    pipeline_map: dict[str, Optional[str]] = {
        "tts": "text-to-speech",
        "stt": "automatic-speech-recognition",
        "live": "audio-to-audio",
        "llm": "text-generation",
    }
    pipeline_tag = pipeline_map.get(kind, "text-to-speech")

    filters, remote_sort = _hub_filter_parameters(format, language, license, library, sort)
    api = HfApi()
    raw_query = query.strip()
    candidate_cap = 120
    needed = 32 if gpu_order else safe_page * safe_size + 1
    fits = _hub_gpu_estimates(kind, gpu_catalog, *gpu_memory, format) if gpu_order else {}

    candidates: list[Any] = []
    seen_ids: set[str] = set()

    def _collect(search_text: Optional[str], limit: int, ptag: Optional[str] = pipeline_tag) -> None:
        for m in api.list_models(
            pipeline_tag=ptag,
            search=search_text or None,
            sort=remote_sort,
            **({"filter": filters} if filters else {}),
            limit=limit,
        ):
            rid = getattr(m, "id", "") or ""
            if rid and rid not in seen_ids:
                seen_ids.add(rid)
                candidates.append(m)
                if gpu_order and len(candidates) >= candidate_cap:
                    return

    if format:
        _collect(raw_query, max(needed * (3 if ready_only else 2), 24))
    elif kind == "llm":
        gguf_q = f"{raw_query} gguf".strip() if raw_query else "gguf"
        _collect(gguf_q, max(needed * 3, 24), "text-generation")
    elif kind == "live":
        live_q = f"{raw_query} gguf".strip() if raw_query else "haru gguf"
        _collect(live_q, max(needed * 3, 24), None)
        if len(candidates) < needed:
            _collect(raw_query or "gguf", max(needed * 2, 18), "audio-to-audio")
    elif ready_only:
        gguf_q = f"{raw_query} gguf".strip() if raw_query else "gguf"
        _collect(gguf_q, max(needed * 3, 24))
        if len(candidates) < needed and raw_query:
            _collect(raw_query, max(needed * 3, 24))
    else:
        _collect(raw_query, max(needed * 2, 18))

    annotated: list[HubModelSummary] = []
    for m in candidates:
        rid = getattr(m, "id", "") or ""
        parts = rid.split("/", 1)
        author = parts[0] if len(parts) == 2 else ""
        short_name = parts[1] if len(parts) == 2 else rid
        tags = [str(t) for t in (getattr(m, "tags", None) or [])]
        low_rid = rid.lower()
        low_tags = [t.lower() for t in tags]
        if kind in ("llm", "live"):
            has_gguf_hint = "gguf" in low_rid or "gguf" in low_tags
            if ready_only and not has_gguf_hint:
                continue
            compat = {
                "crispasr_ready": has_gguf_hint,
                "crispasr_backend": "llama.cpp" if kind == "llm" else "speech.cpp",
                "crispasr_reason": "GGUF ready" if has_gguf_hint else "GGUF file required",
            }
        else:
            compat = detect_crispasr_compatibility(rid, tags=tags, inspect_files_known=False)
            if ready_only and not compat["crispasr_ready"]:
                continue
        fit, vram, quant = fits.get(rid.casefold(), ("unknown", None, None))
        annotated.append(
            HubModelSummary(
                gpu_fit=fit, gpu_vram_mib=vram, gpu_quant=quant,
                repo_id=rid,
                name=short_name,
                author=author,
                downloads=int(getattr(m, "downloads", 0) or 0),
                likes=int(getattr(m, "likes", 0) or 0),
                tags=tags[:6],
                pipeline_tag=str(getattr(m, "pipeline_tag", pipeline_tag or "") or ""),
                crispasr_ready=bool(compat["crispasr_ready"]),
                crispasr_backend=compat["crispasr_backend"],
                crispasr_reason=str(compat["crispasr_reason"]),
            )
        )

    if gpu_order:
        priority = {"likely_fits": 0, "unknown": 1, "does_not_fit": 2}
        annotated.sort(key=lambda item: priority[item.gpu_fit])
    start = (safe_page - 1) * safe_size
    page_items = annotated[start : start + safe_size]
    has_more = len(annotated) > start + safe_size
    return HubSearchResponse(
        kind=kind,
        query=raw_query,
        page=safe_page,
        page_size=safe_size,
        has_more=has_more,
        gpu_total_mib=gpu_memory[0] or None,
        gpu_free_mib=gpu_memory[1] if gpu_memory[0] else None,
        gpu_candidate_limit=candidate_cap if gpu_order else None,
        items=page_items,
    )


def parse_hf_repo_id(url_or_id: str) -> str:
    raw = url_or_id.strip().rstrip("/")
    if not raw:
        raise ValueError("Hugging Face URL or repo ID is empty.")
    if raw.startswith(("http://", "https://")):
        parsed = urlparse(raw)
        if "huggingface.co" not in parsed.netloc.lower():
            raise ValueError("URL must point to huggingface.co")
        parts = [p for p in parsed.path.split("/") if p]
        if len(parts) < 2:
            raise ValueError("Could not extract owner/repo from Hugging Face URL.")
        return f"{parts[0]}/{parts[1]}"
    parts = [p for p in raw.split("/") if p]
    if len(parts) != 2:
        raise ValueError("Expected format owner/repo or https://huggingface.co/owner/repo")
    return f"{parts[0]}/{parts[1]}"


def inspect_hf_repo(url_or_id: str) -> HfInspectResponse:
    repo_id = parse_hf_repo_id(url_or_id)
    api = HfApi()
    info = api.model_info(repo_id, files_metadata=True)
    siblings = info.siblings or []

    from .runtimes.vram_arbiter import classify_vram_fit, query_gpu_info

    total_vram_mib = int(query_gpu_info().get("total_mib") or 0)
    files: list[HfInspectFile] = []
    for s in siblings:
        fname = getattr(s, "rfilename", "") or ""
        size = int(getattr(s, "size", 0) or 0)
        low = fname.lower()
        if low.endswith(_ALLOWED_HF_EXTS) or low in (
            "config.json",
            "tokenizer.json",
            "vocabulary.txt",
            "vocabulary.json",
            "preprocessor_config.json",
            "vocab.txt",
            "vocab.json",
        ):
            size_mb = round(size / (1024 * 1024), 1)
            rec = low.endswith((".gguf", ".onnx", "model.bin")) and "f32" not in low
            est_vram = int(size_mb * 1.15) + 450 if low.endswith(".gguf") else 0
            fit = classify_vram_fit(est_vram, total_vram_mib) if low.endswith(".gguf") else "unknown"
            files.append(
                HfInspectFile(
                    filename=fname,
                    size_bytes=size,
                    size_mb=size_mb,
                    recommended=rec,
                    quant_label=_extract_quant_label(fname),
                    vram_fit=fit,
                )
            )

    low_repo = repo_id.lower()
    raw_tags = [str(t).lower() for t in (getattr(info, "tags", None) or [])]
    if any(k in low_repo for k in ("haru", "moshi", "glm-4-voice", "lfm2-audio")) or "audio-to-audio" in raw_tags:
        suggested_kind: ModelKind = "live"
    elif "text-generation" in raw_tags or any(k in low_repo for k in ("instruct", "chat", "llama", "gemma", "qwen3-", "mistral")):
        suggested_kind = "llm"
    elif any(k in low_repo for k in ("tts", "xtts", "kokoro", "qwen3-tts", "bark", "f5", "fish")):
        suggested_kind = "tts"
    else:
        suggested_kind = "stt"
    suggested_name = repo_id.split("/")[-1].replace("-", " ")

    config_json: Optional[dict[str, Any]] = None
    all_names = [getattr(s, "rfilename", "") or "" for s in siblings]
    if "config.json" in all_names:
        try:
            with httpx.Client(follow_redirects=True, timeout=6.0) as client:
                r = client.get(hf_hub_url(repo_id=repo_id, filename="config.json"))
                if r.status_code < 400:
                    parsed = r.json()
                    if isinstance(parsed, dict):
                        config_json = parsed
        except Exception:
            pass

    compat = detect_crispasr_compatibility(
        repo_id,
        files=all_names,
        tags=[str(t) for t in (getattr(info, "tags", None) or [])],
        config_json=config_json,
        inspect_files_known=True,
    )
    return HfInspectResponse(
        source="huggingface",
        repo_id=repo_id,
        suggested_name=suggested_name,
        suggested_kind=suggested_kind,
        files=files,
        **compat,
    )


def _inspect_modelscope(url: str) -> HfInspectResponse:
    parsed = urlparse(url.strip())
    parts = [p for p in parsed.path.split("/") if p]
    if len(parts) >= 3 and parts[0] == "models":
        owner, repo = parts[1], parts[2]
    elif len(parts) >= 2:
        owner, repo = parts[0], parts[1]
    else:
        raise ValueError("Could not extract owner/repo from ModelScope URL.")

    api_url = f"https://modelscope.cn/api/v1/models/{owner}/{repo}/repo/files?Recursive=True"
    with httpx.Client(follow_redirects=True, timeout=20.0) as client:
        resp = client.get(api_url)
        resp.raise_for_status()
        payload = resp.json()

    raw_files = (payload.get("Data") or {}).get("Files") or []
    files: list[HfInspectFile] = []
    for item in raw_files:
        if item.get("Type") != "blob":
            continue
        fpath = str(item.get("Path") or "")
        size = int(item.get("Size") or 0)
        low = fpath.lower()
        if low.endswith(_ALLOWED_HF_EXTS + _META_HF_EXTS):
            dl_url = f"https://modelscope.cn/models/{owner}/{repo}/resolve/master/{fpath}"
            files.append(
                HfInspectFile(
                    filename=fpath,
                    size_bytes=size,
                    size_mb=round(size / (1024 * 1024), 1),
                    recommended=low.endswith((".gguf", ".onnx", "model.bin", ".pth")),
                    download_url=dl_url,
                )
            )
    low_repo = f"{owner}/{repo}".lower()
    is_tts = any(k in low_repo for k in ("tts", "xtts", "kokoro", "cosyvoice", "fish"))
    compat = detect_crispasr_compatibility(
        f"{owner}/{repo}",
        files=[f.filename for f in files],
        inspect_files_known=True,
    )
    return HfInspectResponse(
        source="modelscope",
        repo_id=f"{owner}/{repo}",
        suggested_name=repo.replace("-", " "),
        suggested_kind="tts" if is_tts else "stt",
        files=files,
        **compat,
    )


def _inspect_direct_url(url: str) -> HfInspectResponse:
    clean = url.strip()
    parsed = urlparse(clean)
    fname = Path(unquote(parsed.path)).name or "model.bin"
    size = 0
    try:
        with httpx.Client(follow_redirects=True, timeout=15.0) as client:
            r = client.head(clean)
            if r.status_code < 400:
                size = int(r.headers.get("content-length") or 0)
    except Exception:
        pass

    low = fname.lower()
    is_tts = any(k in clean.lower() for k in ("tts", "qwen", "xtts", "kokoro", "fish"))
    compat = detect_crispasr_compatibility(clean, files=[fname], inspect_files_known=True)
    return HfInspectResponse(
        source="direct",
        repo_id=clean,
        suggested_name=Path(fname).stem.replace("-", " "),
        suggested_kind="tts" if is_tts else "stt",
        files=[
            HfInspectFile(
                filename=fname,
                size_bytes=size,
                size_mb=round(size / (1024 * 1024), 1),
                recommended=True,
                download_url=clean,
            )
        ],
        **compat,
    )


def inspect_model_url(url_or_id: str) -> HfInspectResponse:
    raw = url_or_id.strip()
    if not raw:
        raise ValueError("Model URL is empty.")
    low = raw.lower()
    if low.startswith(("http://", "https://")):
        host = urlparse(raw).netloc.lower()
        if "huggingface.co" in host:
            return inspect_hf_repo(raw)
        if "modelscope.cn" in host:
            return _inspect_modelscope(raw)
        return _inspect_direct_url(raw)
    return inspect_hf_repo(raw)


