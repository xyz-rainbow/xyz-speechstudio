from __future__ import annotations

import hashlib
import io
import json
import sys
import wave
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scripts import persona_catalog


def _wav_bytes(sr: int = 24000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(b"\x01\x00" * (sr // 4))
    return buf.getvalue()


def _write_persona(folder: Path, *, pid: str, consent: bool = True, audio: bytes | None = None, ext: str = "wav") -> None:
    folder.mkdir(parents=True, exist_ok=True)
    meta = {
        "id": pid,
        "name": f"Voice {pid}",
        "language": "Spanish",
        "locale": "es-ES",
        "origin": "shared",
        "description": "Test voice for static catalog generation.",
        "ref_text": "Hola mundo de prueba.",
        "tags": ["test"],
        "consent": {
            "speaker_consent_confirmed": consent,
            "provenance_type": "self_recorded",
            "license": "cc-by-4.0",
        },
    }
    (folder / "persona.json").write_text(json.dumps(meta), encoding="utf-8")
    (folder / f"audio.{ext}").write_bytes(audio if audio is not None else _wav_bytes())


def test_persona_catalog_build_and_stale_cleanup(tmp_path: Path) -> None:
    src = tmp_path / "src"
    out = tmp_path / "out"
    wav = _wav_bytes()
    _write_persona(src / "es-clara", pid="es-clara", audio=wav)

    catalog = persona_catalog.build(src, out)
    assert catalog["api_version"] == "v1"
    assert catalog["total"] == 1
    item = catalog["items"][0]
    assert item["id"] == "es-clara"
    assert item["audio"]["download_url"] == "audio/es-clara.wav"
    assert item["audio"]["sha256"] == hashlib.sha256(wav).hexdigest()
    assert (out / "audio" / "es-clara.wav").read_bytes() == wav

    # Rebuild preserves timestamps and deletes stale audio files.
    stale = out / "audio" / "old-removed.wav"
    stale.write_bytes(b"stale")
    rebuilt = persona_catalog.build(src, out)
    assert rebuilt["items"][0]["created_at"] == item["created_at"]
    assert rebuilt["items"][0]["updated_at"] == item["updated_at"]
    assert not stale.exists()


def test_persona_catalog_rejects_missing_consent_bad_magic_and_duplicates(tmp_path: Path) -> None:
    no_consent = tmp_path / "no_consent"
    _write_persona(no_consent / "p1", pid="p1", consent=False)
    with pytest.raises(persona_catalog.CatalogError, match="consent"):
        persona_catalog.collect(no_consent)

    bad_magic = tmp_path / "bad_magic"
    _write_persona(bad_magic / "p1", pid="p1", audio=b"not-audio", ext="wav")
    with pytest.raises(persona_catalog.CatalogError, match="signature"):
        persona_catalog.collect(bad_magic)

    dups = tmp_path / "dups"
    _write_persona(dups / "a", pid="same-id")
    _write_persona(dups / "b", pid="same-id")
    with pytest.raises(persona_catalog.CatalogError, match="duplicate"):
        persona_catalog.collect(dups)
