"""Local Phonon 40M ES runtime adapter wrapping the bundled/user-installed `ptts` binary."""

from __future__ import annotations

import shutil
import sys
import time
import wave
from pathlib import Path
from typing import Optional

from .config import APP_ROOT, DATA_DIR, DEFAULT_TMP_DIR
from .runtimes.phonon_prototype import synthesize_local_phonon


def _exe_name() -> str:
    return "ptts.exe" if sys.platform == "win32" else "ptts"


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


def resolve_phonon_bin(app_root: Optional[Path] = None) -> Optional[Path]:
    """Locate `ptts(.exe)` via env vars, managed runtime dirs, bundled bin, or PATH."""
    import os

    for env_key in ("PHONON_BIN", "PTTS_BIN"):
        raw = os.environ.get(env_key, "").strip()
        if raw:
            cand = Path(raw)
            if cand.is_file():
                return cand

    exe_name = _exe_name()
    if app_root is None:
        from .runtimes import runtime_manager

        managed = runtime_manager.resolve_binary("ptts")
        if managed is not None:
            return managed
    root = app_root or APP_ROOT
    candidates = [
        DATA_DIR / "runtimes" / "ptts",
        root / "runtime" / "bin" / "ptts",
    ]
    for base in candidates:
        found = _search_exe_in_dir(base, exe_name)
        if found is not None:
            return found

    which = shutil.which(exe_name)
    if which:
        return Path(which)
    if sys.platform == "win32":
        which = shutil.which("ptts")
        if which:
            return Path(which)
    return None


def is_available(app_root: Optional[Path] = None) -> bool:
    return resolve_phonon_bin(app_root) is not None


def resolve_voice_embedding(model_dir: Path, voice: Optional[str] = None) -> Path:
    """Resolve a safe local `.safetensors` voice embedding inside `model_dir`."""
    base = model_dir.resolve(strict=True)
    if voice and voice.strip():
        raw = voice.strip()
        if "/" in raw or "\\" in raw or ".." in raw:
            raise ValueError("Invalid Phonon voice name.")
        fname = raw if raw.lower().endswith(".safetensors") else f"{raw}.safetensors"
        cand = (base / fname).resolve()
        if cand.parent == base and cand.is_file():
            return cand

    default_voice = base / "default-voice.safetensors"
    if default_voice.is_file():
        return default_voice

    matches = sorted(p for p in base.glob("*.safetensors") if p.is_file())
    if matches:
        return matches[0]
    raise FileNotFoundError(
        f"No Phonon voice embedding (.safetensors) found in {base}. Re-download Phonon 40M ES from Models."
    )


def list_voices(model_dir: Optional[Path]) -> list[dict[str, str]]:
    """List available local `.safetensors` voice embeddings inside `model_dir`."""
    if model_dir is None:
        return []
    try:
        base = model_dir.resolve(strict=True)
    except OSError:
        return []
    if not base.is_dir():
        return []
    files = [
        p
        for p in base.iterdir()
        if p.suffix.lower() == ".safetensors" and not p.is_symlink() and p.is_file()
    ]
    files.sort(key=lambda p: (0 if p.stem == "default-voice" else 1, p.stem.lower()))
    return [
        {
            "id": p.stem,
            "label": (
                "Default (es)"
                if p.stem == "default-voice"
                else p.stem.replace("-", " ").replace("_", " ").title()
            ),
        }
        for p in files
    ]


def synthesize_tts(
    *,
    text: str,
    out_path: Path,
    model_dir: Path,
    voice: Optional[str] = None,
    timeout_s: float = 90.0,
    app_root: Optional[Path] = None,
) -> dict:
    """Run local Phonon synthesis via `ptts` and write validated 24 kHz mono PCM WAV."""
    exe = resolve_phonon_bin(app_root)
    if exe is None:
        raise FileNotFoundError(
            "Phonon runtime (ptts) is not installed. Install ptts from the Models view "
            "or place ptts(.exe) in runtime/bin/ptts/."
        )
    embedding = resolve_voice_embedding(model_dir, voice)
    DEFAULT_TMP_DIR.mkdir(parents=True, exist_ok=True)
    out_path = Path(out_path).absolute()
    out_path.parent.mkdir(parents=True, exist_ok=True)

    t0 = time.perf_counter()
    wav_bytes = synthesize_local_phonon(
        exe,
        model_dir,
        embedding,
        DEFAULT_TMP_DIR,
        text,
        timeout=min(max(float(timeout_s), 1.0), 90.0),
    )
    elapsed = time.perf_counter() - t0
    out_path.write_bytes(wav_bytes)
    with wave.open(str(out_path), "rb") as wf:
        sr = wf.getframerate()
        dur = wf.getnframes() / float(sr) if sr else 0.0
    return {
        "engine": "phonon-40m-es",
        "device": "cpu",
        "binary": str(exe),
        "out_path": str(out_path),
        "duration_s": round(dur, 3),
        "sr": sr,
        "elapsed_s": round(elapsed, 3),
        "rtf": round((elapsed / dur) if dur > 0 else 0.0, 3),
    }
