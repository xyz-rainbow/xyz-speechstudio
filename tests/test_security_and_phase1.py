"""Fase 1 regression tests: path traversal, converter allowlist, CrispASR fallback, NTFS pack IDs, and settings backup."""

from __future__ import annotations

import sys
import wave
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.orchestrator import audio_adaptation, config, crispasr, downloader, loquendo  # noqa: E402
from backend.orchestrator.catalog_capabilities import uninstall_language_pack  # noqa: E402


def _write_tiny_wav(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(16000)
        wf.writeframes(b"\x01\x00" * 1600)


def test_downloader_blocks_path_traversal(tmp_path: Path) -> None:
    dest = tmp_path / "models" / "my-model"
    dest.mkdir(parents=True)
    assert downloader._validate_rel_dest(dest, "sub/weights.gguf") == (dest / "sub" / "weights.gguf").resolve()
    for bad in ("", "../evil.exe", "sub/../../evil.exe", "/etc/passwd", "C:\\Windows\\evil.exe", "..\\evil"):
        with pytest.raises(ValueError, match="Unsafe target path"):
            downloader._validate_rel_dest(dest, bad)


def test_downloader_blocks_unlisted_converter_script(tmp_path: Path) -> None:
    mgr = downloader.DownloadManager()
    settings = config.AppSettings(models_dir=str(tmp_path / "models"))
    for bad in ("../../../../evil/repo/main/pwn.py", "models/not-real.py", "../convert-qwen3-tts-to-gguf.py"):
        with pytest.raises(ValueError, match="Unsupported converter script"):
            mgr.start_url_download(
                settings,
                source="huggingface",
                repo_id="org/repo",
                name="test-model",
                kind="tts",
                selected_files=["model.safetensors"],
                convert_to_gguf=True,
                convert_script=bad,
            )


def test_uninstall_language_pack_blocks_traversal(tmp_path: Path) -> None:
    models = tmp_path / "models"
    (models / "tts").mkdir(parents=True)
    with pytest.raises(ValueError):
        uninstall_language_pack(
            models_root=models,
            install_mode="voices_pack",
            family_id="../outside",
            language="es",
            catalog_specs=downloader.BUILTIN_MODELS,
        )
    with pytest.raises(ValueError):
        uninstall_language_pack(
            models_root=models,
            install_mode="voices_pack",
            family_id="piper",
            language="../../etc",
            catalog_specs=downloader.BUILTIN_MODELS,
        )


def test_crispasr_voice_id_validation() -> None:
    assert crispasr._is_safe_voice_id("ef_dora") is True
    assert crispasr._is_safe_voice_id("es_ES-davefx-medium-f16") is True
    for bad in ("", "../secret", "a/b", "a\\b", "..", "voice;rm"):
        assert crispasr._is_safe_voice_id(bad) is False


def test_crispasr_server_fallback_does_not_cancel_cli(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    binary = tmp_path / "crispasr.exe"
    binary.write_bytes(b"bin")
    model = tmp_path / "model.gguf"
    model.write_bytes(b"GGUF")
    out_wav = tmp_path / "out.wav"

    monkeypatch.setattr(crispasr, "resolve_crispasr_bin", lambda *_a, **_kw: (binary, True))
    monkeypatch.setattr(crispasr, "resolve_voice_arg", lambda *_a, **_kw: None)
    monkeypatch.setattr(crispasr, "list_compiled_backends", lambda *_a, **_kw: {"qwen3-tts"})
    monkeypatch.setattr(crispasr.server_manager, "ensure_server", lambda **_kw: 55555)

    # Simulate broken server response so synthesize_tts falls back to CLI.
    import httpx

    class BrokenClient:
        def __init__(self, **_kw):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def post(self, *_a, **_kw):
            raise RuntimeError("server wedged")

    monkeypatch.setattr(httpx, "Client", BrokenClient)

    seen: dict[str, bool] = {}

    def fake_cli(*, cmd, cwd, timeout_s):
        seen["cancelled_on_entry"] = crispasr.server_manager.is_cancelled()
        _write_tiny_wav(out_wav)
        return 0, "ok", ""

    monkeypatch.setattr(crispasr.server_manager, "run_cli_cancelable", fake_cli)
    res = crispasr.synthesize_tts(
        engine="qwen",
        text="Hola mundo",
        out_path=out_wav,
        language="es",
        model_path=model,
        device="cpu",
    )
    assert seen["cancelled_on_entry"] is False
    assert res["persistent_server"] is False
    assert res["duration_s"] > 0


def test_audio_adaptation_sanitizes_pack_profile_ids(tmp_path: Path) -> None:
    src = tmp_path / "ref.wav"
    _write_tiny_wav(src)
    profiles_dir = tmp_path / "profiles"

    class FakeProfile:
        id = "pack:xyz-ioquendo/es-ES/alvaro"
        ref_audio_path = str(src)
        ref_original_path = None

    cached = audio_adaptation.adapted_cache_path(profiles_dir, FakeProfile.id, "qwen")
    assert ":" not in cached.relative_to(profiles_dir).as_posix()
    out = audio_adaptation.resolve_ref_audio_for_engine(
        FakeProfile(),
        "qwen",
        profiles_dir=profiles_dir,
    )
    assert out.is_file()
    assert out == cached


def test_load_settings_backs_up_corrupt_file(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    settings_path = tmp_path / "settings.json"
    settings_path.write_text("{not valid json", encoding="utf-8")
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    monkeypatch.setattr(config, "CACHE_DIR", tmp_path / "cache")
    monkeypatch.setattr(config, "SETTINGS_PATH", settings_path)
    loaded = config.load_settings()
    assert loaded.api_bind_host == "127.0.0.1"
    backups = list(tmp_path.glob("settings.json.bak.*"))
    assert len(backups) == 1
    assert backups[0].read_text(encoding="utf-8") == "{not valid json"


def test_reject_non_loopback_bind_without_token() -> None:
    for host in ("0.0.0.0", "::", "192.168.1.50"):
        with pytest.raises(ValueError, match="api_bearer_token"):
            config.reject_public_bind_without_token(host, "")
    config.reject_public_bind_without_token("127.0.0.1", "")
    config.reject_public_bind_without_token("::1", "")


def test_loquendo_rejects_unc_path(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "platform", "win32")
    with pytest.raises(ValueError, match="Network/UNC"):
        loquendo.launch_installer(r"\\attacker\share\setup.exe")
