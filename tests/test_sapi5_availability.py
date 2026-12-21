from unittest.mock import patch

from fastapi import HTTPException
import pytest

from backend.orchestrator import downloader, main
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


def test_catalog_and_active_tts_lookup_respect_windows_sapi5_disabled():
    disabled = AppSettings(active_tts_model="windows-sapi5", windows_sapi5_enabled=False)
    catalog = downloader.build_catalog(disabled)
    sapi = next(entry for entry in catalog if entry.id == "windows-sapi5")
    assert sapi.app_disabled is True
    assert sapi.installed is False
    assert sapi.installed_quants == []

    with patch.object(downloader, "build_catalog", return_value=catalog):
        with pytest.raises(HTTPException) as exc:
            main._active_tts_catalog_entry(disabled)
        assert exc.value.status_code == 409
