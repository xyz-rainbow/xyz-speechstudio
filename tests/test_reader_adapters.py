"""Unit tests for Phase 1 Reader modular adapters and local ReaderStore."""

from __future__ import annotations

import zipfile
from pathlib import Path

import pytest

from backend.orchestrator.reader_adapters import ReaderAdapterError, get_adapter_for_path, list_adapters
from backend.orchestrator.reader_store import ReaderStore


def _make_minimal_docx(path: Path) -> None:
    doc_xml = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body>
        <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Intro Chapter</w:t></w:r></w:p>
        <w:p><w:r><w:t>First paragraph inside DOCX.</w:t></w:r></w:p>
      </w:body>
    </w:document>"""
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("word/document.xml", doc_xml)


def _make_minimal_odt(path: Path) -> None:
    content_xml = """<?xml version="1.0" encoding="UTF-8"?>
    <office:document-content
      xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
      xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">
      <office:body><office:text>
        <text:h>Chapter One</text:h>
        <text:p>Hello from OpenDocument text.</text:p>
      </office:text></office:body>
    </office:document-content>"""
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("content.xml", content_xml)


def _make_minimal_epub(path: Path) -> None:
    container = """<?xml version="1.0"?>
    <container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
      <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
    </container>"""
    opf = """<?xml version="1.0" encoding="UTF-8"?>
    <package xmlns="http://www.idpf.org/2007/opf" version="2.0">
      <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Sample Book</dc:title></metadata>
      <manifest><item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest>
      <spine><itemref idref="ch1"/></spine>
    </package>"""
    ch1 = """<html><body><h1>Opening</h1><p>First EPUB sentence here.</p></body></html>"""
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("META-INF/container.xml", container)
        zf.writestr("OEBPS/content.opf", opf)
        zf.writestr("OEBPS/ch1.xhtml", ch1)


def test_list_adapters_covers_phase1_formats() -> None:
    exts = {ext for item in list_adapters() for ext in item["extensions"]}
    assert {".txt", ".md", ".html", ".htm", ".docx", ".odt", ".epub", ".pdf"}.issubset(exts)


def test_unsupported_extension_raises() -> None:
    with pytest.raises(ReaderAdapterError):
        get_adapter_for_path(Path("file.xyz"))


def test_store_imports_txt_md_html_docx_odt_epub_and_persists(tmp_path: Path) -> None:
    store = ReaderStore(tmp_path / "reader")

    txt = tmp_path / "notes.txt"
    txt.write_text("First paragraph.\n\nSecond paragraph.", encoding="utf-8")
    doc_txt = store.import_file(txt)
    assert doc_txt.format == "txt"
    assert doc_txt.chapters[0].chunks

    md = tmp_path / "guide.md"
    md.write_text("# Main Title\n\nIntro line.\n\n## Section Two\n\nMore **bold** text.", encoding="utf-8")
    doc_md = store.import_file(md)
    assert doc_md.format == "md"
    assert len(doc_md.chapters) == 2
    assert "bold" in doc_md.chapters[1].chunks[0]

    html = tmp_path / "page.html"
    html.write_text("<html><head><title>Web Art</title><script>bad()</script></head><body><h1>Head</h1><p>Clean body.</p></body></html>", encoding="utf-8")
    doc_html = store.import_file(html)
    assert doc_html.title == "Web Art"
    assert "bad()" not in " ".join(doc_html.chapters[0].chunks)

    docx = tmp_path / "spec.docx"
    _make_minimal_docx(docx)
    doc_docx = store.import_file(docx)
    assert doc_docx.chapters[0].title == "Intro Chapter"

    odt = tmp_path / "manual.odt"
    _make_minimal_odt(odt)
    doc_odt = store.import_file(odt)
    assert doc_odt.chapters[0].title == "Chapter One"

    epub = tmp_path / "book.epub"
    _make_minimal_epub(epub)
    doc_epub = store.import_file(epub)
    assert doc_epub.title == "Sample Book"
    assert doc_epub.chapters[0].title == "Opening"

    # Progress & bookmarks lifecycle
    updated = store.update_progress(doc_md.id, chapter=1, chunk=0, char_offset=4)
    assert updated is not None and updated.last_chapter == 1 and updated.last_char_offset == 4

    bm_res = store.add_bookmark(doc_md.id, chapter=1, chunk=0, char_offset=4, note="Key")
    assert bm_res is not None
    doc_after_bm, bm = bm_res
    assert len(doc_after_bm.bookmarks) == 1

    # Duplicate chunk bookmark is idempotent
    bm_res2 = store.add_bookmark(doc_md.id, chapter=1, chunk=0, char_offset=4)
    assert bm_res2 is not None and len(bm_res2[0].bookmarks) == 1

    doc_after_del = store.delete_bookmark(doc_md.id, bm["id"])
    assert doc_after_del is not None and doc_after_del.bookmarks == []

    assert store.delete_document(doc_txt.id) is True
    assert store.get_document(doc_txt.id) is None
