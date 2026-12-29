"""The public starter preset must not serialize local personal or call data."""

import json

from backend.orchestrator import live_routes


def test_public_default_preset_without_touching_user_index(tmp_path, monkeypatch):
    index = tmp_path / "presets.json"
    monkeypatch.setattr(live_routes, "_presets_index_path", lambda: index)
    preset = live_routes.list_live_presets()["presets"][0]
    assert preset["id"] == "clara"
    assert preset["quant_id"] == ""
    assert preset["profile_id"] == "" and preset["avatar_ext"] == ""
    assert set(preset["params"]) == {
        "name", "language", "persona", "relationship", "situation", "max_seconds",
        "guidance_scale", "backchannel", "speak_first", "_studio_live",
    }
    assert preset["params"]["_studio_live"] == {"infinity": True, "device": "gpu"}
    assert "{{user}}" in preset["params"]["relationship"]
    assert "{{language}}" in preset["params"]["situation"]
    assert not index.exists()

    existing = [{"id": "existing", "params": {"relationship": "local"}}]
    index.write_text(json.dumps(existing), encoding="utf-8")
    assert live_routes.list_live_presets()["presets"] == existing
    index.write_text("[]", encoding="utf-8")
    assert live_routes.list_live_presets()["presets"] == []


def test_save_default_profile_creates_local_copy(tmp_path, monkeypatch):
    index = tmp_path / "presets.json"
    monkeypatch.setattr(live_routes, "_presets_index_path", lambda: index)
    payload = live_routes.LivePresetPayload(name="Clara", params={"situation": "Edited", "_studio_live": {"infinity": False}})
    edited = live_routes.update_live_preset("clara", payload)["preset"]
    assert edited["params"] == payload.params
    assert live_routes.list_live_presets()["presets"] == [edited]
