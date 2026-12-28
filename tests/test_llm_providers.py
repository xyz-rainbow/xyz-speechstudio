"""Tests for unified LLM provider registry (Ollama, LM Studio, built-in llama.cpp)."""

from __future__ import annotations

import sys
from pathlib import Path
from unittest.mock import MagicMock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.orchestrator.config import AppSettings  # noqa: E402
from backend.orchestrator.runtimes.llm import LmStudioAdapter, OllamaAdapter, _is_loopback_url  # noqa: E402


def test_ollama_adapter_parses_tags_and_ps_vram(monkeypatch) -> None:
    def fake_get(url: str, *args, **kwargs):
        resp = MagicMock()
        resp.status_code = 200
        resp.raise_for_status = lambda: None
        if url.endswith("/api/tags"):
            resp.json.return_value = {
                "models": [
                    {
                        "name": "qwen3:4b",
                        "size": 2500 * 1024 * 1024,
                        "details": {"quantization_level": "Q4_K_M", "parameter_size": "4B", "family": "qwen3"},
                    }
                ]
            }
        elif url.endswith("/api/ps"):
            resp.json.return_value = {
                "models": [
                    {"name": "qwen3:4b", "size": 2800 * 1024 * 1024, "size_vram": 2400 * 1024 * 1024}
                ]
            }
        return resp

    fake_client = MagicMock()
    fake_client.__enter__.return_value = fake_client
    fake_client.__exit__.return_value = False
    fake_client.get.side_effect = fake_get
    monkeypatch.setattr("backend.orchestrator.runtimes.llm.httpx.Client", lambda **kw: fake_client)

    adapter = OllamaAdapter()
    settings = AppSettings()
    st = adapter.status(settings)
    assert st["reachable"] is True
    assert st["loaded_vram_mib"] == 2400

    models = adapter.list_models(settings)
    assert len(models) == 1
    assert models[0]["state"] == "loaded"
    assert models[0]["quant"] == "Q4_K_M"
    assert models[0]["vram_mib"] == 2400


def test_lmstudio_adapter_falls_back_to_v1_models(monkeypatch) -> None:
    def fake_get(url: str, *args, **kwargs):
        resp = MagicMock()
        if url.endswith("/api/v0/models"):
            resp.status_code = 404
        else:
            resp.status_code = 200
            resp.raise_for_status = lambda: None
            resp.json.return_value = {"data": [{"id": "gemma-3-4b-it"}]}
        return resp

    fake_client = MagicMock()
    fake_client.__enter__.return_value = fake_client
    fake_client.__exit__.return_value = False
    fake_client.get.side_effect = fake_get
    monkeypatch.setattr("backend.orchestrator.runtimes.llm.httpx.Client", lambda **kw: fake_client)

    adapter = LmStudioAdapter()
    models = adapter.list_models(AppSettings())
    assert [m["id"] for m in models] == ["gemma-3-4b-it"]


def test_is_loopback_url() -> None:
    assert _is_loopback_url("http://127.0.0.1:11434") is True
    assert _is_loopback_url("http://localhost:1234/v1") is True
    assert _is_loopback_url("http://[::1]:8080/v1") is True
    assert _is_loopback_url("https://api.openai.com/v1") is False
    assert _is_loopback_url("https://example.com:11434") is False
