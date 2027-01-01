import json
from unittest.mock import patch

from fastapi import HTTPException
from fastapi.testclient import TestClient
import pytest

from backend.orchestrator import config, downloader, main, sapi5_engine, voice_packs
from backend.orchestrator.config import AppSettings


def _make_state(initial: AppSettings):
    box = {"settings": initial}

    def fake_load():
        return box["settings"]

    def fake_save(new_settings: AppSettings):
        box["settings"] = new_settings
        return new_settings

    return box, fake_load, fake_save


def test_windows_sapi5_disable_clears_active_model_and_blocks_reactivation():
    initial = AppSettings(active_tts_model="windows-sapi5-helena", windows_sapi5_enabled=True)
    box, fake_load, fake_save = _make_state(initial)

    with patch.object(main, "load_settings", fake_load), patch.object(main, "save_settings", fake_save):
        res = main.set_windows_sapi5_availability(main.WindowsSapiAvailability(enabled=False))
        assert res == {"enabled": False, "active_tts_model": ""}
        assert box["settings"].windows_sapi5_enabled is False

        # Trying to select windows-sapi5 while disabled raises 409
        with pytest.raises(HTTPException) as exc:
            main.update_settings(AppSettings(active_tts_model="windows-sapi5", windows_sapi5_enabled=True))
        assert exc.value.status_code == 409

        # Normal settings updates preserve windows_sapi5_enabled=False
        updated = main.update_settings(
            AppSettings(active_tts_model="qwen3-1.7b-base-Q8_0", windows_sapi5_enabled=True)
        )
        assert updated["settings"]["windows_sapi5_enabled"] is False
        assert box["settings"].windows_sapi5_enabled is False

        # Re-enabling restores availability cleanly
        reenabled = main.set_windows_sapi5_availability(main.WindowsSapiAvailability(enabled=True))
        assert reenabled["enabled"] is True
        assert box["settings"].windows_sapi5_enabled is True


def test_catalog_and_active_tts_lookup_respect_windows_sapi5_disabled(tmp_path, monkeypatch):
    monkeypatch.setattr(sapi5_engine, "discover_voices", lambda **kwargs: [])
    disabled = AppSettings(
        active_tts_model="windows-sapi5", windows_sapi5_enabled=False, models_dir=str(tmp_path)
    )
    catalog = downloader.build_catalog(disabled)
    sapi = next(entry for entry in catalog if entry.id == "windows-sapi5")
    assert sapi.app_disabled is True
    assert sapi.installed is False
    assert sapi.installed_quants == []

    with patch.object(downloader, "build_catalog", return_value=catalog):
        with pytest.raises(HTTPException) as exc:
            main._active_tts_catalog_entry(disabled)
        assert exc.value.status_code == 409


@pytest.fixture
def settings_path(tmp_path, monkeypatch):
    path = tmp_path / "settings.json"
    monkeypatch.setattr(config, "SETTINGS_PATH", path)
    monkeypatch.setattr(config, "ensure_data_dirs", lambda: None)
    return path


def test_fresh_install_sapi_disabled(settings_path):
    assert config.load_settings().windows_sapi5_enabled is False
    assert json.loads(settings_path.read_text(encoding="utf-8"))["windows_sapi5_enabled"] is False


@pytest.mark.parametrize("existing_flag", [None, True, False])
def test_existing_settings_preserved(existing_flag, settings_path):
    raw = {"language": "es", "active_tts_model": "windows-sapi5-native"}
    if existing_flag is not None:
        raw["windows_sapi5_enabled"] = existing_flag
    settings_path.write_text(json.dumps(raw), encoding="utf-8")
    loaded = config.load_settings()
    assert loaded.windows_sapi5_enabled is (True if existing_flag is None else existing_flag)
    assert loaded.language == "es"
    assert loaded.active_tts_model == raw["active_tts_model"]
    config.save_settings(loaded)
    assert config.load_settings().windows_sapi5_enabled is loaded.windows_sapi5_enabled


def test_invalid_config_is_backed_up_before_defaulting_sapi_off(settings_path):
    settings_path.write_text("invalid settings", encoding="utf-8")
    assert config.load_settings().windows_sapi5_enabled is False
    backups = list(settings_path.parent.glob("settings.json.bak.*"))
    assert len(backups) == 1
    assert backups[0].read_text(encoding="utf-8") == "invalid settings"


def test_disabled_system_integration_does_not_discover_generic_voices(tmp_path, monkeypatch):
    monkeypatch.setattr(sapi5_engine, "is_available", lambda: True)
    monkeypatch.setattr(sapi5_engine, "installed_languages",
                        lambda **kwargs: pytest.fail("Disabled generic integration must not enumerate languages"))
    jorge = {
        "id": "sapi32|Loquendo/Jorge",
        "token_id": "Loquendo/Jorge",
        "name": "Jorge",
        "vendor": "Loquendo",
        "locale": "es-ES",
        "label": "Jorge - es-ES",
    }
    # Loquendo still legitimately enumerates this shared bridge.
    monkeypatch.setattr(sapi5_engine, "discover_voices", lambda **kwargs: [jorge])
    monkeypatch.setattr(voice_packs, "is_pack_installed", lambda _: True)
    monkeypatch.setattr(voice_packs, "installed_locale_codes", lambda _: ["es-ES"])
    settings = AppSettings(models_dir=str(tmp_path))
    catalog = {entry.id: entry for entry in downloader.build_catalog(settings)}
    sapi = catalog["windows-sapi5"]
    assert sapi.app_disabled and not sapi.installed and sapi.runtime_supported
    assert catalog["loquendo-tts7"].installed and not catalog["loquendo-tts7"].app_disabled
    assert catalog["loquendo-tts7"].capabilities.languages == ["es-ES"]
    assert catalog["xyz-ioquendo"].installed and not catalog["xyz-ioquendo"].app_disabled


def test_hub_activation_api_and_voice_discovery(tmp_path, monkeypatch):
    box, fake_load, fake_save = _make_state(AppSettings(models_dir=str(tmp_path)))
    monkeypatch.setattr(main, "load_settings", fake_load)
    monkeypatch.setattr(main, "save_settings", fake_save)
    monkeypatch.setattr(sapi5_engine, "is_available", lambda: True)
    discovery_calls = []
    helena = {
        "id": "sapi64|Microsoft/Helena",
        "token_id": "Microsoft/Helena",
        "name": "Helena",
        "vendor": "Microsoft",
        "locale": "es-ES",
        "source": "sapi64",
        "label": "Helena - es-ES",
    }
    jorge = {
        **helena,
        "id": "sapi32|Loquendo/Jorge",
        "token_id": "Loquendo/Jorge",
        "name": "Jorge",
        "vendor": "Loquendo",
        "source": "sapi32",
        "label": "Jorge - es-ES",
    }

    def discover(force_refresh=False):
        discovery_calls.append(force_refresh)
        return [helena, jorge]

    monkeypatch.setattr(sapi5_engine, "discover_voices", discover)
    client = TestClient(main.app, client=("127.0.0.1", 50000))
    route = "/api/models/windows-sapi5/availability"
    refresh = "/api/tts/sapi5/refresh"
    voices = "/api/tts/voices"
    assert client.post(refresh).status_code == 409
    assert not discovery_calls
    assert client.get(voices, params={"model_id": "windows-sapi5"}).status_code == 409

    # Loquendo independent of system-voice activation.
    result = client.get(voices, params={"model_id": "loquendo-tts7"})
    assert result.status_code == 200
    assert [v["id"] for v in result.json()["voices"]] == [jorge["id"]]

    active_before = box["settings"].active_tts_model
    enabled = client.put(route, json={"enabled": True})
    assert enabled.status_code == 200
    assert enabled.json() == {"enabled": True, "active_tts_model": active_before}
    assert client.post(refresh).status_code == 200
    assert True in discovery_calls
    result = client.get(voices, params={"model_id": "windows-sapi5"})
    assert result.status_code == 200
    assert {v["id"] for v in result.json()["voices"]} == {helena["id"], jorge["id"]}

    box["settings"] = box["settings"].model_copy(update={"active_tts_model": "windows-sapi5-native"})
    disabled = client.put(route, json={"enabled": False})
    assert disabled.status_code == 200
    assert disabled.json() == {"enabled": False, "active_tts_model": ""}
    assert box["settings"].active_tts_model == ""
    assert client.post(refresh).status_code == 409
    assert client.post("/api/tts/loquendo/refresh").status_code == 200
