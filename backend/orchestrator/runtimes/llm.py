"""Unified LLM provider registry: built-in llama.cpp, Ollama, LM Studio, and OpenAI-compatible APIs."""

from __future__ import annotations

import json
import os
import platform
import shutil
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Iterator, Literal, Optional

import httpx
from pydantic import BaseModel

from ..config import AppSettings, resolved_models_dir
from .llama_cpp import llama_cpp_manager

LlmProviderId = Literal["local", "ollama", "lmstudio", "endpoint"]


class OllamaPullJob(BaseModel):
    job_id: str
    model: str
    status: Literal["queued", "downloading", "completed", "failed", "cancelled"] = "queued"
    progress: int = 0
    completed_bytes: int = 0
    total_bytes: int = 0
    detail: str = ""
    error: str = ""
    started_at: float = 0.0
    finished_at: float = 0.0


def _clean_base_url(url: str, default: str) -> str:
    cleaned = (url or "").strip().rstrip("/")
    return cleaned if cleaned else default.rstrip("/")


def _openai_base_url(raw: str) -> str:
    base = raw.rstrip("/")
    return base if base.endswith("/v1") else f"{base}/v1"


def _is_loopback_url(url: str) -> bool:
    from urllib.parse import urlparse

    host = (urlparse(url).hostname or "").lower()
    return host in ("127.0.0.1", "localhost", "::1")


class OllamaAdapter:
    """Native Ollama HTTP client (tags, ps/VRAM, pull, delete, unload, zero-copy GGUF register)."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._pulls: dict[str, OllamaPullJob] = {}
        self._cancels: dict[str, threading.Event] = {}

    def _base(self, settings: AppSettings) -> str:
        return _clean_base_url(settings.ollama_base_url, "http://127.0.0.1:11434")

    @staticmethod
    def installer_url() -> str:
        latest = "https://github.com/ollama/ollama/releases/latest"
        os_name, arch = platform.system(), platform.machine().lower()
        x64, arm64 = {"x86_64", "amd64"}, {"arm64", "aarch64"}
        asset = None
        if os_name == "Windows":
            asset = "OllamaSetup.exe" if arch in x64 else "ollama-windows-arm64.zip" if arch in arm64 else None
        elif os_name == "Darwin" and arch in x64 | arm64:
            asset = "Ollama-darwin.zip"
        elif os_name == "Linux":
            asset = "ollama-linux-amd64.tar.zst" if arch in x64 else "ollama-linux-arm64.tar.zst" if arch in arm64 else None
        return latest + "/download/" + asset if asset else latest

    @staticmethod
    def installed_locally() -> bool:
        try:
            if shutil.which("ollama"):
                return True
            if os.name == "nt":
                return (Path.home() / "AppData" / "Local" / "Programs" / "Ollama" / "ollama.exe").is_file()
            return Path("/Applications/Ollama.app/Contents/Resources/ollama").is_file()
        except OSError:
            return False

    def status(self, settings: AppSettings) -> dict[str, Any]:
        base = self._base(settings)
        try:
            with httpx.Client(timeout=2.0, trust_env=not _is_loopback_url(base)) as client:
                tags_resp = client.get(f"{base}/api/tags")
                tags_resp.raise_for_status()
                models = tags_resp.json().get("models") or []
                loaded = self._query_ps_with_client(client, base)
            vram_mib = sum(int(m.get("size_vram_mib", 0)) for m in loaded)
            return {
                "provider": "ollama",
                "reachable": True, "installed": (self.installed_locally() or _is_loopback_url(base)), "installer_url": self.installer_url(),
                "base_url": base,
                "model_count": len(models),
                "loaded_models": loaded,
                "loaded_vram_mib": vram_mib,
                "error": "",
            }
        except Exception as exc:
            return {
                "provider": "ollama",
                "reachable": False, "installed": self.installed_locally(), "installer_url": self.installer_url(),
                "base_url": base,
                "model_count": 0,
                "loaded_models": [],
                "loaded_vram_mib": 0,
                "error": str(exc)[:180],
            }

    def _query_ps_with_client(self, client: httpx.Client, base: str) -> list[dict[str, Any]]:
        try:
            ps_resp = client.get(f"{base}/api/ps")
            if ps_resp.status_code != 200:
                return []
            rows = ps_resp.json().get("models") or []
            out: list[dict[str, Any]] = []
            for row in rows:
                size_vram = int(row.get("size_vram") or 0)
                size_total = int(row.get("size") or 0)
                out.append(
                    {
                        "id": str(row.get("name") or row.get("model") or ""),
                        "size_mib": round(size_total / (1024 * 1024)),
                        "size_vram_mib": round(size_vram / (1024 * 1024)),
                        "expires_at": str(row.get("expires_at") or ""),
                    }
                )
            return out
        except Exception:
            return []

    def list_models(self, settings: AppSettings) -> list[dict[str, Any]]:
        base = self._base(settings)
        with httpx.Client(timeout=4.0, trust_env=not _is_loopback_url(base)) as client:
            resp = client.get(f"{base}/api/tags")
            resp.raise_for_status()
            rows = resp.json().get("models") or []
            loaded_map = {m["id"]: m for m in self._query_ps_with_client(client, base)}

        items: list[dict[str, Any]] = []
        for row in rows:
            name = str(row.get("name") or row.get("model") or "")
            if not name:
                continue
            details = row.get("details") or {}
            loaded = loaded_map.get(name)
            size_bytes = int(row.get("size") or 0)
            items.append(
                {
                    "id": name,
                    "name": name,
                    "provider": "ollama",
                    "state": "loaded" if loaded else "installed",
                    "size_mb": round(size_bytes / (1024 * 1024)),
                    "vram_mib": loaded["size_vram_mib"] if loaded else 0,
                    "quant": str(details.get("quantization_level") or ""),
                    "parameter_size": str(details.get("parameter_size") or ""),
                    "family": str(details.get("family") or ""),
                }
            )
        return items

    def loaded_vram_mib(self, settings: AppSettings) -> int:
        st = self.status(settings)
        return int(st.get("loaded_vram_mib") or 0)

    def unload(self, settings: AppSettings, model: Optional[str] = None) -> list[str]:
        base = self._base(settings)
        targets: list[str] = []
        with httpx.Client(timeout=10.0, trust_env=not _is_loopback_url(base)) as client:
            if model:
                targets = [model]
            else:
                targets = [m["id"] for m in self._query_ps_with_client(client, base) if m.get("id")]
            unloaded: list[str] = []
            for target in targets:
                try:
                    resp = client.post(
                        f"{base}/api/generate",
                        json={"model": target, "prompt": "", "keep_alive": 0, "stream": False},
                    )
                    if resp.status_code < 400:
                        unloaded.append(target)
                except Exception:
                    pass
            return unloaded

    def delete_model(self, settings: AppSettings, model: str) -> None:
        base = self._base(settings)
        with httpx.Client(timeout=15.0, trust_env=not _is_loopback_url(base)) as client:
            resp = client.request("DELETE", f"{base}/api/delete", json={"name": model})
            resp.raise_for_status()

    def register_gguf(self, settings: AppSettings, *, name: str, gguf_path: Path) -> dict[str, Any]:
        """Register an already-downloaded local GGUF into Ollama via /api/create without copying weights."""
        if not gguf_path.is_file():
            raise FileNotFoundError(f"GGUF file not found: {gguf_path}")
        models_root = resolved_models_dir(settings).resolve()
        resolved = gguf_path.resolve()
        try:
            resolved.relative_to(models_root)
        except ValueError as exc:
            raise PermissionError("Refusing to register a GGUF file outside Speech Studio models folder.") from exc

        base = self._base(settings)
        clean_name = name.strip().lower().replace(" ", "-")
        payload = {
            "name": clean_name,
            "from": str(resolved),
            "stream": False,
        }
        with httpx.Client(timeout=120.0, trust_env=not _is_loopback_url(base)) as client:
            resp = client.post(f"{base}/api/create", json=payload)
            if resp.status_code >= 400:
                # Older/newer Ollama versions accept `modelfile` text syntax as fallback.
                modelfile_payload = {"name": clean_name, "modelfile": f"FROM {resolved}", "stream": False}
                resp = client.post(f"{base}/api/create", json=modelfile_payload)
            resp.raise_for_status()
            return {"ok": True, "name": clean_name, "source_path": str(resolved)}

    def list_pulls(self) -> list[OllamaPullJob]:
        with self._lock:
            return [j.model_copy() for j in self._pulls.values()]

    def start_pull(self, settings: AppSettings, model: str) -> OllamaPullJob:
        clean_model = model.strip()
        if not clean_model:
            raise ValueError("Model name is required.")
        with self._lock:
            for existing in self._pulls.values():
                if existing.model == clean_model and existing.status in ("queued", "downloading"):
                    return existing.model_copy()
            job_id = uuid.uuid4().hex[:10]
            job = OllamaPullJob(
                job_id=job_id,
                model=clean_model,
                status="queued",
                started_at=time.time(),
            )
            ev = threading.Event()
            self._pulls[job_id] = job
            self._cancels[job_id] = ev

        base = self._base(settings)
        threading.Thread(
            target=self._run_pull,
            args=(job_id, base, clean_model, ev),
            daemon=True,
        ).start()
        return job.model_copy()

    def _update_pull(self, job_id: str, **updates: Any) -> None:
        with self._lock:
            job = self._pulls.get(job_id)
            if job is None:
                return
            for k, v in updates.items():
                setattr(job, k, v)

    def _run_pull(self, job_id: str, base: str, model: str, cancel_ev: threading.Event) -> None:
        try:
            self._update_pull(job_id, status="downloading", detail="connecting")
            with httpx.Client(timeout=httpx.Timeout(600.0, connect=15.0), trust_env=not _is_loopback_url(base)) as client:
                with client.stream("POST", f"{base}/api/pull", json={"name": model, "stream": True}) as resp:
                    resp.raise_for_status()
                    for line in resp.iter_lines():
                        if cancel_ev.is_set():
                            self._update_pull(job_id, status="cancelled", finished_at=time.time())
                            return
                        if not line:
                            continue
                        try:
                            data = json.loads(line)
                        except json.JSONDecodeError:
                            continue
                        if data.get("error"):
                            raise RuntimeError(str(data["error"]))
                        total = int(data.get("total") or 0)
                        completed = int(data.get("completed") or 0)
                        pct = int(min(99, (completed * 100) / total)) if total > 0 else 0
                        self._update_pull(
                            job_id,
                            completed_bytes=completed,
                            total_bytes=total,
                            progress=pct,
                            detail=str(data.get("status") or ""),
                        )
            self._update_pull(job_id, status="completed", progress=100, detail="ready", finished_at=time.time())
        except Exception as exc:
            self._update_pull(job_id, status="failed", error=str(exc)[:240], finished_at=time.time())


class LmStudioAdapter:
    """LM Studio client using native /api/v0/models (with /v1/models fallback)."""

    def _base(self, settings: AppSettings) -> str:
        return _clean_base_url(settings.lmstudio_base_url, "http://127.0.0.1:1234")

    def status(self, settings: AppSettings) -> dict[str, Any]:
        base = self._base(settings)
        try:
            models = self.list_models(settings)
            loaded = [m for m in models if m.get("state") == "loaded"]
            return {
                "provider": "lmstudio",
                "reachable": True,
                "base_url": base,
                "model_count": len(models),
                "loaded_models": loaded,
                "loaded_vram_mib": 0,  # LM Studio API v0 does not always report exact VRAM bytes
                "error": "",
            }
        except Exception as exc:
            return {
                "provider": "lmstudio",
                "reachable": False,
                "base_url": base,
                "model_count": 0,
                "loaded_models": [],
                "loaded_vram_mib": 0,
                "error": str(exc)[:180],
            }

    def list_models(self, settings: AppSettings) -> list[dict[str, Any]]:
        base = self._base(settings)
        with httpx.Client(timeout=3.0, trust_env=not _is_loopback_url(base)) as client:
            resp = client.get(f"{base}/api/v0/models")
            if resp.status_code == 200:
                rows = resp.json().get("data") or []
                items: list[dict[str, Any]] = []
                for row in rows:
                    if row.get("type") and row.get("type") != "llm" and row.get("type") != "vlm":
                        continue
                    items.append(
                        {
                            "id": str(row.get("id") or ""),
                            "name": str(row.get("id") or ""),
                            "provider": "lmstudio",
                            "state": "loaded" if row.get("state") == "loaded" else "installed",
                            "size_mb": 0,
                            "vram_mib": 0,
                            "quant": str(row.get("quantization") or ""),
                            "parameter_size": "",
                            "family": str(row.get("arch") or ""),
                            "max_context_length": int(row.get("max_context_length") or 0),
                        }
                    )
                return [m for m in items if m["id"]]

            resp_v1 = client.get(f"{_openai_base_url(base)}/models")
            resp_v1.raise_for_status()
            rows_v1 = resp_v1.json().get("data") or []
            return [
                {
                    "id": str(row.get("id") or ""),
                    "name": str(row.get("id") or ""),
                    "provider": "lmstudio",
                    "state": "installed",
                    "size_mb": 0,
                    "vram_mib": 0,
                    "quant": "",
                    "parameter_size": "",
                    "family": "",
                }
                for row in rows_v1
                if row.get("id")
            ]


class LlmProviderRegistry:
    """Single modular gateway for built-in llama.cpp, Ollama, LM Studio, and OpenAI-compatible APIs."""

    def __init__(self) -> None:
        self.ollama = OllamaAdapter()
        self.lmstudio = LmStudioAdapter()

    def providers_status(self, settings: AppSettings) -> dict[str, Any]:
        builtin = llama_cpp_manager.status()
        ollama = self.ollama.status(settings)
        lmstudio = self.lmstudio.status(settings)
        endpoints = [e for e in settings.external_endpoints if e.kind == "llm"]
        return {
            "local": {
                "provider": "local",
                "reachable": bool(builtin["binary_ready"]),
                "binary_ready": bool(builtin["binary_ready"]),
                "binary_tag": builtin["binary_tag"],
                "running": bool(builtin["running"]),
                "model_id": builtin["model_id"],
                "device": builtin["device"],
                "loaded_vram_mib": int(builtin["vram_est_mib"] or 0),
                "install_job": builtin["install_job"],
            },
            "ollama": ollama,
            "lmstudio": lmstudio,
            "endpoint": {
                "provider": "endpoint",
                "reachable": len(endpoints) > 0,
                "endpoint_count": len(endpoints),
                "active_endpoint_id": settings.active_llm_endpoint_id,
            },
        }

    def list_models(self, settings: AppSettings, provider: Optional[LlmProviderId] = None) -> list[dict[str, Any]]:
        target = provider or settings.llm_source
        if target == "ollama":
            return self.ollama.list_models(settings)
        if target == "lmstudio":
            return self.lmstudio.list_models(settings)
        if target == "endpoint":
            return [
                {
                    "id": ep.id,
                    "name": ep.name,
                    "provider": "endpoint",
                    "state": "remote",
                    "size_mb": 0,
                    "vram_mib": 0,
                    "quant": "",
                    "parameter_size": ep.model,
                    "family": ep.protocol,
                }
                for ep in settings.external_endpoints
                if ep.kind == "llm"
            ]
        # Built-in GGUF models come from downloader catalog
        from .. import downloader

        st = llama_cpp_manager.status()
        items: list[dict[str, Any]] = []
        for entry in downloader.build_catalog(settings):
            if entry.kind != "llm" or not entry.installed:
                continue
            items.append(
                {
                    "id": entry.id,
                    "name": entry.name,
                    "provider": "local",
                    "state": "loaded" if st["running"] and st["model_id"] == entry.id else "installed",
                    "size_mb": entry.disk_mb,
                    "vram_mib": st["vram_est_mib"] if st["running"] and st["model_id"] == entry.id else entry.vram_mib,
                    "quant": entry.installed_quant or "",
                    "parameter_size": "",
                    "family": entry.family_name,
                }
            )
        return items

    def _resolve_chat_target(
        self,
        settings: AppSettings,
        *,
        provider: Optional[LlmProviderId] = None,
        model: Optional[str] = None,
    ) -> tuple[str, str, str]:
        """Return (base_url_v1, api_key, model_name)."""
        src = provider or settings.llm_source
        if src == "local":
            st = llama_cpp_manager.status()
            if not st["running"] or not st["base_url"]:
                raise RuntimeError("No local GGUF LLM is currently loaded.")
            return str(st["base_url"]), "", str(model or st["model_id"] or "local")
        if src == "ollama":
            base = _openai_base_url(_clean_base_url(settings.ollama_base_url, "http://127.0.0.1:11434"))
            return base, "", str(model or settings.active_llm_model or "")
        if src == "lmstudio":
            base = _openai_base_url(_clean_base_url(settings.lmstudio_base_url, "http://127.0.0.1:1234"))
            return base, "", str(model or settings.active_llm_model or "")
        ep = next((e for e in settings.external_endpoints if e.kind == "llm" and e.id == settings.active_llm_endpoint_id), None)
        if ep is None:
            raise ValueError("No external LLM endpoint configured.")
        return _openai_base_url(ep.base_url), ep.api_key.strip(), str(model or ep.model)

    def test_connection(
        self,
        settings: AppSettings,
        *,
        provider: Optional[LlmProviderId] = None,
        model: Optional[str] = None,
    ) -> dict[str, Any]:
        t0 = time.perf_counter()
        try:
            src = provider or settings.llm_source
            if src == "ollama":
                st = self.ollama.status(settings)
                return {
                    "ok": bool(st["reachable"]),
                    "latency_ms": round((time.perf_counter() - t0) * 1000),
                    "detail": f"{st['model_count']} models" if st["reachable"] else st["error"],
                }
            if src == "lmstudio":
                st = self.lmstudio.status(settings)
                return {
                    "ok": bool(st["reachable"]),
                    "latency_ms": round((time.perf_counter() - t0) * 1000),
                    "detail": f"{st['model_count']} models" if st["reachable"] else st["error"],
                }
            base, api_key, target_model = self._resolve_chat_target(settings, provider=src, model=model)
            headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
            with httpx.Client(timeout=8.0, trust_env=not _is_loopback_url(base)) as client:
                resp = client.get(f"{base}/models", headers=headers)
            return {
                "ok": resp.status_code < 400,
                "latency_ms": round((time.perf_counter() - t0) * 1000),
                "detail": target_model if resp.status_code < 400 else resp.text[:200],
            }
        except Exception as exc:
            return {
                "ok": False,
                "latency_ms": round((time.perf_counter() - t0) * 1000),
                "detail": str(exc)[:200],
            }

    def stream_chat(
        self,
        settings: AppSettings,
        *,
        messages: list[dict[str, str]],
        provider: Optional[LlmProviderId] = None,
        model: Optional[str] = None,
        temperature: float = 0.7,
        top_p: float = 0.9,
        max_tokens: int = 256,
    ) -> Iterator[str]:
        base, api_key, target_model = self._resolve_chat_target(settings, provider=provider, model=model)
        headers = {"Content-Type": "application/json"}
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"
        payload = {
            "model": target_model,
            "messages": messages,
            "temperature": temperature,
            "top_p": top_p,
            "max_tokens": max_tokens,
            "stream": True,
        }
        with httpx.Client(timeout=httpx.Timeout(120.0, connect=10.0), trust_env=not _is_loopback_url(base)) as client:
            with client.stream("POST", f"{base}/chat/completions", headers=headers, json=payload) as resp:
                resp.raise_for_status()
                for line in resp.iter_lines():
                    if not line or not line.startswith("data:"):
                        continue
                    raw = line[5:].strip()
                    if raw == "[DONE]":
                        break
                    try:
                        chunk = json.loads(raw)
                        delta = (chunk.get("choices") or [{}])[0].get("delta") or {}
                        token = delta.get("content")
                        if token:
                            yield str(token)
                    except json.JSONDecodeError:
                        continue

    def unload_all(self, settings: AppSettings) -> list[str]:
        unloaded: list[str] = []
        if llama_cpp_manager.eject():
            unloaded.append("llama.cpp")
        try:
            for name in self.ollama.unload(settings):
                unloaded.append(f"ollama:{name}")
        except Exception:
            pass
        return unloaded


llm_registry = LlmProviderRegistry()
