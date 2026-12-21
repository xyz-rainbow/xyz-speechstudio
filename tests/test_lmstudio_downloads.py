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
