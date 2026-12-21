"""Optional local LM Studio native download client; not wired into any route."""
import re
from urllib.parse import urlsplit

import httpx


class LMStudioDownloadError(RuntimeError):
    pass


_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,95}/[A-Za-z0-9][A-Za-z0-9._-]{0,95}")
_QUANT = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,31}")
_JOB = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,95}")
_STATES = {"downloading", "paused", "completed", "failed", "already_downloaded"}


class LMStudioDownloads:
    def __init__(self, base_url: str, api_token: str = "", *, transport=None):
        u = urlsplit(base_url)
        if (u.scheme not in {"http", "https"} or u.hostname not in {"localhost", "127.0.0.1", "::1"}
                or u.username is not None or u.password is not None or u.query or u.fragment
                or u.path.rstrip("/") not in {"", "/v1", "/api/v1"}):
            raise ValueError("Expected an LM Studio loopback URL")
        host = "[::1]" if u.hostname == "::1" else "127.0.0.1"
        # The url is reconstructed, not forwarded verbatim; localhost never invokes DNS.
        self.origin = f"{u.scheme}://{host}:{u.port or (443 if u.scheme == 'https' else 80)}"
        if api_token and (len(api_token) > 4096 or not api_token.isascii() or any(not c.isprintable() or c.isspace() for c in api_token)):
            raise ValueError("Invalid LM Studio API token")
        self._headers = {"Authorization": f"Bearer {api_token}"} if api_token else {}
        self._transport = transport

    def start(self, model: str, quantization: str | None = None) -> dict:
        hf = model.startswith("https://huggingface.co/")
        name = model.removeprefix("https://huggingface.co/") if hf else model
        if not _ID.fullmatch(name):
            raise ValueError("Use a model catalog ID or an exact Hugging Face repository URL")
        payload = {"model": model}
        if quantization is not None:
            if not hf or not _QUANT.fullmatch(quantization):
                raise ValueError("Quantization requires an exact Hugging Face repository URL")
            payload["quantization"] = quantization
        return self._request("POST", "/api/v1/models/download", payload)

    def status(self, job_id: str) -> dict:
        if not _JOB.fullmatch(job_id):
            raise ValueError("Invalid LM Studio download job ID")
        data = self._request("GET", f"/api/v1/models/download/status/{job_id}")
        if data.get("job_id") != job_id:
            raise LMStudioDownloadError("LM Studio returned a different job")
        return data

    def _request(self, method: str, path: str, payload=None) -> dict:
        try:
            with httpx.Client(trust_env=False, follow_redirects=False, timeout=10.0, transport=self._transport) as client:
                response = client.request(method, self.origin + path, headers=self._headers, json=payload)
        except httpx.HTTPError as exc:
            hint = "Check LM Studio before trying again; the job might have started." if method == "POST" else "Check the LM Studio local server."
            raise LMStudioDownloadError(hint) from exc
        if response.status_code in (401, 403):
            raise LMStudioDownloadError("LM Studio rejected authentication; check its API token settings.")
        if not response.is_success:
            raise LMStudioDownloadError(f"LM Studio download API returned HTTP {response.status_code}; check the model/job and native v1 support.")
        try:
            obj = response.json()
        except ValueError as exc:
            raise LMStudioDownloadError("LM Studio response was not JSON") from exc
        if not isinstance(obj, dict) or obj.get("status") not in _STATES:
            raise LMStudioDownloadError("Invalid LM Studio download response")
        if obj["status"] != "already_downloaded" and not _JOB.fullmatch(str(obj.get("job_id", ""))):
            raise LMStudioDownloadError("LM Studio did not return a valid download job ID")
        fields = {"status", "job_id", "total_size_bytes", "downloaded_bytes", "bytes_per_second",
                  "estimated_completion", "started_at", "completed_at"}
        return {key: obj[key] for key in fields if key in obj}
