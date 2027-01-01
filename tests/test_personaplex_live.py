import unittest
from unittest.mock import AsyncMock
from backend.orchestrator.runtimes.personaplex_live import (
    MAX_PACKET, MAX_PCM_BYTES, PersonaPlexSession, endpoint,
)


class FakeSocket:
    def __init__(self, handshake=b"\x00"):
        self.recv = AsyncMock(return_value=handshake)
        self.send = AsyncMock()

    async def __aiter__(self):
        yield b"\x01opus"
        yield b"\x02hola"


class FakeCodec:
    def encode(self, pcm):
        assert pcm == b"\x00\x01"
        return b"encoded"

    def decode(self, packet):
        assert packet == b"opus"
        return b"\x42\x01"


class PersonaPlexTests(unittest.IsolatedAsyncioTestCase):
    def test_endpoint_requires_literal_loopback_and_voice_basename(self):
        self.assertEqual(endpoint("ws://127.0.0.1:8998", "NATF0.pt", "a&b"),
                         "ws://127.0.0.1:8998/api/chat?voice_prompt=NATF0.pt&text_prompt=a%26b")
        for invalid in ("ws://localhost:8998", "ws://192.168.1.1:8998",
                        "ws://127.0.0.1:8998/x", "wss://user@127.0.0.1:9"):
            with self.assertRaises(ValueError):
                endpoint(invalid, "NATF0.pt")
        with self.assertRaises(ValueError):
            endpoint("ws://127.0.0.1:8998", "../voice.pt")

    async def test_handshake_and_framing(self):
        socket = FakeSocket()
        session = PersonaPlexSession(socket, FakeCodec())
        with self.assertRaises(RuntimeError):
            await session.send_pcm(b"\0\0")
        await session.handshake()
        with self.assertRaises(ValueError):
            await session.send_pcm(b"\0")
        await session.send_pcm(b"\x00\x01")
        socket.send.assert_awaited_once_with(b"\x01encoded")
        self.assertEqual([event async for event in session.events()],
                         [{"type": "audio", "pcm": b"\x42\x01"}, {"type": "text_delta", "text": "hola"}])

    async def test_wrong_handshake(self):
        with self.assertRaises(RuntimeError):
            await PersonaPlexSession(FakeSocket(b"\x01early"), FakeCodec()).handshake()


    async def test_invalid_pcm_does_not_send(self):
        socket = FakeSocket()
        session = PersonaPlexSession(socket, FakeCodec())
        await session.handshake()
        for payload in (b"", b"odd", bytes(MAX_PCM_BYTES + 2), bytearray(2)):
            with self.subTest(payload_length=len(payload)):
                with self.assertRaises(ValueError):
                    await session.send_pcm(payload)
        socket.send.assert_not_awaited()

    async def test_invalid_server_frames(self):
        for invalid, expected in (
            ("not binary", RuntimeError),
            (b"", RuntimeError),
            (b"\x01", RuntimeError),
            (b"\x03unknown", RuntimeError),
            (b"\x02\xff", UnicodeDecodeError),
            (b"\x01" + bytes(MAX_PACKET), RuntimeError),
        ):
            with self.subTest(error=expected.__name__, length=len(invalid)):
                class InvalidSocket(FakeSocket):
                    async def __aiter__(self):
                        yield invalid
                session = PersonaPlexSession(InvalidSocket(), FakeCodec())
                await session.handshake()
                with self.assertRaises(expected):
                    _ = [event async for event in session.events()]
