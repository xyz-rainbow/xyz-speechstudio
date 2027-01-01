"""PDF text-layer adapter using optional pypdf."""

from __future__ import annotations

from pathlib import Path

from ..chunking import split_text_into_chunks
from .base import ReaderAdapterError, ReaderChapter


def _pypdf_available() -> bool:
    try:
        import pypdf  # noqa: F401
        return True
    except ImportError:
        return False


class PdfAdapter:
    name = "pdf-text"
    family = "documents"
    extensions = (".pdf",)
    phase = 1

    @property
    def available(self) -> bool:
        return _pypdf_available()

    def parse_file(self, path: Path, *, max_chunk_chars: int = 360) -> tuple[str, list[ReaderChapter]]:
        try:
            from pypdf import PdfReader
        except ImportError as exc:
            raise ReaderAdapterError("PDF support requires 'pypdf' installed in the runtime environment.") from exc

        reader = PdfReader(str(path))
        meta_title = getattr(reader.metadata, "title", None) if reader.metadata else None
        title = str(meta_title).strip() if meta_title else (path.stem.replace("_", " ").strip() or "PDF Document")
        chapters: list[ReaderChapter] = []
        for idx, page in enumerate(reader.pages, start=1):
            text = (page.extract_text() or "").strip()
            if not text:
                continue
            chunks = split_text_into_chunks(text, max_chars=max_chunk_chars)
            if chunks:
                chapters.append(ReaderChapter(title=f"Page {idx}", chunks=chunks))
        if not chapters:
            raise ReaderAdapterError("No selectable text layer found in PDF (scanned PDFs require OCR in a future phase).")
        return title, chapters
