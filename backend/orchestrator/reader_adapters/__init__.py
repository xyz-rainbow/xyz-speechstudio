"""Registry of modular Reader document adapters."""

from __future__ import annotations

from pathlib import Path

from .base import ReaderAdapter, ReaderAdapterError, ReaderChapter, ReaderDocument
from .epub_adapter import EpubAdapter
from .html_adapter import HtmlAdapter
from .office_adapter import DocxAdapter, OdtAdapter
from .pdf_adapter import PdfAdapter
from .plain_text import MarkdownAdapter, PlainTextAdapter, parse_plain_text

_ADAPTERS: tuple[ReaderAdapter, ...] = (
    PlainTextAdapter(),
    MarkdownAdapter(),
    HtmlAdapter(),
    DocxAdapter(),
    OdtAdapter(),
    EpubAdapter(),
    PdfAdapter(),
)

_BY_EXT: dict[str, ReaderAdapter] = {
    ext.lower(): adapter
    for adapter in _ADAPTERS
    for ext in adapter.extensions
}


def get_adapter_for_path(path: Path) -> ReaderAdapter:
    adapter = _BY_EXT.get(path.suffix.lower())
    if adapter is None:
        supported = ", ".join(sorted(_BY_EXT.keys()))
        raise ReaderAdapterError(f"Unsupported file format '{path.suffix}'. Phase 1 supports: {supported}")
    return adapter


def list_adapters() -> list[dict]:
    items = []
    for adapter in _ADAPTERS:
        available = getattr(adapter, "available", True)
        items.append({
            "name": adapter.name,
            "family": adapter.family,
            "extensions": list(adapter.extensions),
            "phase": adapter.phase,
            "available": bool(available),
        })
    return items


__all__ = [
    "ReaderAdapter",
    "ReaderAdapterError",
    "ReaderChapter",
    "ReaderDocument",
    "get_adapter_for_path",
    "list_adapters",
    "parse_plain_text",
]
