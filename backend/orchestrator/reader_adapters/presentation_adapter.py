"""Presentation (.pptx, .odp) adapters using stdlib zipfile + XML (includes speaker notes)."""

from __future__ import annotations

import re
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

from ..chunking import split_text_into_chunks
from .base import ReaderAdapterError, ReaderChapter, check_zip_uncompressed_size, reject_xml_entities

MAX_UNCOMPRESSED_BYTES = 50 * 1024 * 1024

_A_NS = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
_TEXT_NS = "{urn:oasis:names:tc:opendocument:xmlns:text:1.0}"
_DRAW_NS = "{urn:oasis:names:tc:opendocument:xmlns:drawing:1.0}"
_PRES_NS = "{urn:oasis:names:tc:opendocument:xmlns:presentation:1.0}"
_SLIDE_NUM_RE = re.compile(r"(\d+)\.xml$")


def _check_zip_size(zf: zipfile.ZipFile) -> None:
    total = sum(info.file_size for info in zf.infolist())
    if total > MAX_UNCOMPRESSED_BYTES:
        raise ReaderAdapterError("Presentation archive exceeds the 50 MB uncompressed limit.")


def _extract_pptx_texts(xml_bytes: bytes) -> list[str]:
    reject_xml_entities(xml_bytes)
    root = ET.fromstring(xml_bytes)
    lines: list[str] = []
    for para in root.iter(f"{_A_NS}p"):
        text = "".join(t.text or "" for t in para.iter(f"{_A_NS}t")).strip()
        if text:
            lines.append(text)
    return lines


class PptxAdapter:
    name = "pptx-xml"
    family = "presentations"
    extensions = (".pptx",)
    phase = 3

    def parse_file(self, path: Path, *, max_chunk_chars: int = 360) -> tuple[str, list[ReaderChapter]]:
        title = path.stem.replace("_", " ").strip() or "Presentation"
        try:
            with zipfile.ZipFile(path, "r") as zf:
                check_zip_uncompressed_size(zf)
                names = zf.namelist()
                slides = [n for n in names if n.startswith("ppt/slides/slide") and n.endswith(".xml")]

                def slide_key(name: str) -> int:
                    m = _SLIDE_NUM_RE.search(name)
                    return int(m.group(1)) if m else 0

                slides.sort(key=slide_key)
                chapters: list[ReaderChapter] = []
                for slide_name in slides:
                    num = slide_key(slide_name) or len(chapters) + 1
                    lines = _extract_pptx_texts(zf.read(slide_name))
                    note_name = f"ppt/notesSlides/notesSlide{num}.xml"
                    if note_name in names:
                        notes = _extract_pptx_texts(zf.read(note_name))
                        notes = [n for n in notes if not n.isdigit()]
                        if notes:
                            lines.append("Notes: " + " ".join(notes))
                    if not lines:
                        continue
                    ch_title = f"Slide {num}: {lines[0][:60]}" if lines else f"Slide {num}"
                    chunks = split_text_into_chunks("\n\n".join(lines), max_chars=max_chunk_chars)
                    if chunks:
                        chapters.append(ReaderChapter(title=ch_title, chunks=chunks))
                return title, chapters
        except (zipfile.BadZipFile, KeyError, ET.ParseError) as exc:
            raise ReaderAdapterError(f"Invalid PPTX archive: {exc}") from exc


class OdpAdapter:
    name = "odp-xml"
    family = "presentations"
    extensions = (".odp",)
    phase = 3

    def parse_file(self, path: Path, *, max_chunk_chars: int = 360) -> tuple[str, list[ReaderChapter]]:
        title = path.stem.replace("_", " ").strip() or "Presentation"
        try:
            with zipfile.ZipFile(path, "r") as zf:
                check_zip_uncompressed_size(zf)
                xml_bytes = zf.read("content.xml")
        except (zipfile.BadZipFile, KeyError) as exc:
            raise ReaderAdapterError(f"Invalid ODP archive: {exc}") from exc

        reject_xml_entities(xml_bytes)
        root = ET.fromstring(xml_bytes)
        chapters: list[ReaderChapter] = []
        for idx, page in enumerate(root.iter(f"{_DRAW_NS}page"), start=1):
            lines: list[str] = []
            for elem in page.iter():
                if elem.tag == f"{_TEXT_NS}p":
                    text = "".join(elem.itertext()).strip()
                    if text:
                        lines.append(text)
                elif elem.tag == f"{_PRES_NS}notes":
                    notes_text = " ".join("".join(p.itertext()).strip() for p in elem.iter(f"{_TEXT_NS}p")).strip()
                    if notes_text:
                        lines.append(f"Notes: {notes_text}")
            if not lines:
                continue
            ch_title = f"Slide {idx}: {lines[0][:60]}"
            chunks = split_text_into_chunks("\n\n".join(lines), max_chars=max_chunk_chars)
            if chunks:
                chapters.append(ReaderChapter(title=ch_title, chunks=chunks))
        return title, chapters
