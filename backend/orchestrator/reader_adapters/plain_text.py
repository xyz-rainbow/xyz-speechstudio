"""Plain text (.txt) and Markdown (.md) adapters for Reader."""

from __future__ import annotations

import re
from pathlib import Path

from ..chunking import split_text_into_chunks
from .base import ReaderChapter

_MD_HEADING = re.compile(r"^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$")
_MD_LINK = re.compile(r"\[([^\]]+)\]\([^)]+\)")
_MD_CODE_FENCE = re.compile(r"```[\s\S]*?```")
_MD_INLINE_FMT = re.compile(r"[`*_~]+")


def _read_text_with_fallback(path: Path) -> str:
    raw = path.read_bytes()
    for enc in ("utf-8-sig", "utf-8", "cp1252", "latin-1"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace")


def _clean_markdown(line: str) -> str:
    line = _MD_LINK.sub(r"\1", line)
    line = _MD_INLINE_FMT.sub("", line)
    line = re.sub(r"^\s*[-*+]\s+", "", line)
    line = re.sub(r"^\s*>\s*", "", line)
    return line.strip()


def parse_plain_text(text: str, *, title: str = "Document", max_chunk_chars: int = 360) -> tuple[str, list[ReaderChapter]]:
    chunks = split_text_into_chunks(text, max_chars=max_chunk_chars)
    return title, [ReaderChapter(title=title, chunks=chunks)] if chunks else []


class PlainTextAdapter:
    name = "plain-text"
    family = "documents"
    extensions = (".txt",)
    phase = 1

    def parse_file(self, path: Path, *, max_chunk_chars: int = 360) -> tuple[str, list[ReaderChapter]]:
        text = _read_text_with_fallback(path)
        title = path.stem.replace("_", " ").strip() or "Document"
        return parse_plain_text(text, title=title, max_chunk_chars=max_chunk_chars)


class MarkdownAdapter:
    name = "markdown"
    family = "documents"
    extensions = (".md", ".markdown")
    phase = 1

    def parse_file(self, path: Path, *, max_chunk_chars: int = 360) -> tuple[str, list[ReaderChapter]]:
        raw = _read_text_with_fallback(path)
        raw = _MD_CODE_FENCE.sub("", raw)
        title = path.stem.replace("_", " ").strip() or "Document"
        chapters: list[ReaderChapter] = []
        current_title = title
        buf: list[str] = []

        def flush() -> None:
            joined = "\n\n".join(line for line in buf if line.strip())
            buf.clear()
            chunks = split_text_into_chunks(joined, max_chars=max_chunk_chars)
            if chunks:
                chapters.append(ReaderChapter(title=current_title, chunks=chunks))

        for line in raw.splitlines():
            heading = _MD_HEADING.match(line)
            if heading:
                flush()
                heading_text = _clean_markdown(heading.group(2))
                if not chapters and not buf and len(heading.group(1)) == 1:
                    title = heading_text
                current_title = heading_text or current_title
            else:
                cleaned = _clean_markdown(line)
                if cleaned:
                    buf.append(cleaned)
                else:
                    buf.append("")
        flush()
        return title, chapters
