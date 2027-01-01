"""FictionBook 2 (.fb2) DRM-free adapter using stdlib xml.etree.ElementTree."""

from __future__ import annotations

import xml.etree.ElementTree as ET
from pathlib import Path

from ..chunking import split_text_into_chunks
from .base import ReaderAdapterError, ReaderChapter
from .plain_text import _read_text_with_fallback

MAX_FB2_BYTES = 25 * 1024 * 1024


def _strip_ns(tag: str) -> str:
    return tag.rsplit("}", 1)[-1].lower()


def _reject_xml_entities(raw: str) -> None:
    upper = raw[:64_000].upper()
    if "<!ENTITY" in upper:
        raise ReaderAdapterError("FB2 file contains disallowed XML entity declarations.")


class Fb2Adapter:
    name = "fb2-xml"
    family = "ebooks"
    extensions = (".fb2",)
    phase = 2

    def parse_file(self, path: Path, *, max_chunk_chars: int = 360) -> tuple[str, list[ReaderChapter]]:
        if path.stat().st_size > MAX_FB2_BYTES:
            raise ReaderAdapterError("FB2 file exceeds the 25 MB limit.")
        raw = _read_text_with_fallback(path)
        _reject_xml_entities(raw)
        try:
            root = ET.fromstring(raw)
        except ET.ParseError as exc:
            raise ReaderAdapterError(f"Invalid FB2 XML: {exc}") from exc

        title = path.stem.replace("_", " ").strip() or "Book"
        for elem in root.iter():
            if _strip_ns(elem.tag) == "book-title":
                found = "".join(elem.itertext()).strip()
                if found:
                    title = found
                    break

        chapters: list[ReaderChapter] = []

        def collect_section(section: ET.Element, fallback_title: str) -> None:
            heading = ""
            lines: list[str] = []
            has_child_sections = False
            for child in list(section):
                local = _strip_ns(child.tag)
                if local == "title":
                    heading = " ".join("".join(child.itertext()).split()).strip()
                elif local == "p":
                    para = " ".join("".join(child.itertext()).split()).strip()
                    if para:
                        lines.append(para)
                elif local == "section":
                    has_child_sections = True
                    collect_section(child, heading or fallback_title)
            if lines:
                chunks = split_text_into_chunks("\n\n".join(lines), max_chars=max_chunk_chars)
                if chunks:
                    chapters.append(ReaderChapter(title=heading or fallback_title, chunks=chunks))
            elif not has_child_sections and heading:
                return

        body_found = False
        for elem in root:
            if _strip_ns(elem.tag) == "body":
                body_found = True
                for child in list(elem):
                    if _strip_ns(child.tag) == "section":
                        collect_section(child, title)
                    elif _strip_ns(child.tag) == "p":
                        para = " ".join("".join(child.itertext()).split()).strip()
                        if para:
                            chunks = split_text_into_chunks(para, max_chars=max_chunk_chars)
                            if chunks:
                                chapters.append(ReaderChapter(title=title, chunks=chunks))
        if not body_found:
            raise ReaderAdapterError("FB2 document does not contain a readable <body> element.")
        return title, chapters
