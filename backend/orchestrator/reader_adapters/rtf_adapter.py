"""RTF (.rtf) adapter with optional striprtf and stdlib fallback."""

from __future__ import annotations

import re
from pathlib import Path

from ..chunking import split_text_into_chunks
from .base import ReaderAdapterError, ReaderChapter
from .plain_text import _read_text_with_fallback

MAX_RTF_BYTES = 25 * 1024 * 1024

_RTF_DEST_RE = re.compile(
    r"\\(?:\*|fonttbl|colortbl|stylesheet|info|pict|object)[^{}]*\{[^{}]*\}",
    re.IGNORECASE,
)
_RTF_HEX_RE = re.compile(r"\\'([0-9a-fA-F]{2})")
_RTF_CTRL_RE = re.compile(r"\\[a-zA-Z]+-?\d* ?")


def _strip_rtf_fallback(raw: str) -> str:
    text = raw
    for _ in range(3):
        text = _RTF_DEST_RE.sub("", text)
    text = re.sub(r"\\(?:par|line)\b\s*", "\n\n", text)
    text = re.sub(r"\\tab\b\s*", " ", text)
    text = _RTF_HEX_RE.sub(lambda m: bytes([int(m.group(1), 16)]).decode("cp1252", errors="replace"), text)
    text = _RTF_CTRL_RE.sub("", text)
    text = text.replace("{", "").replace("}", "")
    return text.strip()


def _extract_rtf_text(raw: str) -> tuple[str, bool]:
    try:
        from striprtf.striprtf import rtf_to_text  # type: ignore[import-not-found]
        return rtf_to_text(raw), True
    except ImportError:
        return _strip_rtf_fallback(raw), False


class RtfAdapter:
    name = "rtf-text"
    family = "documents"
    extensions = (".rtf",)
    phase = 2

    def parse_file(self, path: Path, *, max_chunk_chars: int = 360) -> tuple[str, list[ReaderChapter]]:
        if path.stat().st_size > MAX_RTF_BYTES:
            raise ReaderAdapterError("RTF file exceeds the 25 MB limit.")
        raw = _read_text_with_fallback(path)
        if not raw.lstrip().startswith("{\\rtf"):
            raise ReaderAdapterError("File does not appear to be a valid RTF document.")
        extracted, _ = _extract_rtf_text(raw)
        title = path.stem.replace("_", " ").strip() or "RTF Document"
        chunks = split_text_into_chunks(extracted, max_chars=max_chunk_chars)
        return title, [ReaderChapter(title=title, chunks=chunks)] if chunks else []
