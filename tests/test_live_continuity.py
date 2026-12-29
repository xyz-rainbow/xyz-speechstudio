"""Keep continuous-call memory local, including when external STT is selected."""
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from backend.orchestrator import main, crispasr


def test_continuity_rejects_remote_stt(monkeypatch):
    monkeypatch.setattr(main, "load_settings", lambda: SimpleNamespace(stt_source="endpoint"))
    monkeypatch.setattr(main.external_providers, "transcribe_external", lambda *a: pytest.fail("remote STT"))
    with pytest.raises(HTTPException) as error:
        main._run_stt(Path(__file__), continuity=True)
    assert error.value.status_code == 409


def test_continuity_never_evicts_haru_or_downloads_models(monkeypatch, tmp_path):
    settings = SimpleNamespace(stt_source="local", active_stt_model="parakeet", stt_device="gpu")
    monkeypatch.setattr(main, "load_settings", lambda: settings)
    with pytest.raises(HTTPException) as missing:
        monkeypatch.setattr(main.downloader, "build_catalog", lambda _: [])
        main._run_stt(Path(__file__), continuity=True)
    assert missing.value.status_code == 409
    model = tmp_path / "local.gguf"
    model.write_bytes(b"GGUF")
    quant = SimpleNamespace(id="q8", files=[model.name])
    entry = SimpleNamespace(id="parakeet", kind="stt", engine="parakeet", installed=True,
                            runtime_supported=True, install_dir=str(tmp_path),
                            installed_quant="q8", quants=[quant])
    monkeypatch.setattr(main.downloader, "build_catalog", lambda _: [entry])
    monkeypatch.setattr(main, "ensure_stt_loaded", lambda **kw: pytest.fail("GPU fallback"))
    monkeypatch.setattr(crispasr, "stt_backend_for_model", lambda _: "parakeet")
    monkeypatch.setattr(crispasr, "is_available", lambda **kw: True)
    monkeypatch.setattr(crispasr, "transcribe_stt", lambda **kw: kw)
    result = main._run_stt(Path(__file__), continuity=True)
    assert result["device"] == "cpu"
    assert result["auto_download"] is False
    assert result["model_file"].samefile(model)
    monkeypatch.setattr(crispasr, "is_available", lambda **kw: False)
    with pytest.raises(HTTPException) as error:
        main._run_stt(Path(__file__), continuity=True)
    assert error.value.status_code == 409

def test_offline_cli_uses_explicit_file_and_no_lid_download(monkeypatch, tmp_path):
    model = tmp_path / "local.gguf"
    model.write_bytes(b"GGUF")
    monkeypatch.setattr(crispasr, "resolve_crispasr_bin", lambda *a, **k: (model, True))
    monkeypatch.setattr(crispasr, "stt_backend_for_model", lambda _: "parakeet")
    seen = []
    sentinel = object()
    monkeypatch.setattr(crispasr, "_active_stt_proc", sentinel)
    ordinary_cancel = crispasr.threading.Event()
    ordinary_cancel.set()
    monkeypatch.setattr(crispasr, "_stt_cancel_event", ordinary_cancel)
    def fake(**kw):
        assert kw["cancel_event"] is not ordinary_cancel
        assert not kw["cancel_event"].is_set()
        assert kw["timeout_s"] == 12
        kw["set_proc"](None)
        seen.extend(kw["cmd"])
        return 0, "texto", ""
    monkeypatch.setattr(crispasr, "_run_cancelable_subprocess", fake)
    crispasr.transcribe_stt(model_id="parakeet", audio_path=Path(__file__),
                          device="cpu", auto_download=False, model_file=model, timeout_s=12)
    assert Path(seen[seen.index("-m") + 1]).samefile(model)
    assert seen[seen.index("--lid-backend") + 1] == "off"
    assert "--auto-download" not in seen
    assert "--no-gpu" in seen
    assert crispasr._active_stt_proc is sentinel
    assert ordinary_cancel.is_set()
    with pytest.raises(ValueError):
        crispasr.transcribe_stt(model_id="parakeet", audio_path=Path(__file__),
                               device="cpu", auto_download=False)
