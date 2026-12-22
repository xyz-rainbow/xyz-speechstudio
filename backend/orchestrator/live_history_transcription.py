"""Private Live History: two synchronized PCM16 tracks, no network or engine fallback."""
from pathlib import Path
import io
import tempfile
import wave

MAX_SECONDS = 300
WINDOW_SECONDS = 15


def transcribe_live_tracks(user_wav: bytes, assistant_wav: bytes, workdir: Path, local_stt):
    """Caller must supply an installed, offline-only recognizer, not the general STT route."""
    with wave.open(io.BytesIO(user_wav), "rb") as user, wave.open(io.BytesIO(assistant_wav), "rb") as assistant:
        rate, frames = user.getframerate(), user.getnframes()
        for audio in (user, assistant):
            if (audio.getnchannels(), audio.getsampwidth(), audio.getframerate(), audio.getnframes()) != (1, 2, rate, frames):
                raise ValueError("Live History expects synchronized mono PCM16 tracks")
        if not 8000 <= rate <= 96000 or not 0 < frames <= rate * MAX_SECONDS:
            raise ValueError("Invalid recording size or sample rate")
        rows = []
        with tempfile.TemporaryDirectory(dir=workdir, prefix="live-history-stt-") as temp:
            for start in range(0, frames, rate * WINDOW_SECONDS):
                count = min(frames - start, rate * WINDOW_SECONDS)
                for speaker, source in (("user", user), ("assistant", assistant)):
                    raw = source.readframes(count)
                    if len(raw) != count * 2:
                        raise ValueError("Truncated recording")
                    if not any(raw):
                        continue
                    clip = Path(temp) / "segment.wav"
                    with wave.open(str(clip), "wb") as writer:
                        writer.setparams((1, 2, rate, 0, "NONE", ""))
                        writer.writeframes(raw)
                    text = local_stt(clip).strip()
                    if text:
                        rows.append({"speaker": speaker, "startSeconds": start / rate,
                                     "endSeconds": (start + count) / rate, "text": text})
        return {"timing": "window", "durationSeconds": frames / rate, "segments": rows}
