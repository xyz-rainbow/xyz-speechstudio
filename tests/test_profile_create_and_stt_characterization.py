"""Phase 0b characterization: profile create happy path and STT language/error surfacing.

Collection note (``import main``): on system Python 3.14, pytest collection can fail with
``AssertionError: Param: payload can only be a request body, using Body()`` from
``voice_pack_routes.voice_pack_install`` (``Annotated[..., Body()] = None``). Use
``.venvs/core/Scripts/python.exe`` (Python 3.12) like other orchestrator API tests.
"""

from __future__ import annotations

import math
import struct
import sys
import wave
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.orchestrator import crispasr, main, profiles  # noqa: E402
from backend.orchestrator.config import AppSettings  # noqa: E402


def _write_mono_wav(path: Path, *, sr: int = 16000, seconds: float = 0.5) -> None:
    frames = int(sr * seconds)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(b"\x00\x00" * frames)


def _write_short_tone_wav(path: Path, *, sr: int = 24000, seconds: float = 2.0) -> None:
    frames = int(sr * seconds)
    buf = bytearray()
    for i in range(frames):
        s = int(4000 * math.sin(2.0 * math.pi * 220.0 * i / sr))
        buf.extend(struct.pack("<h", s))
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
    monkeypatch.setattr(main, "DEFAULT_PROFILES_DIR", prof_dir)
    return prof_dir


def _stub_fw_catalog(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    models_dir = tmp_path / "models"
    fw_dir = models_dir / "stt" / "faster-whisper-base"
    fw_dir.mkdir(parents=True)
    (fw_dir / "model.bin").write_bytes(b"ct2")
    settings = AppSettings(
        models_dir=str(models_dir),
        active_stt_model="faster-whisper-base-int8",
        stt_device="cpu",
        stt_source="local",
    )
    monkeypatch.setattr(main, "load_settings", lambda: settings)
    monkeypatch.setattr(crispasr, "is_available", lambda *a, **kw: False)
    monkeypatch.setattr(crispasr, "stt_backend_for_model", lambda *_a, **_kw: None)
    return models_dir


def test_normalize_stt_language_maps_labels_and_iso() -> None:
    assert main.normalize_stt_language("Spanish") == "es"
    assert main.normalize_stt_language("es") == "es"
    assert main.normalize_stt_language("auto") is None
    assert main.normalize_stt_language(None) is None


def test_create_profile_short_wav_stores_ref_original_fields(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _isolate_profiles(tmp_path, monkeypatch)
    src = tmp_path / "short_ref.wav"
    _write_short_tone_wav(src, seconds=1.5)
    ref_text = "Hola, esta es la referencia original."

    created = profiles.create_profile(
        name="Char Short",
        language="Spanish",
        engine="qwen",
        ref_audio_path=str(src),
        ref_text=ref_text,
    )

    assert created.ref_original_text == ref_text
    assert created.ref_text == ref_text
    orig = Path(created.ref_original_path)
    assert orig.is_file()
    assert orig.stat().st_size > 44
    assert Path(created.ref_audio_path) == orig


def test_create_profile_accepts_sixty_second_wav(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _isolate_profiles(tmp_path, monkeypatch)
    src = tmp_path / "long_60s.wav"
    _write_mono_wav(src, sr=16000, seconds=60.0)
    size_mb = src.stat().st_size / (1024 * 1024)
    assert size_mb >= 1.5
    assert size_mb <= 2.6

    created = profiles.create_profile(
        name="Long Clip",
        language="Spanish",
        engine="qwen",
        ref_audio_path=str(src),
        ref_text="Texto largo de prueba.",
    )

    assert created.ref_duration_s == pytest.approx(60.0, abs=0.15)
    assert Path(created.ref_original_path).is_file()
    assert created.ref_original_text == "Texto largo de prueba."


def test_create_profile_api_happy_path(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _isolate_profiles(tmp_path, monkeypatch)
    src = tmp_path / "api_ref.wav"
    _write_short_tone_wav(src)

    monkeypatch.setattr(main, "load_settings", lambda: AppSettings(tts_device="cpu"))
    monkeypatch.setattr(main, "_qwen_uses_crispasr", lambda _s: True)
    monkeypatch.setattr(main, "resolve_qwen_gguf", lambda *_a, **_kw: Path("unused"))
    monkeypatch.setattr(
        main,
        "_active_tts_catalog_entry",
        lambda _s: SimpleNamespace(engine="qwen", active_runtime="crispasr", install_dir=None),
    )
    monkeypatch.setattr(crispasr, "supports_engine", lambda engine, **_kw: engine == "qwen")

    client = TestClient(main.app, client=("127.0.0.1", 50000))
    resp = client.post(
        "/api/profiles",
        json={
            "name": "API Happy",
            "language": "Spanish",
            "engine": "qwen",
            "ref_audio_path": str(src),
            "ref_text": "API reference text",
            "build_voice": False,
        },
    )
    assert resp.status_code == 200
    prof = resp.json()["profile"]
    assert prof["ref_original_text"] == "API reference text"
    assert prof["ref_original_path"]
    assert Path(prof["ref_original_path"]).is_file()


def test_stt_transcribe_passes_iso_language_to_worker(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _stub_fw_catalog(tmp_path, monkeypatch)
    wav = tmp_path / "stt_clip.wav"
    _write_mono_wav(wav)
    posted: list[dict] = []

    class FakeHandle:
        port = 9911
        model_id = "faster-whisper-base-int8"

    class FakeResp:
        status_code = 200
        text = "{}"

        @staticmethod
        def json():
            return {"text": "hola", "language": "es", "segments": []}

    class FakeClient:
        def __init__(self, **_kw):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        @staticmethod
        def post(_url, json=None):
            posted.append(json or {})
            return FakeResp()

    monkeypatch.setattr(main, "ensure_stt_loaded", lambda **_kw: FakeHandle())
    monkeypatch.setattr(main.httpx, "Client", FakeClient)

    res = main._run_stt(wav, language="es", model_id="faster-whisper-base-int8")
    assert res["text"] == "hola"
    assert posted == [{"audio_path": str(wav), "language": "es", "vad_filter": True}]


def test_stt_transcribe_normalizes_spanish_label_via_api(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _stub_fw_catalog(tmp_path, monkeypatch)
    wav = tmp_path / "spanish_clip.wav"
    _write_mono_wav(wav)
    posted: list[dict] = []

    class FakeHandle:
        port = 9912
        model_id = "faster-whisper-base-int8"

    class FakeResp:
        status_code = 200
        text = "{}"

        @staticmethod
        def json():
            return {"text": "buenos dias", "language": "es", "segments": []}

    class FakeClient:
        def __init__(self, **_kw):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        @staticmethod
        def post(_url, json=None):
            posted.append(json or {})
            return FakeResp()

    monkeypatch.setattr(main, "ensure_stt_loaded", lambda **_kw: FakeHandle())
    monkeypatch.setattr(main.httpx, "Client", FakeClient)

    client = TestClient(main.app, client=("127.0.0.1", 50000))
    resp = client.post(
        "/api/stt/transcribe",
        json={"audio_path": str(wav), "language": "Spanish", "model_id": "faster-whisper-base-int8"},
    )
    assert resp.status_code == 200
    assert resp.json()["text"] == "buenos dias"
    assert posted[0]["language"] == "es"


def test_stt_worker_http_500_surfaces_response_body(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _stub_fw_catalog(tmp_path, monkeypatch)
    wav = tmp_path / "fail_clip.wav"
    _write_mono_wav(wav)

    class FakeHandle:
        port = 9913
        model_id = "faster-whisper-base-int8"

    class FakeResp:
        status_code = 500
        text = '{"error":"cuda OOM","detail":"worker exploded"}'

    class FakeClient:
        def __init__(self, **_kw):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        @staticmethod
        def post(_url, json=None):
            return FakeResp()

    monkeypatch.setattr(main, "ensure_stt_loaded", lambda **_kw: FakeHandle())
    monkeypatch.setattr(main.httpx, "Client", FakeClient)

    client = TestClient(main.app, client=("127.0.0.1", 50000))
    resp = client.post(
        "/api/stt/transcribe",
        json={"audio_path": str(wav), "language": "es", "model_id": "faster-whisper-base-int8"},
    )
    assert resp.status_code == 500
    detail = resp.json()["detail"]
    assert detail.startswith("STT transcribe failed:")
    assert "cuda OOM" in detail


def test_stt_worker_http_500_via_run_stt_raises_http_exception(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _stub_fw_catalog(tmp_path, monkeypatch)
    wav = tmp_path / "fail_direct.wav"
    _write_mono_wav(wav)

    class FakeHandle:
        port = 9914
        model_id = "faster-whisper-base-int8"

    class FakeResp:
        status_code = 500
        text = "model load timeout on port 9914"

    class FakeClient:
        def __init__(self, **_kw):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        @staticmethod
        def post(_url, json=None):
            return FakeResp()

    monkeypatch.setattr(main, "ensure_stt_loaded", lambda **_kw: FakeHandle())
    monkeypatch.setattr(main.httpx, "Client", FakeClient)

    with pytest.raises(HTTPException) as exc:
        main._run_stt(wav, language="en", model_id="faster-whisper-base-int8")
    assert exc.value.status_code == 500
    assert "model load timeout" in exc.value.detail