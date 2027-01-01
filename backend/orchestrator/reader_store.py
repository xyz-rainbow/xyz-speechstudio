"""Local JSON persistence for Speech Studio Reader documents."""

from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from pathlib import Path
from threading import RLock

from .reader_adapters import (
    ReaderAdapterError,
    ReaderChapter,
    ReaderDocument,
    fetch_url_document,
    get_adapter_for_path,
    parse_plain_text,
)

MAX_IMPORT_FILE_BYTES = 25 * 1024 * 1024
MAX_IMPORT_TEXT_BYTES = 2 * 1024 * 1024


class ReaderPayloadTooLargeError(ReaderAdapterError):
    """Raised when an imported file or text payload exceeds configured limits."""


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class ReaderStore:
    def __init__(self, reader_dir: Path) -> None:
        self.reader_dir = reader_dir
        self.docs_dir = reader_dir / "docs"
        self.index_path = reader_dir / "library.json"
        self._lock = RLock()

    def _ensure_dirs(self) -> None:
        self.docs_dir.mkdir(parents=True, exist_ok=True)

    def _doc_path(self, doc_id: str) -> Path:
        safe = "".join(ch for ch in doc_id if ch.isalnum() or ch in ("-", "_"))
        if not safe:
            raise ValueError("Invalid document id")
        return self.docs_dir / f"{safe}.json"

    def _write_doc(self, doc: ReaderDocument) -> None:
        self._ensure_dirs()
        target = self._doc_path(doc.id)
        tmp = target.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(doc.to_dict(), ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(target)

    def _load_doc_raw(self, doc_id: str) -> ReaderDocument | None:
        path = self._doc_path(doc_id)
        if not path.is_file():
            return None
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return None
        chapters = [
            ReaderChapter(title=str(ch.get("title") or "Section"), chunks=[str(c) for c in ch.get("chunks") or []])
            for ch in data.get("chapters") or []
        ]
        return ReaderDocument(
            id=str(data["id"]),
            title=str(data.get("title") or "Untitled"),
            format=str(data.get("format") or "txt"),
            adapter=str(data.get("adapter") or "plain-text"),
            source=str(data.get("source") or "file"),
            chapters=chapters,
            created_at=str(data.get("created_at") or ""),
            original_path=str(data.get("original_path") or ""),
            last_chapter=int(data.get("last_chapter") or 0),
            last_chunk=int(data.get("last_chunk") or 0),
            last_char_offset=int(data.get("last_char_offset") or 0),
            bookmarks=list(data.get("bookmarks") or []),
        )

    def _rebuild_index(self) -> list[dict]:
        self._ensure_dirs()
        summaries: list[dict] = []
        for path in sorted(self.docs_dir.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True):
            doc = self._load_doc_raw(path.stem)
            if doc is not None:
                summaries.append(doc.to_summary())
        summaries.sort(key=lambda s: s.get("created_at", ""), reverse=True)
        tmp = self.index_path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(summaries, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(self.index_path)
        return summaries

    def list_documents(self) -> list[dict]:
        with self._lock:
            return self._rebuild_index()

    def get_document(self, doc_id: str) -> ReaderDocument | None:
        with self._lock:
            return self._load_doc_raw(doc_id)

    def import_file(self, path: Path, *, max_chunk_chars: int = 360) -> ReaderDocument:
        if not path.is_file():
            raise FileNotFoundError(f"File not found: {path}")
        if path.stat().st_size > MAX_IMPORT_FILE_BYTES:
            raise ReaderPayloadTooLargeError("File exceeds the 25 MB Reader import limit.")
        adapter = get_adapter_for_path(path)
        title, chapters = adapter.parse_file(path, max_chunk_chars=max_chunk_chars)
        if not chapters:
            raise ReaderAdapterError(f"No readable text found in '{path.name}'.")
        ext = path.suffix.lower().lstrip(".")
        fmt = "html" if ext == "htm" else ("md" if ext == "markdown" else ext)
        doc = ReaderDocument(
            id=f"doc-{uuid.uuid4().hex[:12]}",
            title=title,
            format=fmt,
            adapter=adapter.name,
            source="file",
            chapters=chapters,
            created_at=_now_iso(),
            original_path=str(path),
        )
        with self._lock:
            self._write_doc(doc)
            self._rebuild_index()
        return doc

    def import_text(
        self,
        text: str,
        *,
        title: str = "Pasted text",
        source: str = "paste",
        max_chunk_chars: int = 360,
    ) -> ReaderDocument:
        if len(text.encode("utf-8", errors="ignore")) > MAX_IMPORT_TEXT_BYTES:
            raise ReaderPayloadTooLargeError("Text payload exceeds the 2 MB Reader import limit.")
        clean_title = (title or "").strip() or "Pasted text"
        parsed_title, chapters = parse_plain_text(text, title=clean_title, max_chunk_chars=max_chunk_chars)
        if not chapters:
            raise ReaderAdapterError("Text is empty.")
        doc = ReaderDocument(
            id=f"doc-{uuid.uuid4().hex[:12]}",
            title=parsed_title,
            format="txt",
            adapter="quick-paste" if source == "paste" else source,
            source=source,
            chapters=chapters,
            created_at=_now_iso(),
        )
        with self._lock:
            self._write_doc(doc)
            self._rebuild_index()
        return doc

    def import_url(self, url: str, *, max_chunk_chars: int = 360) -> ReaderDocument:
        title, chapters, final_url = fetch_url_document(url, max_chunk_chars=max_chunk_chars)
        doc = ReaderDocument(
            id=f"doc-{uuid.uuid4().hex[:12]}",
            title=title,
            format="html",
            adapter="url-article",
            source="url",
            chapters=chapters,
            created_at=_now_iso(),
            original_path=final_url,
        )
        with self._lock:
            self._write_doc(doc)
            self._rebuild_index()
        return doc

    def update_progress(self, doc_id: str, *, chapter: int, chunk: int, char_offset: int) -> ReaderDocument | None:
        with self._lock:
            doc = self._load_doc_raw(doc_id)
            if doc is None:
                return None
            max_ch = max(0, len(doc.chapters) - 1)
            doc.last_chapter = max(0, min(max_ch, int(chapter)))
            max_ck = max(0, len(doc.chapters[doc.last_chapter].chunks) - 1) if doc.chapters else 0
            doc.last_chunk = max(0, min(max_ck, int(chunk)))
            max_off = len(doc.chapters[doc.last_chapter].chunks[doc.last_chunk]) if doc.chapters else 0
            doc.last_char_offset = max(0, min(max_off, int(char_offset)))
            self._write_doc(doc)
            self._rebuild_index()
            return doc

    def add_bookmark(
        self,
        doc_id: str,
        *,
        chapter: int,
        chunk: int,
        char_offset: int,
        note: str = "",
    ) -> tuple[ReaderDocument, dict] | None:
        with self._lock:
            doc = self._load_doc_raw(doc_id)
            if doc is None:
                return None
            for existing in doc.bookmarks:
                if existing.get("chapter") == chapter and existing.get("chunk") == chunk:
                    return doc, existing
            bm = {
                "id": f"bm-{uuid.uuid4().hex[:10]}",
                "chapter": int(chapter),
                "chunk": int(chunk),
                "char_offset": max(0, int(char_offset)),
                "note": note.strip(),
                "created_at": _now_iso(),
            }
            doc.bookmarks.append(bm)
            self._write_doc(doc)
            self._rebuild_index()
            return doc, bm

    def delete_bookmark(self, doc_id: str, bookmark_id: str) -> ReaderDocument | None:
        with self._lock:
            doc = self._load_doc_raw(doc_id)
            if doc is None:
                return None
            doc.bookmarks = [bm for bm in doc.bookmarks if bm.get("id") != bookmark_id]
            self._write_doc(doc)
            self._rebuild_index()
            return doc

    def delete_document(self, doc_id: str) -> bool:
        with self._lock:
            path = self._doc_path(doc_id)
            if not path.is_file():
                return False
            path.unlink()
            self._rebuild_index()
            return True
