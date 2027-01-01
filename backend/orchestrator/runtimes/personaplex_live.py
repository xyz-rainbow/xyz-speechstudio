"""Explicit, loopback-only NVIDIA PersonaPlex transport. No model management."""
import asyncio
from contextlib import asynccontextmanager
import re
from urllib.parse import urlencode, urlsplit, urlunsplit

SAMPLE_RATE = 24000
MAX_PCM_BYTES = SAMPLE_RATE * 2
MAX_PACKET = 65536


def endpoint(base, voice_prompt, text_prompt=""):
    u = urlsplit(base)
    if (u.scheme not in ("ws", "wss") or u.hostname not in ("127.0.0.1", "::1")
            or u.username is not None or u.password is not None or u.port is None
            or u.path not in ("", "/") or u.query or u.fragment):
        raise ValueError("PersonaPlex requires an explicit loopback WebSocket origin and port.")
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,79}\.(?:pt|wav)", voice_prompt):
        raise ValueError("Choose a server-side PersonaPlex voice filename.")
    if not isinstance(text_prompt, str) or len(text_prompt) > 2000:
        raise ValueError("PersonaPlex persona prompt is too long.")
    return urlunsplit((u.scheme, u.netloc, "/api/chat",
                       urlencode({"voice_prompt": voice_prompt, "text_prompt": text_prompt}), ""))


class LocalOpusCodec:
    def __init__(self):
        try:
            import numpy as np
            import sphn
        except ImportError:
            raise RuntimeError("The optional local PersonaPlex Opus codec is not installed.") from None
        self.np = np
        self.writer = sphn.OpusStreamWriter(SAMPLE_RATE)
        self.reader = sphn.OpusStreamReader(SAMPLE_RATE)

    def encode(self, pcm):
        np = self.np
        self.writer.append_pcm(np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768)
        return bytes(self.writer.read_bytes())

    def decode(self, payload):
        np = self.np
        self.reader.append_bytes(payload)
        pcm = np.asarray(self.reader.read_pcm(), dtype=np.float32).reshape(-1)
        return (np.nan_to_num(pcm).clip(-1, 32767 / 32768) * 32768).astype("<i2").tobytes()


class PersonaPlexSession:
    def __init__(self, upstream, codec):
        self.upstream = upstream
        self.codec = codec
        self.ready = False

    async def handshake(self, timeout=45):
        packet = await asyncio.wait_for(self.upstream.recv(), timeout)
        if packet != b"\x00":
            raise RuntimeError("PersonaPlex did not send the expected handshake.")
        self.ready = True

    async def send_pcm(self, pcm):
        if not self.ready:
            raise RuntimeError("PersonaPlex handshake is not complete.")
        if not isinstance(pcm, bytes) or not 0 < len(pcm) <= MAX_PCM_BYTES or len(pcm) % 2:
            raise ValueError("Expected bounded mono 24 kHz PCM16-LE bytes.")
        packet = self.codec.encode(pcm)
        if packet:
            if len(packet) >= MAX_PACKET:
                raise ValueError("PersonaPlex Opus frame exceeds the packet limit.")
            await self.upstream.send(b"\x01" + packet)

    async def events(self):
        if not self.ready:
            raise RuntimeError("PersonaPlex handshake is not complete.")
        async for packet in self.upstream:
            if not isinstance(packet, bytes) or not 1 < len(packet) <= MAX_PACKET:
                raise RuntimeError("Invalid PersonaPlex frame.")
            kind, payload = packet[0], packet[1:]
            if kind == 1:
                pcm = self.codec.decode(payload)
                if pcm:
                    yield {"type": "audio", "pcm": pcm}
            elif kind == 2:
                yield {"type": "text_delta", "text": payload.decode("utf-8", errors="strict")}
            else:
                raise RuntimeError("Unknown PersonaPlex frame type.")


@asynccontextmanager
async def connect_personaplex(base, voice_prompt, text_prompt=""):
    from websockets.asyncio.client import connect

    class NoRedirectConnect(connect):
        def process_redirect(self, exc):
            return exc

    target = endpoint(base, voice_prompt, text_prompt)
    codec = LocalOpusCodec()
    async with NoRedirectConnect(target, proxy=None, compression=None, open_timeout=5,
                                 close_timeout=2, max_size=MAX_PACKET, max_queue=8) as upstream:
        session = PersonaPlexSession(upstream, codec)
        await session.handshake()
        yield session
