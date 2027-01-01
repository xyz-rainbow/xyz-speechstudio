"""Unit tests for Phase 2 Block A Reader adapters, limits, DNS rebinding, IPv6/CGNAT, and SSRF protection."""

from __future__ import annotations

import io
import socket
import sys
from pathlib import Path

import pytest

from backend.orchestrator.reader_adapters import ReaderAdapterError, list_adapters
from backend.orchestrator.reader_adapters.fb2_adapter import Fb2Adapter
from backend.orchestrator.reader_adapters.rtf_adapter import RtfAdapter
from backend.orchestrator.reader_adapters.subtitle_adapter import SubtitleAdapter
from backend.orchestrator.reader_adapters.url_adapter import fetch_url_document, validate_public_url
from backend.orchestrator.reader_store import MAX_IMPORT_FILE_BYTES, MAX_IMPORT_TEXT_BYTES, ReaderPayloadTooLargeError, ReaderStore


class _FakeResponse:
    def __init__(self, body: bytes, *, status: int = 200, headers: dict[str, str] | None = None) -> None:
        self._buf = io.BytesIO(body)
        self.status = status
        self.headers = headers or {"Content-Type": "text/html; charset=utf-8"}

    def read(self, n: int = -1) -> bytes:
        return self._buf.read(n)

    def __enter__(self):
        return self

    def __exit__(self, *args) -> None:
        return None


class _FakeOpener:
    def __init__(self, responses: list[_FakeResponse]) -> None:
        self._responses = list(responses)
        self.seen_urls: list[str] = []
        self.pinned_ips: list[str] = []

    def factory(self, pinned_ip: str):
        self.pinned_ips.append(pinned_ip)
        return self

    def open(self, req, timeout: float = 10.0):
        self.seen_urls.append(req.full_url)
        return self._responses.pop(0)


def _public_resolver(host: str, port: int, type=socket.SOCK_STREAM):
    if host in {"127.0.0.1", "localhost"}:
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", port))]
    if host == "cgnat.example":
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("100.64.0.10", port))]
    if host == "ipv6-local.example":
        return [(socket.AF_INET6, socket.SOCK_STREAM, 6, "", ("::1", port, 0, 0))]
    if host == "hop2.example":
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.35", port))]
    return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", port))]


def test_list_adapters_includes_phase2() -> None:
    names = {item["name"] for item in list_adapters()}
    assert {"fb2-xml", "rtf-text", "subtitle-text", "url-article"}.issubset(names)


def test_fb2_adapter_parses_sections_and_rejects_entities(tmp_path: Path) -> None:
    fb2 = tmp_path / "book.fb2"
    fb2.write_text(
        """<?xml version="1.0" encoding="utf-8"?>
        <FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0">
          <description><title-info><book-title>FB2 Sample</book-title></title-info></description>
          <body>
            <section><title><p>Chapter One</p></title><p>First line of FB2.</p></section>
            <section><title><p>Chapter Two</p></title><p>Second line of FB2.</p></section>
          </body>
        </FictionBook>""",
        encoding="utf-8",
    )
    title, chapters = Fb2Adapter().parse_file(fb2)
    assert title == "FB2 Sample"
    assert [c.title for c in chapters] == ["Chapter One", "Chapter Two"]

    evil = tmp_path / "evil.fb2"
    evil.write_text('<!DOCTYPE x [<!ENTITY a "boom">]><FictionBook><body/></FictionBook>', encoding="utf-8")
    with pytest.raises(ReaderAdapterError):
        Fb2Adapter().parse_file(evil)


def test_rtf_adapter_fallback_without_striprtf(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setitem(sys.modules, "striprtf", None)
    monkeypatch.setitem(sys.modules, "striprtf.striprtf", None)
    rtf = tmp_path / "note.rtf"
    rtf.write_text(r"{\rtf1\ansi{\fonttbl{\f0 Arial;}}Hello \b world\b0!\par Second paragraph.}", encoding="utf-8")
    _, chapters = RtfAdapter().parse_file(rtf)
    joined = " ".join(chapters[0].chunks)
    assert "Hello" in joined and "Second paragraph" in joined

    bad = tmp_path / "bad.rtf"
    bad.write_text("Not an RTF file", encoding="utf-8")
    with pytest.raises(ReaderAdapterError):
        RtfAdapter().parse_file(bad)


def test_subtitle_adapter_parses_srt_and_vtt(tmp_path: Path) -> None:
    srt = tmp_path / "talk.srt"
    srt.write_text("1\n00:00:01,000 --> 00:00:03,000\n<i>Hello</i> everyone.\n\n2\n00:00:04,000 --> 00:00:06,000\nWelcome back.\n", encoding="utf-8")
    _, srt_chapters = SubtitleAdapter().parse_file(srt)
    assert "Hello everyone." in srt_chapters[0].chunks[0]
    assert "-->" not in srt_chapters[0].chunks[0]

    vtt = tmp_path / "clip.vtt"
    vtt.write_text("WEBVTT\n\nNOTE ignore me\n\n00:01.000 --> 00:02.000\nClean caption line.\n", encoding="utf-8")
    _, vtt_chapters = SubtitleAdapter().parse_file(vtt)
    assert "Clean caption line." in vtt_chapters[0].chunks[0]
    assert "ignore me" not in vtt_chapters[0].chunks[0]


@pytest.mark.parametrize(
    "bad_url",
    [
        "file:///etc/passwd",
        "ftp://example.com/a.html",
        "http://localhost/admin",
        "http://127.0.0.1:8080/status",
        "http://192.168.1.5/internal",
        "http://169.254.169.254/latest/meta-data",
        "http://100.64.0.1/cgnat",
        "http://100.127.255.254/cgnat",
        "http://[::1]/loopback",
        "http://[fc00::1]/ula",
        "http://[fe80::1%25eth0]/linklocal",
        "http://[::ffff:127.0.0.1]/mapped",
        "http://cgnat.example/resolved",
        "http://ipv6-local.example/resolved",
    ],
)
def test_validate_public_url_blocks_ssrf_ipv6_and_cgnat(bad_url: str) -> None:
    with pytest.raises(ReaderAdapterError):
        validate_public_url(bad_url, resolver=_public_resolver)


def test_url_adapter_pins_validated_ip_against_dns_rebinding() -> None:
    calls = 0

    def rebinding_resolver(host: str, port: int, type=socket.SOCK_STREAM):
        nonlocal calls
        calls += 1
        # First lookup returns public IP; a hypothetical second lookup would rebind to loopback.
        ip = "93.184.216.34" if calls == 1 else "127.0.0.1"
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, port))]

    opener = _FakeOpener([
        _FakeResponse(b"<html><head><title>Pinned</title></head><body><p>Safe text.</p></body></html>"),
    ])
    title, chapters, _ = fetch_url_document(
        "https://rebind.example/page",
        resolver=rebinding_resolver,
        opener_factory=opener.factory,  # type: ignore[arg-type]
    )
    assert title == "Pinned"
    assert calls == 1
    assert opener.pinned_ips == ["93.184.216.34"]
    assert "Safe text." in chapters[0].chunks[0]


@pytest.mark.parametrize(
    "redirect_target",
    [
        "http://127.0.0.1/secret",
        "http://[::1]/secret",
        "http://100.64.0.10/secret",
        "http://cgnat.example/secret",
        "file:///etc/passwd",
    ],
)
def test_url_adapter_blocks_ssrf_after_redirect(redirect_target: str) -> None:
    opener = _FakeOpener([
        _FakeResponse(b"", status=302, headers={"Location": redirect_target}),
    ])
    with pytest.raises(ReaderAdapterError):
        fetch_url_document(
            "https://example.com/start",
            resolver=_public_resolver,
            opener_factory=opener.factory,  # type: ignore[arg-type]
        )
    assert opener.seen_urls == ["https://example.com/start"]


def test_url_adapter_enforces_streaming_size_mime_and_redirects() -> None:
    big_opener = _FakeOpener([
        _FakeResponse(b"<html><body><p>" + (b"a" * 2048) + b"</p></body></html>"),
    ])
    with pytest.raises(ReaderAdapterError, match="limit"):
        fetch_url_document(
            "https://example.com/big",
            max_bytes=512,
            resolver=_public_resolver,
            opener_factory=big_opener.factory,  # type: ignore[arg-type]
        )

    pdf_opener = _FakeOpener([
        _FakeResponse(b"%PDF-1.4", headers={"Content-Type": "application/pdf"}),
    ])
    with pytest.raises(ReaderAdapterError, match="content type"):
        fetch_url_document(
            "https://example.com/file",
            resolver=_public_resolver,
            opener_factory=pdf_opener.factory,  # type: ignore[arg-type]
        )

    loop_opener = _FakeOpener([
        _FakeResponse(b"", status=302, headers={"Location": "https://example.com/hop1"}),
        _FakeResponse(b"", status=302, headers={"Location": "https://example.com/hop2"}),
    ])
    with pytest.raises(ReaderAdapterError, match="Too many redirects"):
        fetch_url_document(
            "https://example.com/start",
            max_redirects=1,
            resolver=_public_resolver,
            opener_factory=loop_opener.factory,  # type: ignore[arg-type]
        )

    ok_opener = _FakeOpener([
        _FakeResponse(b"", status=301, headers={"Location": "https://hop2.example/article"}),
        _FakeResponse(b"<html><head><title>Safe Article</title></head><body><h1>Intro</h1><p>Readable body.</p></body></html>"),
    ])
    title, chapters, final_url = fetch_url_document(
        "https://example.com/old",
        resolver=_public_resolver,
        opener_factory=ok_opener.factory,  # type: ignore[arg-type]
    )
    assert title == "Safe Article"
    assert final_url == "https://hop2.example/article"
    assert ok_opener.pinned_ips == ["93.184.216.34", "93.184.216.35"]
    assert "Readable body." in chapters[0].chunks[0]


def test_store_rejects_oversize_file_and_text(tmp_path: Path) -> None:
    store = ReaderStore(tmp_path / "reader")
    huge_text = "x" * (MAX_IMPORT_TEXT_BYTES + 10)
    with pytest.raises(ReaderPayloadTooLargeError):
        store.import_text(huge_text, title="Too big")

    huge_file = tmp_path / "huge.txt"
    with huge_file.open("wb") as fp:
        fp.seek(MAX_IMPORT_FILE_BYTES)
        fp.write(b"a")
    with pytest.raises(ReaderPayloadTooLargeError):
        store.import_file(huge_file)
