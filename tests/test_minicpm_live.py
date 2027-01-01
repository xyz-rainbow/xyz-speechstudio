import asyncio
import base64
import json
import struct

import pytest

from backend.orchestrator.runtimes.minicpm_live import (
    FRAME_BYTES, MiniCPMAudioDuplex, DuplexProtocolError, audio_duplex_url,
)


class Socket:
    def __init__(self, *messages):
        self.messages = iter(messages)
        self.sent = []
    async def send(self, raw):
        self.sent.append(json.loads(raw))
    async def recv(self):
        return json.dumps(next(self.messages))


def test_audio_only_duplex_and_muted_input():
    async def run():
        reply = struct.pack("<f", 0.25)
        ws = Socket({"type": "queue_done"}, {"type": "prepared"},
                    {"type": "result", "is_listen": False, "text": "test",
                     "audio_data": base64.b64encode(reply).decode(), "end_of_turn": True},
                    {"type": "stopped"})
        client = MiniCPMAudioDuplex(ws)
        await client.prepare("synthetic")
        await client.send_frame(struct.pack("<f", 0.5) * (FRAME_BYTES // 4), muted=True)
        assert ws.sent[0] == {
            "type": "prepare", "prefix_system_prompt": "synthetic",
            "config": {"generate_audio": True, "chunk_ms": 1000},
        }
        assert ws.sent[-1]["type"] == "audio_chunk"
        assert set(ws.sent[-1]) == {"type", "audio"}
        assert base64.b64decode(ws.sent[-1]["audio"]) == bytes(FRAME_BYTES)
        result = await client.receive_result()
        assert result.pcm_f32le == reply and result.end_of_turn
        await client.stop()
        await client.stop()
        assert ws.sent[-1] == {"type": "stop"} and len(ws.sent) == 3
        assert await client.receive_result() is None and client.state == "closed"
    asyncio.run(run())


def test_loopback_and_prepare_order():
    assert audio_duplex_url("https://127.0.0.1:8040").startswith("wss://127.0.0.1:8040/ws/duplex/adx_")
    for external in ("https://example.com:8040", "http://localhost:8040",
                     "http://127.0.0.1:8040/other", "http://user@127.0.0.1:8040"):
        with pytest.raises(ValueError):
            audio_duplex_url(external)

    async def run():
        ws = Socket({"type": "prepared"})
        with pytest.raises(DuplexProtocolError):
            await MiniCPMAudioDuplex(ws).prepare("synthetic")
        assert not ws.sent
    asyncio.run(run())


def test_invalid_input_is_not_sent_and_unmuted_frame_is_preserved():
    async def run():
        ws = Socket({"type": "queue_done"}, {"type": "prepared"})
        client = MiniCPMAudioDuplex(ws)
        with pytest.raises(DuplexProtocolError):
            await client.send_frame(bytes(FRAME_BYTES))
        await client.prepare("synthetic")
        for invalid in (b"", bytes(FRAME_BYTES - 4),
                        struct.pack("<f", float("nan")) * (FRAME_BYTES // 4),
                        struct.pack("<f", 1.01) * (FRAME_BYTES // 4)):
            with pytest.raises(DuplexProtocolError):
                await client.send_frame(invalid)
        assert len(ws.sent) == 1
        frame = struct.pack("<f", 0.125) * (FRAME_BYTES // 4)
        await client.send_frame(frame)
        assert ws.sent[-1] == {"type": "audio_chunk", "audio": base64.b64encode(frame).decode()}
    asyncio.run(run())


@pytest.mark.parametrize("message", [
    {"type": "error"},
    {"type": "result", "is_listen": True, "text": "unexpected"},
    {"type": "result", "is_listen": False, "audio_data": "!"},
    {"type": "result", "is_listen": False, "audio_data": "AA=="},
    {"type": "result", "is_listen": False, "audio_data":
     base64.b64encode(struct.pack("<f", float("inf"))).decode()},
])
def test_invalid_result_rejected(message):
    async def run():
        ws = Socket({"type": "queue_done"}, {"type": "prepared"}, message)
        client = MiniCPMAudioDuplex(ws)
        await client.prepare("synthetic")
        with pytest.raises(DuplexProtocolError):
            await client.receive_result()
    asyncio.run(run())
