"""Managed speech.cpp HTTP/WebSocket dialogue server adapter.

Strictly resolves speech.cpp through ManagedRuntimeManager (no system PATH).
Dynamically inspects any .gguf model via `speech info` and `/v1/models` to produce
declarative ParameterSpec schemas with zero model-specific UI hardcoding.
"""

from __future__ import annotations

import atexit
import re
import socket
import subprocess
import threading
import time
from pathlib import Path
from typing import Any, Optional

import httpx

from ..catalog_capabilities import (
    ParameterGroup,
    ParameterKind,
    ParameterSpec,
    default_parameter_schema_for_engine,
)
from ..config import DEFAULT_TMP_DIR, AppSettings, load_settings, resolved_models_dir
from .manager import runtime_manager

_OPTION_HEADER_RE = re.compile(r"^options\s+(.+)$")
_OPTION_CONT_RE = re.compile(r"^\s{8,}(\S+)\s+(.+)$")
_RANGE_FROM_TO_RE = re.compile(r"from\s+(-?\d+(?:\.\d+)?)\s+to\s+(-?\d+(?:\.\d+)?)", re.IGNORECASE)
_RANGE_ABOVE_TO_RE = re.compile(r"above\s+(-?\d+(?:\.\d+)?)\s+to\s+(-?\d+(?:\.\d+)?)", re.IGNORECASE)
_RANGE_FROM_ONLY_RE = re.compile(r"from\s+(-?\d+(?:\.\d+)?)(?![^\,;]*\bto\b)", re.IGNORECASE)
_DEFAULT_RE = re.compile(r"default\s+([^\s,;]+)", re.IGNORECASE)
_ONE_OF_RE = re.compile(r"one of\s+([a-z0-9_,\s-]+?)(?:\s*\(|;|$)", re.IGNORECASE)
_DEVICE_LINE_RE = re.compile(r"^(\S+)\s+(gpu|igpu|cpu)\s+(.+)$", re.IGNORECASE)

_PARAM_GROUPS: dict[str, tuple[ParameterGroup, str, str]] = {
    "name": ("identity", "Character Name", "live.param.name"),
    "persona": ("identity", "Persona / Style", "live.param.persona"),
    "gender": ("identity", "Gender", "live.param.gender"),
    "other_name": ("context", "User Name", "live.param.otherName"),
    "relationship": ("context", "Relationship", "live.param.relationship"),
    "situation": ("context", "Situation", "live.param.situation"),
    "language": ("context", "Language", "live.param.language"),
    "backchannel": ("turn_taking", "Backchannel Frequency", "live.param.backchannel"),
    "speak_first": ("turn_taking", "Speak First", "live.param.speakFirst"),
    "eop_bias": ("turn_taking", "EOP Bias", "live.param.eopBias"),
    "max_seconds": ("system", "Max Session Seconds", "live.param.maxSeconds"),
    "temperature": ("sampling", "Temperature", "live.param.temperature"),
    "top_k": ("sampling", "Top K", "live.param.topK"),
    "top_p": ("sampling", "Top P", "live.param.topP"),
    "guidance_scale": ("sampling", "Guidance Scale", "live.param.guidanceScale"),
    "seed": ("sampling", "Seed", "live.param.seed"),
    "voice": ("voice", "Reference Voice", "live.param.voice"),
}

_FLAG_NAMES: dict[str, str] = {
    "language": "language",
    "max_seconds": "max-seconds",
    "name": "name",
    "persona": "persona",
    "gender": "gender",
    "backchannel": "backchannel",
    "other_name": "other-name",
    "relationship": "relationship",
    "situation": "situation",
    "temperature": "temperature",
    "top_k": "top-k",
    "top_p": "top-p",
    "guidance_scale": "guidance-scale",
    "eop_bias": "eop-bias",
    "seed": "seed",
}


def _find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def parse_speech_info(raw_text: str) -> tuple[dict[str, Any], list[ParameterSpec]]:
    """Parse stdout of `speech info <model.gguf>` into metadata + declarative ParameterSpec[]."""
    meta: dict[str, Any] = {}
    option_lines: list[str] = []
    in_options = False

    for line in raw_text.splitlines():
        if not line.strip():
            in_options = False
            continue
        if in_options:
            m = _OPTION_CONT_RE.match(line)
            if m:
                option_lines.append(f"{m.group(1)} {m.group(2)}")
                continue
            in_options = False
        om = _OPTION_HEADER_RE.match(line)
        if om:
            in_options = True
            option_lines.append(om.group(1).strip())
            continue
        parts = re.split(r"\s{2,}", line.strip(), maxsplit=1)
        if len(parts) == 2:
            meta[parts[0].strip().lower()] = parts[1].strip()
        elif "name" not in meta:
            meta["name"] = line.strip()

    specs: list[ParameterSpec] = []
    for entry in option_lines:
        m = re.match(r"^([a-z0-9_]+)\s+(.+)$", entry)
        if not m:
            continue
        key, desc = m.group(1), m.group(2)
        group, label, label_key = _PARAM_GROUPS.get(key, ("sampling", key.replace("_", " ").title(), ""))
        steers = "steers" in desc.lower()
        kind: ParameterKind = "string"
        default: Any = None
        min_v: Optional[float] = None
        max_v: Optional[float] = None
        step_v: Optional[float] = None
        choices: list[str] = []

        if key == "voice":
            kind = "voice_ref"
            default = ""
        elif key in ("persona", "situation"):
            kind = "text"
            default = ""
        elif desc.lower().startswith("bool"):
            kind = "bool"
            dm = _DEFAULT_RE.search(desc)
            default = dm.group(1).lower() == "true" if dm else False
        elif desc.lower().startswith("int"):
            kind = "int"
            dm = _DEFAULT_RE.search(desc)
            default = int(float(dm.group(1))) if dm else None
            step_v = 1.0
        elif desc.lower().startswith("float"):
            kind = "float"
            dm = _DEFAULT_RE.search(desc)
            default = float(dm.group(1)) if dm else None
            step_v = 0.05 if key in ("temperature", "top_p", "guidance_scale") else 0.5
        else:
            om = _ONE_OF_RE.search(desc)
            if om:
                raw_choices = [c.strip() for c in re.split(r"[,\s]+", om.group(1)) if c.strip()]
                if raw_choices:
                    kind = "enum"
                    choices = list(dict.fromkeys(([""] if key == "gender" else []) + (["auto"] if "or auto" in desc.lower() and "auto" not in raw_choices else []) + raw_choices))
                    dm = _DEFAULT_RE.search(desc)
                    default = dm.group(1) if dm else choices[0]
            else:
                kind = "string"
                dm = _DEFAULT_RE.search(desc)
                default = dm.group(1) if dm else ""

        rm = _RANGE_FROM_TO_RE.search(desc)
        if rm:
            min_v, max_v = float(rm.group(1)), float(rm.group(2))
        else:
            am = _RANGE_ABOVE_TO_RE.search(desc)
            if am:
                low, high = float(am.group(1)), float(am.group(2))
                min_v = low + (0.05 if low == 0 else 0.0) if key != "max_seconds" else 10.0
                max_v = high
            else:
                fm = _RANGE_FROM_ONLY_RE.search(desc)
                if fm:
                    min_v = float(fm.group(1))
                    if key == "temperature":
                        max_v = 2.0

        specs.append(
            ParameterSpec(
                key=key,
                label=label,
                label_key=label_key,
                kind=kind,
                group=group,
                default=default,
                min=min_v,
                max=max_v,
                step=step_v,
                choices=choices,
                steers=steers,
                mutable_live=False,  # speech.cpp freezes request options at dialogue start
            )
        )

    if not specs:
        specs = default_parameter_schema_for_engine("speech-cpp-dialogue")
    return meta, specs


class SpeechCppServerManager:
    """Lifecycle manager for a single persistent `speech serve` dialogue instance."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._op_lock = threading.Lock()
        self._proc: Optional[subprocess.Popen] = None
        self._port: int = 0
        self._model_id: str = ""
        self._model_path: str = ""
        self._device: str = "gpu"
        self._vram_est_mib: int = 0
        self._started_at: float = 0.0
        self._stderr_log: Optional[Path] = None
        self._active_params: dict[str, Any] = {}
        atexit.register(self.eject)

    def binary(self) -> Optional[Path]:
        return runtime_manager.resolve_binary("speech.cpp")

    def is_available(self) -> bool:
        return self.binary() is not None

    def list_devices(self) -> list[dict[str, str]]:
        exe = self.binary()
        if exe is None:
            return []
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        try:
            proc = subprocess.run(
                [str(exe), "devices"],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=8,
                creationflags=creationflags,
            )
        except Exception:
            return []
        devices: list[dict[str, str]] = []
        for line in (proc.stdout or "").splitlines():
            m = _DEVICE_LINE_RE.match(line.strip())
            if m:
                devices.append({"id": m.group(1), "kind": m.group(2).lower(), "name": m.group(3).strip()})
        return devices

    def inspect_gguf_schema(self, model_path: Path) -> tuple[dict[str, Any], list[ParameterSpec]]:
        exe = self.binary()
        if exe is None or not model_path.is_file():
            return {}, default_parameter_schema_for_engine("speech-cpp-dialogue")
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        try:
            proc = subprocess.run(
                [str(exe), "info", str(model_path)],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=12,
                creationflags=creationflags,
            )
            if proc.returncode != 0:
                return {}, default_parameter_schema_for_engine("speech-cpp-dialogue")
            return parse_speech_info(proc.stdout or "")
        except Exception:
            return {}, default_parameter_schema_for_engine("speech-cpp-dialogue")

    def status(self) -> dict[str, Any]:
        with self._lock:
            alive = self._proc is not None and self._proc.poll() is None
            if not alive and self._proc is not None:
                self._clear_locked()
            meta = runtime_manager.metadata("speech.cpp")
            job = runtime_manager.active_job_for("speech.cpp")
            return {
                "family": "speech_cpp",
                "engine": "speech.cpp",
                "binary_ready": bool(meta["installed"]),
                "binary_source": meta["source"],
                "can_uninstall": runtime_manager.can_uninstall_speech_cpp(),
                "binary_tag": meta["tag"],
                "venv_ready": bool(meta["installed"]),
                "script_ready": True,
                "running": alive,
                "pid": self._proc.pid if alive and self._proc else None,
                "port": self._port if alive else None,
                "model_id": self._model_id if alive else None,
                "model_path": self._model_path if alive else None,
                "device": self._device if alive else None,
                "vram_est_mib": self._vram_est_mib if alive else 0,
                "started_at": self._started_at if alive else None,
                "ws_url": f"ws://127.0.0.1:{self._port}/v1/dialogue" if alive else None,
                "http_url": f"http://127.0.0.1:{self._port}" if alive else None,
                "active_params": dict(self._active_params) if alive else {},
                "install_job": job.model_dump() if job else None,
            }

    def _clear_locked(self) -> None:
        self._proc = None
        self._port = 0
        self._model_id = ""
        self._model_path = ""
        self._vram_est_mib = 0
        self._started_at = 0.0
        self._active_params = {}

    def start(
        self,
        *,
        model_id: str,
        model_path: Path,
        device: str = "gpu",
        vram_est_mib: int = 4600,
        params: Optional[dict[str, Any]] = None,
        voice_wav: Optional[Path] = None,
        settings: Optional[AppSettings] = None,
        timeout_s: float = 90.0,
    ) -> dict[str, Any]:
        exe = self.binary()
        if exe is None:
            raise FileNotFoundError(
                "speech.cpp runtime is not installed yet. Install it from Models > Live."
            )
        if not model_path.is_file():
            raise FileNotFoundError(f"Live model file not found: {model_path}")

        with self._op_lock:
            self._eject_unlocked()
            cfg = settings or load_settings()
            port = _find_free_port()
            device_flag = "cpu" if device == "cpu" else "gpu"
            clean_params = dict(params or {})

            cmd = [
                str(exe),
                "serve",
                str(model_path),
                "--host=127.0.0.1",
                f"--port={port}",
                "--cors-origin=tauri://localhost",
                f"--device={device_flag}",
            ]
            for key, flag in _FLAG_NAMES.items():
                val = clean_params.get(key)
                if val is None or val == "":
                    continue
                cmd.append(f"--{flag}={val}")
            if bool(clean_params.get("speak_first", False)):
                cmd.append("--speak-first")
            if voice_wav is not None and voice_wav.is_file():
                cmd.append(f"--add-voice=profile={voice_wav}")
                cmd.append("--voice=profile")

            DEFAULT_TMP_DIR.mkdir(parents=True, exist_ok=True)
            stderr_log = DEFAULT_TMP_DIR / "speech_cpp.stderr.log"
            models_dir = resolved_models_dir(cfg) / "live"
            models_dir.mkdir(parents=True, exist_ok=True)

            import os

            env = os.environ.copy()
            env["SPEECH_MODEL_DIR"] = str(models_dir)
            creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)

            with open(stderr_log, "w", encoding="utf-8") as err_fh:
                proc = subprocess.Popen(
                    cmd,
                    cwd=str(model_path.parent),
                    env=env,
                    stdout=subprocess.DEVNULL,
                    stderr=err_fh,
                    creationflags=creationflags,
                )

            deadline = time.time() + timeout_s
            ready = False
            while time.time() < deadline:
                if proc.poll() is not None:
                    err_txt = stderr_log.read_text(encoding="utf-8", errors="replace")[-1200:]
                    raise RuntimeError(f"speech.cpp exited early ({proc.returncode}): {err_txt}")
                try:
                    with httpx.Client(timeout=1.5, trust_env=False) as client:
                        resp = client.get(f"http://127.0.0.1:{port}/health")
                        if resp.status_code == 200:
                            ready = True
                            break
                except Exception:
                    pass
                time.sleep(0.35)

            if not ready:
                try:
                    proc.terminate()
                    proc.wait(timeout=4)
                except Exception:
                    proc.kill()
                    try:
                        proc.wait(timeout=3)
                    except Exception:
                        pass
                err_txt = stderr_log.read_text(encoding="utf-8", errors="replace")[-1200:]
                raise TimeoutError(f"Timed out waiting for speech.cpp server health check: {err_txt}")

            with self._lock:
                self._proc = proc
                self._port = port
                self._model_id = model_id
                self._model_path = str(model_path)
                self._device = device_flag
                self._vram_est_mib = vram_est_mib if device_flag == "gpu" else 0
                self._started_at = time.time()
                self._stderr_log = stderr_log
                self._active_params = clean_params

            return self.status()

    def _eject_unlocked(self) -> bool:
        with self._lock:
            proc = self._proc
            self._clear_locked()
        if proc is None:
            return False
        if proc.poll() is None:
            try:
                proc.terminate()
                proc.wait(timeout=4)
            except subprocess.TimeoutExpired:
                proc.kill()
                try:
                    proc.wait(timeout=4)
                except Exception:
                    pass
            except Exception:
                pass
        return True

    def eject(self) -> bool:
        with self._op_lock:
            return self._eject_unlocked()


speech_cpp_manager = SpeechCppServerManager()
