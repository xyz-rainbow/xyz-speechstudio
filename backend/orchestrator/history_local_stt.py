"""Opt-in call-history STT. Never routes to providers or the model downloader."""
import math
from pathlib import Path

_REQUIRED = ("model.bin", "config.json", "tokenizer.json", "preprocessor_config.json")


def transcribe_local(model_dir, audio_path, *, language=None):
    """Transcribe one already captured local lane; times are relative seconds."""
    if str(model_dir).startswith(("\\\\", "//")) or str(audio_path).startswith(("\\\\", "//")):
        raise ValueError("Network paths are not supported for call history.")
    model_dir = Path(model_dir).resolve(strict=True)
    audio_path = Path(audio_path).resolve(strict=True)
    if str(model_dir).startswith(("\\\\", "//")) or str(audio_path).startswith(("\\\\", "//")):
        raise ValueError("Network paths are not supported for call history.")
    if not model_dir.is_dir() or not audio_path.is_file():
        raise ValueError("Expected an installed model directory and a local audio file.")
    for name in _REQUIRED:
        file = model_dir / name
        if not file.is_file() or file.resolve().parent != model_dir or file.stat().st_size == 0:
            raise ValueError(f"Offline model is incomplete: {name}")

    from faster_whisper import WhisperModel

    model = WhisperModel(str(model_dir), device="cpu", compute_type="int8", local_files_only=True)
    lang = (language or "").strip()
    result, info = model.transcribe(str(audio_path), language=None if lang.lower() in ("", "auto") else lang, vad_filter=True)
    segments = []
    for segment in result:
        start, end = float(segment.start), float(segment.end)
        text = segment.text.strip()
        if text and math.isfinite(start) and math.isfinite(end) and 0 <= start <= end:
            segments.append({"start": round(start, 3), "end": round(end, 3), "text": text})
    return {"text": " ".join(s["text"] for s in segments), "language": info.language,
            "duration_s": float(info.duration), "segments": segments, "source": "local"}
