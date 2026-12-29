"""Phase 5b: reference slice and profile fragment keep the original audio and text."""

from __future__ import annotations

import hashlib
import math
import struct
import sys
import wave
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.orchestrator import audio_prep, main, profiles  # noqa: E402


def _write_mono_wav(path: Path, *, sr: int = 24000, seconds: float = 8.0) -> None:
    frames = int(sr * seconds)
    buf = bytearray()
    for i in range(frames):
        sample = int(4000 * math.sin(2.0 * math.pi * 220.0 * i / sr))
        buf.extend(struct.pack("<h", sample))
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(bytes(buf))


def _isolate_profiles(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    prof_dir = tmp_path / "profiles"
    monkeypatch.setattr(profiles, "DEFAULT_PROFILES_DIR", prof_dir)
    monkeypatch.setattr(profiles, "PROFILES_JSON", prof_dir / "profiles.json")
    monkeypatch.setattr(profiles, "ensure_data_dirs", lambda: prof_dir.mkdir(parents=True, exist_ok=True))
    return prof_dir


def test_slice_ref_audio_duration_matches_range_and_keeps_source(tmp_path: Path) -> None:
    src = tmp_path / "source.wav"
    _write_mono_wav(src, seconds=8.0)
    before = hashlib.sha256(src.read_bytes()).digest()
    dst = tmp_path / "nested" / "slice.wav"

    out, info = audio_prep.slice_ref_audio(src, dst, 1.5, 4.0)

    assert out == dst
    assert dst.is_file()
    assert info["sample_rate"] == 24000
    assert info["channels"] == 1
    assert info["duration_s"] == pytest.approx(2.5, abs=0.05)
    assert hashlib.sha256(src.read_bytes()).digest() == before
    probed = audio_prep.probe_audio_info(src)
    assert probed["duration_s"] == pytest.approx(8.0, abs=0.05)


def test_apply_profile_fragment_keeps_original_path_and_text(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _isolate_profiles(tmp_path, monkeypatch)
    src = tmp_path / "long.wav"
    _write_mono_wav(src, seconds=20.0)
    words = [f"w{i:02d}" for i in range(20)]
    original_text = " ".join(words)
    created = profiles.create_profile(
        name="Fragment Keep",
        language="Spanish",
        engine="qwen",
        ref_audio_path=str(src),
        ref_text=original_text,
    )
    orig_path = Path(created.ref_original_path)
    orig_hash = hashlib.sha256(orig_path.read_bytes()).digest()

    updated = profiles.apply_profile_fragment(created.id, 4.0, 10.0)
    assert updated is not None
    assert Path(updated.ref_original_path) == orig_path
    assert updated.ref_original_text == original_text
    assert updated.ref_trimmed is True
    assert updated.ref_duration_s == pytest.approx(6.0, abs=0.05)
    assert Path(updated.ref_audio_path).name == "ref_fragment_24k.wav"
    assert updated.ref_text == " ".join(words[4:10])
    assert hashlib.sha256(orig_path.read_bytes()).digest() == orig_hash

    manual = profiles.apply_profile_fragment(created.id, 4.0, 10.0, ref_text="solo este trozo")
    assert manual is not None
    assert manual.ref_text == "solo este trozo"
    assert manual.ref_original_text == original_text
    assert Path(manual.ref_original_path) == orig_path


def test_restore_original_after_fragment(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _isolate_profiles(tmp_path, monkeypatch)
    src = tmp_path / "restore.wav"
    _write_mono_wav(src, seconds=16.0)
    original_text = "uno dos tres cuatro cinco seis siete ocho"
    created = profiles.create_profile(
        name="Fragment Restore",
        language="Spanish",
        engine="qwen",
        ref_audio_path=str(src),
        ref_text=original_text,
    )
    orig_path = Path(created.ref_original_path)
    sliced = profiles.apply_profile_fragment(created.id, 2.0, 8.0)
    assert sliced is not None
    assert sliced.ref_trimmed is True
    assert sliced.ref_duration_s == pytest.approx(6.0, abs=0.05)

    restored = profiles.restore_original_audio(created.id)
    assert restored is not None
    assert restored.ref_trimmed is False
    assert Path(restored.ref_audio_path) == orig_path
    assert restored.ref_text == original_text
    assert restored.ref_original_text == original_text
    assert restored.ref_duration_s == pytest.approx(16.0, abs=0.1)


def test_fragment_api_returns_profile(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _isolate_profiles(tmp_path, monkeypatch)
    src = tmp_path / "api.wav"
    _write_mono_wav(src, seconds=8.0)
    created = profiles.create_profile(
        name="Fragment API",
        language="Spanish",
        engine="qwen",
        ref_audio_path=str(src),
        ref_text="texto original completo",
    )

    client = TestClient(main.app, client=("127.0.0.1", 50000))
    missing = client.post(
        "/api/profiles/missing-profile/fragment",
        json={"start_s": 0.0, "end_s": 1.0},
    )
    assert missing.status_code == 404

    resp = client.post(
        f"/api/profiles/{created.id}/fragment",
        json={"start_s": 1.0, "end_s": 4.0},
    )
    assert resp.status_code == 200
    body = resp.json()["profile"]
    assert body["ref_trimmed"] is True
    assert body["ref_original_path"] == created.ref_original_path
    assert body["ref_original_text"] == "texto original completo"
    assert body["ref_duration_s"] == pytest.approx(3.0, abs=0.05)
    assert Path(body["ref_original_path"]).is_file()


def test_audio_slice_api_writes_temp_and_keeps_source(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    src = tmp_path / "clip.wav"
    _write_mono_wav(src, seconds=6.0)
    before = hashlib.sha256(src.read_bytes()).digest()
    slice_root = tmp_path / "ss_slices"
    monkeypatch.setattr(audio_prep, "ss_slices_dir", lambda: slice_root)

    client = TestClient(main.app, client=("127.0.0.1", 50000))
    resp = client.post(
        "/api/audio/slice",
        json={"audio_path": str(src), "start_s": 1.0, "end_s": 3.5},
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    out = Path(body["path"])
    assert out.is_file()
    assert out.parent == slice_root
    assert body["duration_s"] == pytest.approx(2.5, abs=0.05)
    assert hashlib.sha256(src.read_bytes()).digest() == before


def test_cleanup_ss_slices_removes_stale_keeps_fresh(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    slice_root = tmp_path / "ss_slices"
    slice_root.mkdir(parents=True)
    monkeypatch.setattr(audio_prep, "ss_slices_dir", lambda: slice_root)

    stale = slice_root / "slice_stale0001.wav"
    fresh = slice_root / "slice_fresh0002.wav"
    _write_mono_wav(stale, seconds=0.5)
    _write_mono_wav(fresh, seconds=0.5)
    import os
    import time as time_mod

    old = time_mod.time() - 7200
    os.utime(stale, (old, old))

    removed = audio_prep.cleanup_ss_slices(max_age_s=3600.0, keep=fresh)
    assert removed == 1
    assert not stale.exists()
    assert fresh.exists()

    removed_all = audio_prep.cleanup_ss_slices(max_age_s=0.0)
    assert removed_all == 1
    assert not fresh.exists()
