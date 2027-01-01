"""DOCX and ODT adapters using stdlib zipfile + xml.etree.ElementTree."""

from __future__ import annotations

import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

from ..chunking import split_text_into_chunks
from .base import ReaderAdapterError, ReaderChapter, check_zip_uncompressed_size, reject_xml_entities

_W_NS = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
_TEXT_NS = "{urn:oasis:names:tc:opendocument:xmlns:text:1.0}"


class DocxAdapter:
    name = "docx-xml"
    family = "documents"
    extensions = (".docx",)
    phase = 1

    def parse_file(self, path: Path, *, max_chunk_chars: int = 360) -> tuple[str, list[ReaderChapter]]:
        title = path.stem.replace("_", " ").strip() or "Document"
        try:
            with zipfile.ZipFile(path, "r") as zf:
                check_zip_uncompressed_size(zf)
                xml_bytes = zf.read("word/document.xml")
        except (zipfile.BadZipFile, KeyError) as exc:
            raise ReaderAdapterError(f"Invalid DOCX archive: {exc}") from exc

        reject_xml_entities(xml_bytes)
        root = ET.fromstring(xml_bytes)
        chapters: list[ReaderChapter] = []
        current_title = title
        buf: list[str] = []

        def flush() -> None:
            chunks = split_text_into_chunks("\n\n".join(buf), max_chars=max_chunk_chars)
            buf.clear()
            if chunks:
                chapters.append(ReaderChapter(title=current_title, chunks=chunks))

        for para in root.iter(f"{_W_NS}p"):
            text = "".join(t.text or "" for t in para.iter(f"{_W_NS}t")).strip()
            if not text:
                continue
            p_style = para.find(f"{_W_NS}pPr/{_W_NS}pStyle")
            style_val = (p_style.attrib.get(f"{_W_NS}val") if p_style is not None else "") or ""
            if style_val.lower().startswith(("heading", "title", "título", "titulo")):
                flush()
                current_title = text
            else:
                buf.append(text)
        flush()
        return title, chapters


class OdtAdapter:
    name = "odt-xml"
    family = "documents"
    extensions = (".odt",)
    phase = 1

    def parse_file(self, path: Path, *, max_chunk_chars: int = 360) -> tuple[str, list[ReaderChapter]]:
        title = path.stem.replace("_", " ").strip() or "Document"
        try:
            with zipfile.ZipFile(path, "r") as zf:
                check_zip_uncompressed_size(zf)
                xml_bytes = zf.read("content.xml")
        except (zipfile.BadZipFile, KeyError) as exc:
            raise ReaderAdapterError(f"Invalid ODT archive: {exc}") from exc

        reject_xml_entities(xml_bytes)
        root = ET.fromstring(xml_bytes)
        chapters: list[ReaderChapter] = []
        current_title = title
        buf: list[str] = []

        def flush() -> None:
            chunks = split_text_into_chunks("\n\n".join(buf), max_chars=max_chunk_chars)
            buf.clear()
            if chunks:
                chapters.append(ReaderChapter(title=current_title, chunks=chunks))

        for elem in root.iter():
            if elem.tag == f"{_TEXT_NS}h":
                heading = "".join(elem.itertext()).strip()
                if heading:
                    flush()
                    current_title = heading
            elif elem.tag == f"{_TEXT_NS}p":
                para = "".join(elem.itertext()).strip()
                if para:
                    buf.append(para)
        flush()
        return title, chapters
