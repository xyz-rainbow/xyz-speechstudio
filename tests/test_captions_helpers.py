"""Pure helpers for live-captions endpoint windowing (no network)."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.orchestrator.captions import (  # noqa: E402
    MIN_SPEECH_SECONDS,
    PARTIAL_SECONDS,
    PAUSE_SECONDS,
    SAMPLE_RATE,
    _language,
    _resolve_stt_entry,
    _rms,
    _selected_local_is_runnable,
    _wav_bytes,
)
from backend.orchestrator.config import AppSettings  # noqa: E402
from backend.orchestrator import crispasr, downloader  # noqa: E402


def test_language_auto_is_none():
    assert _language("auto") is None
    assert _language("") is None
    assert _language("es") == "es"


def test_rms_silence_near_zero():
    silence = b"\x00\x00" * 800
    assert _rms(silence) < 0.001


def test_rms_loud_pcm_above_voice_threshold():
    # ~0.5 amplitude 16-bit mono (above soft loopback gate 0.008)
    sample = int(0.5 * 32767).to_bytes(2, "little", signed=True)
    pcm = sample * 400
    assert _rms(pcm) >= 0.008


def test_wav_header_and_duration():
    frames = SAMPLE_RATE  # 1 second
    pcm = b"\x00\x00" * frames
    wav = _wav_bytes(pcm)
    assert wav[:4] == b"RIFF"
    assert wav[8:12] == b"WAVE"
    assert len(wav) > 44
    # PCM payload size
    assert len(wav) - 44 == frames * 2


def test_timing_constants_sane_for_ui():
    assert PARTIAL_SECONDS >= 0.5
    assert PAUSE_SECONDS < PARTIAL_SECONDS
    assert MIN_SPEECH_SECONDS > 0
    assert SAMPLE_RATE == 16000


def test_resolve_stt_entry_accepts_compute_suffix(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    models_dir = tmp_path / "models"
    fw = models_dir / "stt" / "faster-whisper-base"
    fw.mkdir(parents=True)
    (fw / "model.bin").write_bytes(b"ct2")
    settings = AppSettings(models_dir=str(models_dir), active_stt_model="faster-whisper-base-int8")
    entry = _resolve_stt_entry(settings, "faster-whisper-base-int8_float16")
    assert entry is not None
    assert entry.id == "faster-whisper-base"


def test_selected_local_runnable_honors_query_model_id(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    models_dir = tmp_path / "models"
    fw = models_dir / "stt" / "faster-whisper-base"
    fw.mkdir(parents=True)
    (fw / "model.bin").write_bytes(b"ct2")
    monkeypatch.setattr(crispasr, "is_available", lambda *a, **kw: False)
    settings = AppSettings(
        models_dir=str(models_dir),
        stt_source="local",
        active_stt_model="parakeet-tdt-0.6b-v3",
    )
    monkeypatch.setattr("backend.orchestrator.captions.load_settings", lambda: settings)
    # Active Parakeet is not runnable without CrispASR, but the query model is.
    assert _selected_local_is_runnable("faster-whisper-base") is None
    blocked = _selected_local_is_runnable("parakeet-tdt-0.6b-v3")
    assert blocked is not None
    assert "cannot run" in blocked.lower() or "catalog" in blocked.lower()

