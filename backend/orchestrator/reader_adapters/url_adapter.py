"""Safe HTTP(S) article URL adapter with DNS-rebinding IP pinning, IPv6/CGNAT SSRF blocking, and streaming byte cap."""

from __future__ import annotations

import http.client
import ipaddress
import socket
import ssl
import urllib.error
import urllib.parse
import urllib.request
from typing import Callable

from ..chunking import split_text_into_chunks
from .base import ReaderAdapterError, ReaderChapter
from .html_adapter import _ArticleExtractor

ALLOWED_SCHEMES = {"http", "https"}
ALLOWED_CONTENT_TYPES = {"text/html", "application/xhtml+xml"}
MAX_REDIRECTS = 3
MAX_DOWNLOAD_BYTES = 5 * 1024 * 1024
DEFAULT_TIMEOUT_S = 10.0

_CGNAT_NET = ipaddress.ip_network("100.64.0.0/10")


def _is_forbidden_ip(ip_text: str) -> bool:
    # Strip IPv6 zone ID (e.g. fe80::1%eth0) if present.
    clean = ip_text.split("%", 1)[0]
    ip = ipaddress.ip_address(clean)
    # Unwrap IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1 -> 127.0.0.1).
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    if isinstance(ip, ipaddress.IPv4Address) and ip in _CGNAT_NET:
        return True
    return (
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
    )


def resolve_and_validate_url(
    url: str,
    *,
    resolver: Callable[..., list[tuple]] = socket.getaddrinfo,
) -> tuple[urllib.parse.SplitResult, str]:
    """Validate URL scheme/host/IP and return ``(parsed_url, pinned_ip)``.

    Callers MUST connect directly to ``pinned_ip`` (preserving ``Host`` and TLS SNI)
    so the connection cannot suffer DNS rebinding between validation and connect.
    """
    parsed = urllib.parse.urlsplit((url or "").strip())
    if parsed.scheme.lower() not in ALLOWED_SCHEMES:
        raise ReaderAdapterError(f"Unsupported URL scheme '{parsed.scheme}'. Only http and https are allowed.")
    host = parsed.hostname
    if not host:
        raise ReaderAdapterError("URL must include a valid hostname.")
    if host.lower() in {"localhost", "localhost.localdomain"}:
        raise ReaderAdapterError("Localhost URLs are blocked for security.")

    # Direct IP literal check before DNS
    try:
        ipaddress.ip_address(host.split("%", 1)[0])
    except ValueError:
        pass
    else:
        if _is_forbidden_ip(host):
            raise ReaderAdapterError("Private, loopback, CGNAT, or IPv6 local IP addresses are blocked.")
        return parsed, host.split("%", 1)[0]

    port = parsed.port or (443 if parsed.scheme.lower() == "https" else 80)
    try:
        infos = resolver(host, port, type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise ReaderAdapterError(f"Could not resolve hostname '{host}': {exc}") from exc
    if not infos:
        raise ReaderAdapterError(f"Hostname '{host}' resolved to no addresses.")

    pinned_ip = ""
    for info in infos:
        addr = info[4][0]
        if _is_forbidden_ip(addr):
            raise ReaderAdapterError(f"URL resolves to a blocked private/loopback/CGNAT/local address ({addr}).")
        if not pinned_ip:
            pinned_ip = addr.split("%", 1)[0]
    return parsed, pinned_ip


def validate_public_url(
    url: str,
    *,
    resolver: Callable[..., list[tuple]] = socket.getaddrinfo,
) -> urllib.parse.SplitResult:
    parsed, _ = resolve_and_validate_url(url, resolver=resolver)
    return parsed


class _PinnedHTTPConnection(http.client.HTTPConnection):
    def __init__(self, host: str, port: int | None = None, *, pinned_ip: str, timeout: float = DEFAULT_TIMEOUT_S) -> None:
        super().__init__(host, port=port, timeout=timeout)
        self._pinned_ip = pinned_ip

    def connect(self) -> None:
        self.sock = socket.create_connection((self._pinned_ip, self.port), self.timeout, self.source_address)


class _PinnedHTTPSConnection(http.client.HTTPSConnection):
    def __init__(
        self,
        host: str,
        port: int | None = None,
        *,
        pinned_ip: str,
        timeout: float = DEFAULT_TIMEOUT_S,
        context: ssl.SSLContext | None = None,
    ) -> None:
        super().__init__(host, port=port, timeout=timeout, context=context or ssl.create_default_context())
        self._pinned_ip = pinned_ip

    def connect(self) -> None:
        raw_sock = socket.create_connection((self._pinned_ip, self.port), self.timeout, self.source_address)
        # Preserve original hostname for TLS SNI + certificate verification.
        self.sock = self._context.wrap_socket(raw_sock, server_hostname=self.host)


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _build_pinned_opener(pinned_ip: str) -> urllib.request.OpenerDirector:
    class _PinnedHTTPHandler(urllib.request.HTTPHandler):
        def http_open(self, req):
            return self.do_open(
                lambda host, port=None, **kw: _PinnedHTTPConnection(host, port=port, pinned_ip=pinned_ip, **kw),
                req,
            )

    class _PinnedHTTPSHandler(urllib.request.HTTPSHandler):
        def https_open(self, req):
            return self.do_open(
                lambda host, port=None, **kw: _PinnedHTTPSConnection(host, port=port, pinned_ip=pinned_ip, **kw),
                req,
            )

    return urllib.request.build_opener(_PinnedHTTPHandler(), _PinnedHTTPSHandler(), _NoRedirectHandler())


def _read_limited(response, max_bytes: int) -> bytes:
    chunks: list[bytes] = []
    total = 0
    while True:
        block = response.read(65_536)
        if not block:
            break
        total += len(block)
        if total > max_bytes:
            raise ReaderAdapterError(f"Downloaded page exceeds the {max_bytes // (1024 * 1024)} MB limit.")
        chunks.append(block)
    return b"".join(chunks)


def fetch_url_document(
    url: str,
    *,
    max_chunk_chars: int = 360,
    max_bytes: int = MAX_DOWNLOAD_BYTES,
    timeout_s: float = DEFAULT_TIMEOUT_S,
    max_redirects: int = MAX_REDIRECTS,
    resolver: Callable[..., list[tuple]] = socket.getaddrinfo,
    opener_factory: Callable[[str], urllib.request.OpenerDirector] | None = None,
) -> tuple[str, list[ReaderChapter], str]:
    current_url = url.strip()

    for hop in range(max_redirects + 1):
        parsed, pinned_ip = resolve_and_validate_url(current_url, resolver=resolver)
        # Connect strictly to the validated IP (prevents DNS rebinding on connect).
        opener = opener_factory(pinned_ip) if opener_factory else _build_pinned_opener(pinned_ip)
        req = urllib.request.Request(
            current_url,
            headers={
                "Host": parsed.netloc,
                "User-Agent": "SpeechStudio-Reader/1.0 (+local)",
            },
            method="GET",
        )
        try:
            with opener.open(req, timeout=timeout_s) as resp:
                status = getattr(resp, "status", 200)
                if 300 <= status < 400:
                    location = resp.headers.get("Location")
                    if not location:
                        raise ReaderAdapterError("Redirect response missing Location header.")
                    if hop >= max_redirects:
                        raise ReaderAdapterError(f"Too many redirects (max {max_redirects}).")
                    current_url = urllib.parse.urljoin(current_url, location)
                    continue

                content_type_header = (resp.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
                if content_type_header and content_type_header not in ALLOWED_CONTENT_TYPES:
                    raise ReaderAdapterError(
                        f"Unsupported content type '{content_type_header}'. Only HTML pages are supported."
                    )

                content_len = resp.headers.get("Content-Length")
                if content_len and content_len.isdigit() and int(content_len) > max_bytes:
                    raise ReaderAdapterError(f"Content-Length exceeds the {max_bytes // (1024 * 1024)} MB limit.")

                body = _read_limited(resp, max_bytes)
                raw_html = body.decode("utf-8", errors="replace")
                extractor = _ArticleExtractor()
                extractor.feed(raw_html)
                sections = extractor.finalize()
                fallback_title = parsed.hostname or "Web article"
                title = extractor.page_title.strip() or fallback_title
                chapters: list[ReaderChapter] = []
                for heading, lines in sections:
                    chunks = split_text_into_chunks("\n\n".join(lines), max_chars=max_chunk_chars)
                    if chunks:
                        chapters.append(ReaderChapter(title=heading or title, chunks=chunks))
                if not chapters:
                    raise ReaderAdapterError("No readable article text found at URL.")
                return title, chapters, current_url

        except urllib.error.HTTPError as exc:
            if 300 <= exc.code < 400:
                location = exc.headers.get("Location") if exc.headers else None
                if not location:
                    raise ReaderAdapterError("Redirect response missing Location header.") from exc
                if hop >= max_redirects:
                    raise ReaderAdapterError(f"Too many redirects (max {max_redirects}).") from exc
                current_url = urllib.parse.urljoin(current_url, location)
                continue
            raise ReaderAdapterError(f"HTTP error {exc.code} fetching URL.") from exc
        except TimeoutError as exc:
            raise ReaderAdapterError(f"Timed out fetching URL after {timeout_s:.0f}s.") from exc
        except urllib.error.URLError as exc:
            if isinstance(exc.reason, TimeoutError):
                raise ReaderAdapterError(f"Timed out fetching URL after {timeout_s:.0f}s.") from exc
            raise ReaderAdapterError(f"Failed to fetch URL: {exc.reason}") from exc

    raise ReaderAdapterError(f"Too many redirects (max {max_redirects}).")
