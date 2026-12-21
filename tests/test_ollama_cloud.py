import json

import httpx
import pytest

from backend.orchestrator import ollama_cloud


@pytest.fixture
def client(monkeypatch):
    def respond(request):
        requests.append(request)
        if request.url == httpx.URL(ollama_cloud.CATALOG_URL):
            return httpx.Response(200, content=state["catalog"])
        if state["status"] is None:
            raise httpx.ConnectError("synthetic offline", request=request)
        return httpx.Response(state["status"], json={"id": state["id"]})

    requests = []
    state = {
        "catalog": json.dumps({"models": [
            {"model": "test-model:8b", "capabilities": ["completion", "thinking"], "secret": "must-not-return"},
            {"model": "decision-only", "capabilities": ["decision"]},
        ]}),
        "status": 200,
        "id": "test-model:8b-cloud",
    }
    original = httpx.Client

    def mock_client(**kwargs):
        assert kwargs["follow_redirects"] is False
        assert kwargs["trust_env"] is False
        return original(transport=httpx.MockTransport(respond), **kwargs)

    monkeypatch.setattr(ollama_cloud, "_cache", None)
    monkeypatch.setattr(httpx, "Client", mock_client)
    return state, requests


def test_public_catalog_and_exact_cloud_alias(client):
    state, requests = client
    assert ollama_cloud.cloud_catalog() == [
        {"id": "decision-only", "can_chat": False, "capabilities": []},
        {"id": "test-model:8b", "can_chat": True, "capabilities": ["thinking"]},
    ]
    assert ollama_cloud.check_cloud_model("http://[::1]:11434/v1", "test-model:8b") == {
        "status": "ready", "model": "test-model:8b-cloud",
    }
    assert requests[-1].url.path == "/v1/models/test-model:8b-cloud"
    state["id"] = "test-model:8b"
    assert ollama_cloud.check_cloud_model("", "test-model:8b") == {"status": "unsupported"}
    assert sum(req.url == httpx.URL(ollama_cloud.CATALOG_URL) for req in requests) == 1
    assert all(req.method == "GET" and not req.content and "authorization" not in req.headers for req in requests)


def test_loopback_scope_and_non_chat(client):
    _, requests = client
    for url in (
        "http://example.test:11434", "http://localhost:11434",
        "http://user@127.0.0.1:11434", "http://127.0.0.1:11434/proxy",
    ):
        assert ollama_cloud.check_cloud_model(url, "test-model:8b") == {"status": "loopback_required"}
    assert ollama_cloud.check_cloud_model("", "../not-a-model") == {"status": "not_found"}
    assert not requests
    assert ollama_cloud.check_cloud_model("", "decision-only") == {"status": "not_chat"}
    assert len(requests) == 1


@pytest.mark.parametrize(("status", "expected"), [
    (401, "sign_in"), (404, "not_found"), (410, "not_found"),
    (302, "unsupported"), (403, "unsupported"), (None, "offline"),
])
def test_cloud_metadata_status(client, status, expected):
    state, requests = client
    state["status"] = status
    assert ollama_cloud.check_cloud_model("", "test-model:8b") == {"status": expected}
    assert len(requests) == 2


def test_oversize_catalog_fails_without_loopback_lookup(client):
    state, requests = client
    state["catalog"] = b"x" * (ollama_cloud.MAX_CATALOG_BYTES + 1)
    assert ollama_cloud.check_cloud_model("", "test-model:8b") == {"status": "catalog_unavailable"}
    assert len(requests) == 1
    assert ollama_cloud._cache is None
