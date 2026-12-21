import json
import unittest
import httpx
from backend.orchestrator.runtimes.lmstudio_downloads import LMStudioDownloads, LMStudioDownloadError

class LMStudioDownloadTests(unittest.TestCase):
    def test_start_and_poll(self):
        calls = []
        def handler(req):
            calls.append(req)
            self.assertEqual(req.headers["Authorization"], "Bearer mock-token")
            self.assertEqual(req.url.host, "127.0.0.1")
            if req.method == "POST":
                self.assertEqual(req.url.path, "/api/v1/models/download")
                self.assertEqual(json.loads(req.content), {"model":"https://huggingface.co/org/model","quantization":"Q4_K_M"})
                return httpx.Response(200, json={"job_id":"job_42","status":"downloading"})
            self.assertEqual(req.url.path, "/api/v1/models/download/status/job_42")
            return httpx.Response(200, json={"job_id":"job_42","status":"completed","downloaded_bytes":42})
        adapter = LMStudioDownloads("http://localhost:1234/v1", "mock-token", transport=httpx.MockTransport(handler))
        self.assertEqual(adapter.start("https://huggingface.co/org/model","Q4_K_M")["job_id"], "job_42")
        self.assertEqual(adapter.status("job_42")["downloaded_bytes"], 42)
        self.assertEqual(len(calls), 2)
        with self.assertRaises(ValueError): adapter.start("org/model","Q4_K_M")
        with self.assertRaises(ValueError): adapter.status("../../job")
        with self.assertRaises(ValueError): LMStudioDownloads("http://example.com:1234")

    def test_already_downloaded_and_auth_error(self):
        base = "http://127.0.0.1:1234"
        adapter = LMStudioDownloads(base, transport=httpx.MockTransport(lambda _:httpx.Response(200,json={"status":"already_downloaded"})))
        self.assertEqual(adapter.start("org/model"), {"status":"already_downloaded"})
        bad = LMStudioDownloads(base, transport=httpx.MockTransport(lambda _:httpx.Response(401)))
        with self.assertRaisesRegex(LMStudioDownloadError,"authentication"):
            bad.start("org/model")

    def test_live_routes_lmstudio_download_endpoints(self):
        from unittest.mock import patch
        from fastapi import HTTPException
        from backend.orchestrator import live_routes

        class FakeClient:
            def __init__(self, start_resp=None, status_resp=None, exc=None):
                self.start_resp = start_resp
                self.status_resp = status_resp
                self.exc = exc
                self.calls = []

            def start(self, model, quantization=None):
                self.calls.append(("start", model, quantization))
                if self.exc:
                    raise self.exc
                return self.start_resp

            def status(self, job_id):
                self.calls.append(("status", job_id))
                if self.exc:
                    raise self.exc
                return self.status_resp

        fake = FakeClient(
            start_resp={"job_id": "job_9", "status": "downloading"},
            status_resp={"job_id": "job_9", "status": "completed", "downloaded_bytes": 100},
        )
        with patch.object(live_routes, "_lmstudio_download_client", return_value=fake):
            req = live_routes.LMStudioDownloadRequest(model="  org/model  ", quantization="Q4_K_M")
            self.assertEqual(live_routes.begin_lmstudio_download(req), {"job_id": "job_9", "status": "downloading"})
            self.assertEqual(live_routes.lmstudio_download_status("job_9"), {"job_id": "job_9", "status": "completed", "downloaded_bytes": 100})
        self.assertEqual(fake.calls, [("start", "org/model", "Q4_K_M"), ("status", "job_9")])

        with patch.object(live_routes, "_lmstudio_download_client", return_value=FakeClient(exc=ValueError("bad input"))):
            with self.assertRaises(HTTPException) as ctx_start:
                live_routes.begin_lmstudio_download(live_routes.LMStudioDownloadRequest(model="org/model"))
            self.assertEqual(ctx_start.exception.status_code, 400)
            with self.assertRaises(HTTPException) as ctx_status:
                live_routes.lmstudio_download_status("job_9")
            self.assertEqual(ctx_status.exception.status_code, 400)

        with patch.object(live_routes, "_lmstudio_download_client", return_value=FakeClient(exc=LMStudioDownloadError("upstream down"))):
            with self.assertRaises(HTTPException) as ctx_start_err:
                live_routes.begin_lmstudio_download(live_routes.LMStudioDownloadRequest(model="org/model"))
            self.assertEqual(ctx_start_err.exception.status_code, 502)
            with self.assertRaises(HTTPException) as ctx_status_err:
                live_routes.lmstudio_download_status("job_9")
            self.assertEqual(ctx_status_err.exception.status_code, 502)

    def test_ollama_installed_locally_and_status_installed_flag(self):
        from pathlib import Path
        from unittest.mock import MagicMock, patch
        from backend.orchestrator.config import AppSettings
        from backend.orchestrator.runtimes.llm import OllamaAdapter

        with patch("backend.orchestrator.runtimes.llm.shutil.which", return_value="/usr/bin/ollama"):
            self.assertTrue(OllamaAdapter.installed_locally())
        with patch("backend.orchestrator.runtimes.llm.shutil.which", return_value=None), patch.object(Path, "is_file", return_value=True):
            self.assertTrue(OllamaAdapter.installed_locally())
        with patch("backend.orchestrator.runtimes.llm.shutil.which", return_value=None), patch.object(Path, "is_file", return_value=False):
            self.assertFalse(OllamaAdapter.installed_locally())

        adapter = OllamaAdapter()
        settings = AppSettings(ollama_base_url="http://127.0.0.1:11434")

        mock_resp = MagicMock()
        mock_resp.json.return_value = {"models": [{"name": "qwen3:4b"}]}
        mock_resp.raise_for_status.return_value = None
        mock_client = MagicMock()
        mock_client.__enter__.return_value = mock_client
        mock_client.__exit__.return_value = False
        mock_client.get.return_value = mock_resp

        with patch("backend.orchestrator.runtimes.llm.httpx.Client", return_value=mock_client), \
             patch.object(adapter, "_query_ps_with_client", return_value=[]), \
             patch.object(OllamaAdapter, "installed_locally", return_value=False):
            st_loopback = adapter.status(settings)
        self.assertTrue(st_loopback["reachable"])
        self.assertTrue(st_loopback["installed"])

        remote_settings = AppSettings(ollama_base_url="http://192.168.1.50:11434")
        with patch("backend.orchestrator.runtimes.llm.httpx.Client", return_value=mock_client), \
             patch.object(adapter, "_query_ps_with_client", return_value=[]), \
             patch.object(OllamaAdapter, "installed_locally", return_value=False):
            st_remote = adapter.status(remote_settings)
        self.assertTrue(st_remote["reachable"])
        self.assertFalse(st_remote["installed"])

        fail_client = MagicMock()
        fail_client.__enter__.return_value = fail_client
        fail_client.__exit__.return_value = False
        fail_client.get.side_effect = httpx.ConnectError("offline")

        with patch("backend.orchestrator.runtimes.llm.httpx.Client", return_value=fail_client), \
             patch.object(OllamaAdapter, "installed_locally", return_value=True):
            st_off_inst = adapter.status(settings)
        self.assertFalse(st_off_inst["reachable"])
        self.assertTrue(st_off_inst["installed"])

        with patch("backend.orchestrator.runtimes.llm.httpx.Client", return_value=fail_client), \
             patch.object(OllamaAdapter, "installed_locally", return_value=False):
            st_off_missing = adapter.status(settings)
        self.assertFalse(st_off_missing["reachable"])
        self.assertFalse(st_off_missing["installed"])
