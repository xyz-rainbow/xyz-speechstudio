"""OpenBMB Demo gateway's audio-only full-duplex wire, not raw llama.cpp-omni.

https://github.com/OpenBMB/MiniCPM-o-Demo/blob/main/docs/en/api/duplex.md
The caller owns the loopback socket lifecycle and pacing. This module opens no
sockets, handles no camera, and has no provider or model download fallback.
"""
from __future__ import annotations

import asyncio
from base64 import b64decode, b64encode
from binascii import Error as Base64Error
from dataclasses import dataclass
import json
import struct
import math
from typing import Protocol
from urllib.parse import urlsplit
from uuid import uuid4

INPUT_RATE = 16_000
OUTPUT_RATE = 24_000
FRAME_BYTES = INPUT_RATE * 4
MAX_OUTPUT_BYTES = 8 * OUTPUT_RATE * 4
MAX_MESSAGE = 2 * MAX_OUTPUT_BYTES


class DuplexProtocolError(ValueError):
    pass


class DuplexSocket(Protocol):
    async def send(self, data: str) -> None: ...
    async def recv(self) -> str | bytes: ...


@dataclass(frozen=True)
class DuplexResult:
    listening: bool
    text: str
    pcm_f32le: bytes
    end_of_turn: bool


def audio_duplex_url(base: str) -> str:
    parts = urlsplit(base)
    if (parts.scheme not in ("ws", "wss", "http", "https")
            or parts.hostname not in ("127.0.0.1", "::1")
            or not parts.port or parts.username is not None or parts.password is not None
            or parts.path not in ("", "/") or parts.query or parts.fragment):
        raise ValueError("Expected an explicit loopback gateway origin and port")
    scheme = "wss" if parts.scheme in ("wss", "https") else "ws"
    return f"{scheme}://{parts.netloc}/ws/duplex/adx_{uuid4().hex}"


def _pcm_valid(data: bytes) -> bool:
    return all(math.isfinite(sample) and abs(sample) <= 1.0 for (sample,) in struct.iter_unpack("<f", data))


class MiniCPMAudioDuplex:
    """One connected OpenBMB audio-only gateway session, never a shared client."""

    def __init__(self, socket: DuplexSocket):
        self.socket = socket
        self.state = "new"

    async def _message(self) -> dict:
        raw = await self.socket.recv()
        if not isinstance(raw, str) or len(raw) > MAX_MESSAGE:
            raise DuplexProtocolError("Unexpected duplex message size or encoding")
        try:
            msg = json.loads(raw)
        except ValueError:
            raise DuplexProtocolError("Invalid duplex message") from None
        if not isinstance(msg, dict) or not isinstance(msg.get("type"), str):
            raise DuplexProtocolError("Invalid duplex message type")
        if msg["type"] in ("timeout", "error"):
            raise DuplexProtocolError("Audio duplex gateway ended or rejected the session")
        return msg

    async def prepare(self, system_prompt: str, *, timeout: float = 30) -> None:
        if self.state != "new" or not isinstance(system_prompt, str) or len(system_prompt) > 2000:
            raise DuplexProtocolError("Invalid preparation request")
        self.state = "preparing"
        try:
            async with asyncio.timeout(timeout):
                while True:
                    msg = await self._message()
                    if msg["type"] == "queue_done":
                        break
                    if msg["type"] not in ("queued", "queue_update"):
                        raise DuplexProtocolError("Unexpected duplex queue message")
                await self.socket.send(json.dumps({"type": "prepare", "prefix_system_prompt": system_prompt,
                                                  "config": {"generate_audio": True, "chunk_ms": 1000}}))
                if (await self._message())["type"] != "prepared":
                    raise DuplexProtocolError("Audio duplex gateway did not prepare")
            self.state = "ready"
        except BaseException:
            self.state = "closed"
            raise

    async def send_frame(self, pcm_f32le: bytes, *, muted: bool = False, timeout: float = 5) -> None:
        if self.state != "ready" or len(pcm_f32le) != FRAME_BYTES:
            raise DuplexProtocolError("Expected exactly one second of mono PCM float32")
        if muted:
            pcm_f32le = bytes(FRAME_BYTES)
        elif not _pcm_valid(pcm_f32le):
            raise DuplexProtocolError("Invalid input samples")
        # No camera fields, no skipped frame when muted.
        await asyncio.wait_for(self.socket.send(json.dumps({"type": "audio_chunk",
                               "audio": b64encode(pcm_f32le).decode("ascii")})), timeout)

    async def receive_result(self, *, timeout: float = 15) -> DuplexResult | None:
        if self.state not in ("ready", "stopping"):
            raise DuplexProtocolError("Session cannot receive")
        msg = await asyncio.wait_for(self._message(), timeout)
        if msg["type"] == "stopped":
            self.state = "closed"
            return None
        if msg["type"] != "result" or type(msg.get("is_listen")) is not bool:
            raise DuplexProtocolError("Unexpected audio duplex result")
        text, raw = msg.get("text") or "", msg.get("audio_data") or ""
        end = msg.get("end_of_turn", False)
        if not isinstance(text, str) or len(text) > 8192 or not isinstance(raw, str) or type(end) is not bool:
            raise DuplexProtocolError("Invalid audio duplex result")
        try:
            audio = b64decode(raw, validate=True)
        except Base64Error:
            raise DuplexProtocolError("Invalid duplex audio encoding") from None
        if len(audio) > MAX_OUTPUT_BYTES or len(audio) % 4 or not _pcm_valid(audio):
            raise DuplexProtocolError("Invalid duplex audio samples")
        if msg["is_listen"] and (text or audio):
            raise DuplexProtocolError("Listening message unexpectedly contains output")
        return DuplexResult(msg["is_listen"], text, audio, end)

    async def stop(self, *, timeout: float = 3) -> None:
        """Signal termination once. The reader still owns receiving the stopped ack."""
        if self.state != "ready":
            return
        self.state = "stopping"
        await asyncio.wait_for(self.socket.send('{"type":"stop"}'), timeout)
