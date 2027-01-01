"""EPUB adapter using stdlib zipfile + XML OPF spine."""

from __future__ import annotations

import posixpath
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

from ..chunking import split_text_into_chunks
from .base import ReaderAdapterError, ReaderChapter, check_zip_uncompressed_size, reject_xml_entities
from .html_adapter import _ArticleExtractor


def _strip_ns(tag: str) -> str:
    return tag.rsplit("}", 1)[-1].lower()


class EpubAdapter:
    name = "epub-spine"
    family = "ebooks"
    extensions = (".epub",)
    phase = 1

    def parse_file(self, path: Path, *, max_chunk_chars: int = 360) -> tuple[str, list[ReaderChapter]]:
        title = path.stem.replace("_", " ").strip() or "Book"
        try:
            with zipfile.ZipFile(path, "r") as zf:
                check_zip_uncompressed_size(zf)
                container_bytes = zf.read("META-INF/container.xml")
                reject_xml_entities(container_bytes)
                container = ET.fromstring(container_bytes)
                opf_path = ""
                for elem in container.iter():
                    if _strip_ns(elem.tag) == "rootfile":
                        opf_path = elem.attrib.get("full-path", "")
                        if opf_path:
                            break
                if not opf_path:
                    raise ReaderAdapterError("EPUB container.xml missing rootfile")
                opf_dir = posixpath.dirname(opf_path)
                opf_bytes = zf.read(opf_path)
                reject_xml_entities(opf_bytes)
                opf_root = ET.fromstring(opf_bytes)

                manifest: dict[str, str] = {}
                spine_ids: list[str] = []
                for elem in opf_root.iter():
                    local = _strip_ns(elem.tag)
                    if local == "title" and (elem.text or "").strip() and title == (path.stem.replace("_", " ").strip() or "Book"):
                        title = elem.text.strip()
                    elif local == "item":
                        item_id = elem.attrib.get("id", "")
                        href = elem.attrib.get("href", "")
                        media = elem.attrib.get("media-type", "")
                        if item_id and href and ("html" in media or href.lower().endswith((".xhtml", ".html", ".htm"))):
                            manifest[item_id] = posixpath.normpath(posixpath.join(opf_dir, href))
                    elif local == "itemref":
                        idref = elem.attrib.get("idref", "")
                        if idref:
                            spine_ids.append(idref)

                chapters: list[ReaderChapter] = []
                for idx, idref in enumerate(spine_ids, start=1):
                    href = manifest.get(idref)
                    if not href or href not in zf.namelist():
                        continue
                    raw = zf.read(href).decode("utf-8", errors="replace")
                    extractor = _ArticleExtractor()
                    extractor.feed(raw)
                    sections = extractor.finalize()
                    if not sections:
                        continue
                    ch_title = sections[0][0] or extractor.page_title.strip() or f"Chapter {idx}"
                    body_lines = [line for _, lines in sections for line in lines]
                    chunks = split_text_into_chunks("\n\n".join(body_lines), max_chars=max_chunk_chars)
                    if chunks:
                        chapters.append(ReaderChapter(title=ch_title, chunks=chunks))
                return title, chapters
        except (zipfile.BadZipFile, KeyError, ET.ParseError) as exc:
            raise ReaderAdapterError(f"Invalid EPUB archive: {exc}") from exc
