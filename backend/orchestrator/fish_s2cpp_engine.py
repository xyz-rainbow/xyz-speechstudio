"""Local Fish Audio S2 Pro GGUF runtime adapter wrapping the `s2.cpp` binary."""

from __future__ import annotations

import os
import shutil
import sys
import time
import wave
from pathlib import Path
from typing import Optional

from . import fish_s2cpp_prototype
from .config import APP_ROOT, DATA_DIR


def _exe_name() -> str:
    return "s2.exe" if sys.platform == "win32" else "s2"


def _search_exe_in_dir(base_dir: Path, exe_name: str) -> Optional[Path]:
    if not base_dir.is_dir():
        return None
    direct = base_dir / exe_name
    if direct.is_file():
        return direct
    for child in sorted(base_dir.iterdir()):
        if child.is_dir():
            nested = child / exe_name
            if nested.is_file():
                return nested
    return None


def resolve_s2cpp_bin(app_root: Optional[Path] = None) -> Optional[Path]:
    """Locate `s2(.exe)` via S2CPP_BIN, managed runtime dirs, bundled bin, or PATH."""
    raw = os.environ.get("S2CPP_BIN", "").strip()
    if raw:
        cand = Path(raw)
        if cand.is_file():
            return cand

    exe_name = _exe_name()
    root = app_root or APP_ROOT
    candidates = [
        DATA_DIR / "runtimes" / "s2.cpp",
        root / "runtime" / "bin" / "s2.cpp",
    ]
    for base in candidates:
        found = _search_exe_in_dir(base, exe_name)
        if found is not None:
            return found

    which = shutil.which(exe_name)
    if which:
        return Path(which)
    if sys.platform == "win32":
        which = shutil.which("s2")
        if which:
            return Path(which)
    return None


def is_available(app_root: Optional[Path] = None) -> bool:
    return resolve_s2cpp_bin(app_root) is not None


def synthesize_tts(
    *,
    text: str,
    out_path: Path,
    model_dir: Path,
    device: str = "gpu",
    timeout_s: float = 180.0,
    app_root: Optional[Path] = None,
) -> dict:
    """Run local Fish S2 Pro Q4_K_M synthesis via `s2.cpp` and write validated PCM WAV."""
    exe = resolve_s2cpp_bin(app_root)
    if exe is None:
        raise FileNotFoundError(
            "s2.cpp runtime (s2) is not installed. Build s2(.exe) from rodrigomatta/s2.cpp "
            "and place it in runtime/bin/s2.cpp/."
        )
    weights = model_dir / "s2-pro-q4_k_m.gguf"
    tokens = model_dir / "tokenizer.json"
    if not weights.is_file() or not tokens.is_file():
        raise FileNotFoundError(
            f"Missing s2-pro-q4_k_m.gguf or tokenizer.json in {model_dir}. Re-download Fish S2 Pro GGUF from Models."
        )

    dev = "gpu" if device == "gpu" else "cpu"
    cuda_layers = 10 if dev == "gpu" else 0
    out_path = Path(out_path).absolute()
    out_path.parent.mkdir(parents=True, exist_ok=True)

    t0 = time.perf_counter()
    wav_bytes = fish_s2cpp_prototype.synthesize(
        exe,
        weights,
        tokens,
        text,
        timeout=timeout_s,
        cuda_layers=cuda_layers,
    )
    elapsed = time.perf_counter() - t0
    out_path.write_bytes(wav_bytes)
    with wave.open(str(out_path), "rb") as wf:
        sr = wf.getframerate()
        dur = wf.getnframes() / float(sr) if sr else 0.0
    return {
        "engine": "fish-s2-pro-gguf",
        "device": dev,
        "binary": str(exe),
        "out_path": str(out_path),
        "duration_s": round(dur, 3),
        "sr": sr,
        "elapsed_s": round(elapsed, 3),
        "rtf": round((elapsed / dur) if dur > 0 else 0.0, 3),
    }
