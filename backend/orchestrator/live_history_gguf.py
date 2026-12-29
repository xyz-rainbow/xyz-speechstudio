"""Dedicated offline GGUF adapter for finished History tracks; not an API route."""
from pathlib import Path

from . import crispasr
from .live_history_transcription import transcribe_live_tracks


def transcribe_history_offline(user_wav: bytes, assistant_wav: bytes, workdir: Path, *,
                               model_file: Path, model_id: str, language: str | None = None):
    """Only an explicit, locally installed, supported GGUF; no generic STT or network path."""
    def local_file(path: Path) -> Path:
        if not path.is_absolute() or str(path).startswith(("//", "\\\\")):
            raise ValueError("History requires absolute local paths.")
        resolved = path.resolve(strict=True)
        if str(resolved).startswith(("//", "\\\\")):
            raise ValueError("History requires local paths.")
        return resolved

    model_file, workdir = local_file(model_file), local_file(workdir)
    if model_file.suffix.lower() != ".gguf" or not model_file.is_file() or not workdir.is_dir():
        raise ValueError("History requires an explicit installed GGUF and a local workspace.")
    with model_file.open("rb") as model:
        if model.read(4) != b"GGUF":
            raise ValueError("Invalid installed GGUF.")
    if not crispasr.stt_backend_for_model(model_id) or not crispasr.is_available(device="cpu"):
        raise ValueError("Installed local CrispASR CPU runtime unavailable.")

    def offline(clip: Path) -> str:
        result = crispasr.transcribe_stt(
            model_id=model_id, audio_path=clip, language=language, model_dir=model_file.parent,
            device="cpu", model_file=model_file, auto_download=False, timeout_s=12,
        )
        return str(result.get("text") or "")

    return transcribe_live_tracks(user_wav, assistant_wav, workdir, offline)
