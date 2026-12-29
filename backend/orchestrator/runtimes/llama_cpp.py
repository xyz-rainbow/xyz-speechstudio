"""Self-contained llama.cpp server manager for built-in GGUF LLM inference.

Allows end users without Ollama or LM Studio to run any Hugging Face GGUF LLM
directly inside Speech Studio using an auto-installed, SHA-256-verified binary.
"""

from __future__ import annotations

import atexit
import socket
import subprocess
import threading
import time
from pathlib import Path
from typing import Any, Optional

import httpx

from ..config import DEFAULT_TMP_DIR
from .manager import runtime_manager


def _find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


class LlamaCppServerManager:
    """Lifecycle manager for a single managed `llama-server` process."""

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
        atexit.register(self.eject)

    def binary(self) -> Optional[Path]:
        return runtime_manager.resolve_binary("llama.cpp")

    def is_available(self) -> bool:
        return self.binary() is not None

    def _clear_locked(self) -> None:
        self._proc = None
        self._port = 0
        self._model_id = ""
        self._model_path = ""
        self._vram_est_mib = 0
        self._started_at = 0.0

    def status(self) -> dict[str, Any]:
        with self._lock:
            alive = self._proc is not None and self._proc.poll() is None
            if not alive and self._proc is not None:
                self._clear_locked()
            meta = runtime_manager.metadata("llama.cpp")
            job = runtime_manager.active_job_for("llama.cpp")
            return {
                "family": "llama_cpp",
                "engine": "llama.cpp",
                "binary_ready": bool(meta["installed"]),
                "binary_source": meta["source"],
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
                "base_url": f"http://127.0.0.1:{self._port}/v1" if alive else None,
                "install_job": job.model_dump() if job else None,
            }

    def start(
        self,
        *,
        model_id: str,
        model_path: Path,
        device: str = "gpu",
        ctx_size: int = 4096,
        vram_est_mib: int = 2800,
        timeout_s: float = 90.0,
    ) -> dict[str, Any]:
        exe = self.binary()
        if exe is None:
            raise FileNotFoundError(
                "llama.cpp runtime is not installed yet. Install it from Models > LLM."
            )
        if not model_path.is_file():
            raise FileNotFoundError(f"LLM GGUF file not found: {model_path}")

        with self._op_lock:
            self._eject_unlocked()
            port = _find_free_port()
            device_flag = "cpu" if device == "cpu" else "gpu"
            ngl = "99" if device_flag == "gpu" else "0"

            cmd = [
                str(exe),
                "-m",
                str(model_path),
                "--host",
                "127.0.0.1",
                "--port",
                str(port),
                "-c",
                str(max(512, min(32768, ctx_size))),
                "-ngl",
                ngl,
            ]

            DEFAULT_TMP_DIR.mkdir(parents=True, exist_ok=True)
            stderr_log = DEFAULT_TMP_DIR / "llama_cpp.stderr.log"
            creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)

            with open(stderr_log, "w", encoding="utf-8") as err_fh:
                proc = subprocess.Popen(
                    cmd,
                    cwd=str(model_path.parent),
                    stdout=subprocess.DEVNULL,
                    stderr=err_fh,
                    creationflags=creationflags,
                )

            deadline = time.time() + timeout_s
            ready = False
            while time.time() < deadline:
                if proc.poll() is not None:
                    err_txt = stderr_log.read_text(encoding="utf-8", errors="replace")[-1200:]
                    raise RuntimeError(f"llama-server exited early ({proc.returncode}): {err_txt}")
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
                raise TimeoutError(f"Timed out waiting for llama-server health check: {err_txt}")

            with self._lock:
                self._proc = proc
                self._port = port
                self._model_id = model_id
                self._model_path = str(model_path)
                self._device = device_flag
                self._vram_est_mib = vram_est_mib if device_flag == "gpu" else 0
                self._started_at = time.time()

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


llama_cpp_manager = LlamaCppServerManager()
