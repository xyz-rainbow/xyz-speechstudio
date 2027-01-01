"""HTML (.html, .htm) adapter using Python stdlib html.parser."""

from __future__ import annotations

from html.parser import HTMLParser
from pathlib import Path

from ..chunking import split_text_into_chunks
from .base import ReaderChapter
from .plain_text import _read_text_with_fallback

_SKIP_TAGS = {"script", "style", "noscript", "svg", "nav", "footer", "aside"}
_BLOCK_TAGS = {"p", "div", "li", "blockquote", "section", "article", "br", "tr"}
_HEADING_TAGS = {"h1", "h2", "h3", "h4"}


class _ArticleExtractor(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._skip_depth = 0
        self._in_title = False
        self._in_heading = False
        self.page_title = ""
        self.sections: list[tuple[str, list[str]]] = []
        self._current_heading = ""
        self._current_lines: list[str] = []
        self._buf: list[str] = []

    def _flush_buf(self) -> None:
        text = "".join(self._buf).strip()
        self._buf.clear()
        if text:
            self._current_lines.append(text)

    def _flush_section(self) -> None:
        self._flush_buf()
        if self._current_lines:
            self.sections.append((self._current_heading, list(self._current_lines)))
            self._current_lines.clear()

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        t = tag.lower()
        if t in _SKIP_TAGS:
            self._skip_depth += 1
            return
        if self._skip_depth:
            return
        if t == "title":
            self._in_title = True
        elif t in _HEADING_TAGS:
            self._flush_section()
            self._in_heading = True
        elif t in _BLOCK_TAGS:
            self._flush_buf()

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t in _SKIP_TAGS and self._skip_depth:
            self._skip_depth -= 1
            return
        if self._skip_depth:
            return
        if t == "title":
            self._in_title = False
        elif t in _HEADING_TAGS and self._in_heading:
            self._current_heading = "".join(self._buf).strip()
            self._buf.clear()
            self._in_heading = False
        elif t in _BLOCK_TAGS:
            self._flush_buf()

    def handle_data(self, data: str) -> None:
        if self._skip_depth:
            return
        if self._in_title:
            self.page_title += data
            return
        self._buf.append(data)

    def finalize(self) -> list[tuple[str, list[str]]]:
        self._flush_section()
        return self.sections


class HtmlAdapter:
    name = "html-readability"
    family = "web"
    extensions = (".html", ".htm")
    phase = 1

    def parse_file(self, path: Path, *, max_chunk_chars: int = 360) -> tuple[str, list[ReaderChapter]]:
        raw = _read_text_with_fallback(path)
        extractor = _ArticleExtractor()
        extractor.feed(raw)
        sections = extractor.finalize()
        title = extractor.page_title.strip() or path.stem.replace("_", " ").strip() or "Document"
        chapters: list[ReaderChapter] = []
        for heading, lines in sections:
            chunks = split_text_into_chunks("\n\n".join(lines), max_chars=max_chunk_chars)
            if chunks:
                chapters.append(ReaderChapter(title=heading or title, chunks=chunks))
        return title, chapters
