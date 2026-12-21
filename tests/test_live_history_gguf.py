import io
import wave
from backend.orchestrator import live_history_gguf as history


def wav(sample):
    stream = io.BytesIO()
    with wave.open(stream, "wb") as writer:
        writer.setparams((1, 2, 8000, 0, "NONE", ""))
        writer.writeframes(sample * 8000)
    return stream.getvalue()


def test_history_explicit_cpu_only_gguf(monkeypatch, tmp_path):
    model = tmp_path / "synthetic.gguf"
    model.write_bytes(b"GGUF")
    monkeypatch.setattr(history.crispasr, "stt_backend_for_model", lambda model_id: "whisper")
    monkeypatch.setattr(history.crispasr, "is_available", lambda *, device: device == "cpu")
    clips = []
    def mock_stt(**kwargs):
        assert kwargs["model_file"] == model and kwargs["auto_download"] is False
        assert kwargs["device"] == "cpu" and kwargs["timeout_s"] == 12
        clips.append(kwargs["audio_path"])
        return {"text": "Sintético"}
    monkeypatch.setattr(history.crispasr, "transcribe_stt", mock_stt)
    res = history.transcribe_history_offline(wav(b"\1\0"), wav(b"\0\0"), tmp_path, model_file=model, model_id="synthetic")
    assert res == {"timing": "window", "durationSeconds": 1, "segments": [
        {"speaker": "user", "startSeconds": 0, "endSeconds": 1, "text": "Sintético"},
    ]}
    assert len(clips) == 1 and not clips[0].exists()

def test_history_route_rejects_remote_and_external(monkeypatch, tmp_path):
    from types import SimpleNamespace as Obj
    from fastapi import HTTPException, UploadFile
    from backend.orchestrator import live_routes
    import pytest

    def payload():
        return UploadFile(io.BytesIO(wav(b"\1\0"))), UploadFile(io.BytesIO(wav(b"\0\0")))

    req = Obj(client=Obj(host="192.0.2.1"))
    monkeypatch.setattr(live_routes, "load_settings", lambda: Obj(stt_source="endpoint"))
    with pytest.raises(HTTPException) as remote:
        live_routes.local_history_transcript(req, *payload())
    assert remote.value.status_code == 403
    req.client.host = "127.0.0.1"
    with pytest.raises(HTTPException) as external:
        live_routes.local_history_transcript(req, *payload())
    assert external.value.status_code == 409

    model = tmp_path / "synthetic.gguf"
    model.write_bytes(b"GGUF")
    monkeypatch.setattr(live_routes, "DEFAULT_TMP_DIR", tmp_path)
    monkeypatch.setattr(live_routes, "load_settings", lambda: Obj(stt_source="local", active_stt_model="model"))
    monkeypatch.setattr(live_routes, "resolved_models_dir", lambda _: tmp_path)
    monkeypatch.setattr(live_routes.downloader, "build_catalog", lambda _: [Obj(
        kind="stt", installed=True, runtime_supported=True, install_dir=str(tmp_path),
        id="model", installed_quant="Q4", engine="whisper", quants=[Obj(id="Q4", files=["synthetic.gguf"])],
    )])
    monkeypatch.setattr(history.crispasr, "stt_backend_for_model", lambda _: "whisper")
    monkeypatch.setattr(history.crispasr, "is_available", lambda *, device: device == "cpu")
    monkeypatch.setattr(history.crispasr, "transcribe_stt", lambda **kw: {"text": "Sintético"})
    assert live_routes.local_history_transcript(req, *payload())["segments"][0]["speaker"] == "user"

def test_history_multipart_cap_before_handler(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from backend.orchestrator import live_routes
    import pytest

    app = FastAPI()
    app.include_router(live_routes.router)
    client = TestClient(app, client=("127.0.0.1", 12345))
    monkeypatch.setattr(live_routes, "_HISTORY_MULTIPART_LIMIT", 120)
    monkeypatch.setattr(live_routes, "_history_model", lambda _: pytest.fail("Oversized body reached handler"))
    url = "/api/live/history/local-transcript"
    headers = {"Content-Type": "multipart/form-data; boundary=test"}
    asserted_size = client.post(url, headers={**headers, "Content-Length": "121"}, content=b"")
    assert asserted_size.status_code == 413, asserted_size.text
    # Generator produces a chunked request without Content-Length.
    def oversized():
        yield b'--test\r\nContent-Disposition: form-data; name="test"; filename="test"\r\n\r\n'
        yield b"0" * 120
    streamed = client.post(url, headers=headers, content=oversized())
    assert streamed.status_code == 413, streamed.text
