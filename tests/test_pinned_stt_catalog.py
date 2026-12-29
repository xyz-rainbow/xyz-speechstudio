import asyncio
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

import pytest
from fastapi import HTTPException

from backend.orchestrator import captions, crispasr, downloader, main
from backend.orchestrator.config import AppSettings


@pytest.mark.parametrize("model,lang,n_lang", [("parakeet-redux", "es", 25), ("phonon2", "en", 1)])
def test_pins_and_cpu_exact_variant(model, lang, n_lang):
    with TemporaryDirectory(dir=Path.cwd()) as scratch:
        root = Path(scratch)
        d = root / "stt" / model
        d.mkdir(parents=True)
        (d / f"{model}-q8_0.gguf").write_bytes(b"synthetic other installed variant")
        exact = d / f"{model}-q4_k.gguf"
        exact.write_bytes(b"synthetic selected variant")
        source = root / "synthetic.wav"
        source.write_bytes(b"synthetic audio marker")
        s = AppSettings(stt_device="gpu", stt_source="local", active_stt_model=model)
        with (
            patch.object(downloader, "resolved_models_dir", return_value=root),
            patch.object(crispasr, "pinned_stt_available", return_value=True),
            patch.object(main, "load_settings", return_value=s),
            patch.object(crispasr, "is_available", return_value=True) as available,
            patch.object(crispasr, "transcribe_stt", return_value={"text": "fixture"}) as synth,
            patch.object(main, "ensure_stt_loaded") as fallback,
            patch.object(downloader.DownloadManager, "_enqueue", return_value="mock") as job,
        ):
            row = next(e for e in downloader.build_catalog(s) if e.id == model)
            assert len(row.capabilities.languages) == n_lang
            assert {q.id for q in row.quants} == {"f16", "q8_0", "q4_k"}
            mgr = downloader.DownloadManager()
            for q in row.quants:
                assert mgr.start_catalog_download(s, model, q.id) == "mock"
                kwargs = job.call_args.kwargs
                assert kwargs["explicit_files"] == q.files
                assert len(kwargs["revision"]) == 40
                assert len(kwargs["asset_sha256"][q.files[0]]) == 64
            with pytest.raises(ValueError):
                mgr.start_catalog_download(s, model, "q2_0")
            assert main._run_stt(source, lang, f"{model}-q4_k")["text"] == "fixture"
            available.assert_called_with(device="cpu")
            assert synth.call_args.kwargs["device"] == "cpu"
            assert synth.call_args.kwargs["model_file"] == exact.resolve()
            assert synth.call_args.kwargs["auto_download"] is False
            exact.unlink()
            with pytest.raises(HTTPException) as missing:
                main._run_stt(source, lang, f"{model}-q4_k")
            assert missing.value.status_code == 409
            with pytest.raises(HTTPException) as unsupported:
                main._run_stt(source, lang, f"{model}-q2_0")
            assert unsupported.value.status_code == 400
            assert synth.call_count == 1
            fallback.assert_not_called()


def test_old_crispasr_fails_closed():
    for version in ("0.8.39", "0.8.55", "unknown"):
        crispasr._pinned_stt_runtime_version.cache_clear()
        p = Path(__file__).resolve()
        with patch.object(crispasr, "resolve_crispasr_bin", return_value=(p, True)), patch.object(
            crispasr.subprocess, "run", return_value=Mock(stdout=f"version : {version}", stderr="")
        ):
            assert crispasr.pinned_stt_available() is (version == "0.8.55")
    crispasr._pinned_stt_runtime_version.cache_clear()
    with patch.object(crispasr, "pinned_stt_available", return_value=False):
        assert downloader._runtime_supported_for_builtin(downloader.BUILTIN_BY_ID["parakeet-redux"]) is False


def test_external_stt_not_used_for_explicit_pinned_request():
    settings = AppSettings(stt_source="endpoint", active_stt_model="phonon2")
    with patch.object(main, "load_settings", return_value=settings), patch.object(
        main.external_providers, "transcribe_external"
    ) as remote:
        with pytest.raises(HTTPException) as error:
            main._run_stt(Path(__file__), "en", "phonon2")
        assert error.value.status_code == 409
        remote.assert_not_called()


def test_captions_rejects_pinned_request_before_remote_or_local_fallback():
    settings = AppSettings(stt_source="endpoint")
    socket = SimpleNamespace(close=AsyncMock())
    with patch.object(captions, "load_settings", return_value=settings), patch.object(
        captions, "_send", new_callable=AsyncMock
    ) as send, patch.object(captions, "_run_endpoint", new_callable=AsyncMock) as remote:
        asyncio.run(captions.handle_caption_socket(socket, model_id="parakeet-redux-q4_k", supervisor_inst=SimpleNamespace(live_captions_active=True)))
        send.assert_awaited_once()
        assert "not Live Captions" in send.call_args.args[2]
        remote.assert_not_awaited()
