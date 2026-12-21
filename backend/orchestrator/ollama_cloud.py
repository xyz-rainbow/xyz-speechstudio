"""Public Ollama Cloud catalogue and loopback model metadata checks."""
import json
import re
import time
from threading import Lock
from urllib.parse import quote, urlsplit

import httpx

CATALOG_URL = "https://ollama.com/api/tags"
MAX_CATALOG_BYTES = 256 * 1024
MODEL_ID = re.compile(r"[a-z0-9][a-z0-9._-]{0,79}(?::[a-z0-9][a-z0-9._-]{0,79})?")
_cache = None
_lock = Lock()


def cloud_catalog():
    global _cache
    with _lock:
        now = time.monotonic()
        if _cache and now - _cache[0] < 300:
            return _cache[1]
        with httpx.Client(timeout=5, follow_redirects=False, trust_env=False) as client:
            with client.stream("GET", CATALOG_URL) as response:
                response.raise_for_status()
                raw = bytearray()
                for chunk in response.iter_bytes(chunk_size=8192):
                    if len(raw) + len(chunk) > MAX_CATALOG_BYTES:
                        raise ValueError("Ollama Cloud catalog exceeds size limit")
                    raw.extend(chunk)
        payload = json.loads(raw)
        entries = payload.get("models") if isinstance(payload, dict) else None
        if not isinstance(entries, list):
            raise ValueError("Invalid Ollama Cloud catalog")
        models = {}
        for entry in entries:
            model = entry.get("model") if isinstance(entry, dict) else None
            if not isinstance(model, str) or not MODEL_ID.fullmatch(model):
                continue
            caps = entry.get("capabilities")
            caps = caps if isinstance(caps, list) else []
            models[model] = {"id": model, "can_chat": "completion" in caps,
                             "capabilities": [cap for cap in ("vision", "embedding", "thinking", "tools") if cap in caps]}
        if not models:
            raise ValueError("Empty Ollama Cloud catalog")
        result = sorted(models.values(), key=lambda item: item["id"])
        _cache = (now, result)
        return result


def loopback_base(raw):
    parts = urlsplit((raw or "").strip().rstrip("/") or "http://127.0.0.1:11434")
    if (parts.scheme not in ("http", "https") or parts.hostname not in ("127.0.0.1", "::1")
            or parts.username is not None or parts.password is not None
            or parts.path not in ("", "/v1") or parts.query or parts.fragment):
        raise ValueError("A literal loopback Ollama URL is required")
    host = "[::1]" if parts.hostname == "::1" else "127.0.0.1"
    port = f":{parts.port}" if parts.port is not None else ""
    return f"{parts.scheme}://{host}{port}/v1"


def check_cloud_model(raw_base, model):
    try:
        base = loopback_base(raw_base)
    except ValueError:
        return {"status": "loopback_required"}
    if not MODEL_ID.fullmatch(model):
        return {"status": "not_found"}
    try:
        models = cloud_catalog()
    except (httpx.HTTPError, ValueError):
        return {"status": "catalog_unavailable"}
    match = next((entry for entry in models if entry["id"] == model), None)
    if match is None:
        return {"status": "not_found"}
    if not match["can_chat"]:
        return {"status": "not_chat"}
    cloud_id = f"{model}-cloud" if ":" in model else f"{model}:cloud"
    try:
        with httpx.Client(timeout=6, follow_redirects=False, trust_env=False) as client:
            response = client.get(f"{base}/models/{quote(cloud_id, safe=':')}")
    except httpx.HTTPError:
        return {"status": "offline"}
    if response.status_code == 401:
        return {"status": "sign_in"}
    if response.status_code in (404, 410):
        return {"status": "not_found"}
    if response.status_code != 200:
        return {"status": "unsupported"}
    try:
        payload = response.json()
    except ValueError:
        return {"status": "unsupported"}
    if not isinstance(payload, dict) or payload.get("id") != cloud_id:
        return {"status": "unsupported"}
    return {"status": "ready", "model": cloud_id}
