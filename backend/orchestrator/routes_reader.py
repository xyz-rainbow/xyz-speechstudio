"""FastAPI router for Speech Studio Reader (local document library, adapters, bookmarks)."""

from __future__ import annotations

from pathlib import Path
from typing import Callable

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from .reader_adapters import ReaderAdapterError, list_adapters
from .reader_cache import ReaderAudioCache
from .reader_store import ReaderPayloadTooLargeError, ReaderStore


class ImportRequest(BaseModel):
    path: str | None = None
    url: str | None = None
    text: str | None = None
    title: str = ""
    source: str = "file"
    max_chunk_chars: int = Field(default=360, ge=80, le=1200)


class ProgressRequest(BaseModel):
    chapter: int = Field(ge=0)
    chunk: int = Field(ge=0)
    char_offset: int = Field(default=0, ge=0)


class BookmarkRequest(BaseModel):
    chapter: int = Field(ge=0)
    chunk: int = Field(ge=0)
    char_offset: int = Field(default=0, ge=0)
    note: str = ""


def build_reader_router(get_store: Callable[[], ReaderStore]) -> APIRouter:
    router = APIRouter(prefix="/api/reader", tags=["reader"])

    @router.get("/adapters")
    async def api_reader_adapters() -> dict:
        return {"adapters": list_adapters()}

    @router.get("/documents")
    async def api_reader_list_documents() -> dict:
        return {"documents": get_store().list_documents()}

    @router.get("/documents/{doc_id}")
    async def api_reader_get_document(doc_id: str) -> dict:
        doc = get_store().get_document(doc_id)
        if doc is None:
            raise HTTPException(status_code=404, detail="Document not found")
        return doc.to_dict()

    @router.post("/import")
    async def api_reader_import(req: ImportRequest) -> dict:
        store = get_store()
        try:
            if req.path:
                doc = store.import_file(Path(req.path), max_chunk_chars=req.max_chunk_chars)
            elif req.url:
                doc = store.import_url(req.url, max_chunk_chars=req.max_chunk_chars)
            elif req.text is not None:
                doc = store.import_text(
                    req.text,
                    title=req.title,
                    source=req.source if req.source in ("paste", "transcriber", "synthesize") else "paste",
                    max_chunk_chars=req.max_chunk_chars,
                )
            else:
                raise HTTPException(status_code=400, detail="Either 'path', 'url', or 'text' is required")
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ReaderPayloadTooLargeError as exc:
            raise HTTPException(status_code=413, detail=str(exc)) from exc
        except ReaderAdapterError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        return doc.to_dict()

    @router.patch("/documents/{doc_id}/progress")
    async def api_reader_update_progress(doc_id: str, req: ProgressRequest) -> dict:
        doc = get_store().update_progress(doc_id, chapter=req.chapter, chunk=req.chunk, char_offset=req.char_offset)
        if doc is None:
            raise HTTPException(status_code=404, detail="Document not found")
        return doc.to_summary()

    @router.post("/documents/{doc_id}/bookmarks")
    async def api_reader_add_bookmark(doc_id: str, req: BookmarkRequest) -> dict:
        result = get_store().add_bookmark(
            doc_id,
            chapter=req.chapter,
            chunk=req.chunk,
            char_offset=req.char_offset,
            note=req.note,
        )
        if result is None:
            raise HTTPException(status_code=404, detail="Document not found")
        doc, bm = result
        return {"bookmark": bm, "bookmarks": doc.bookmarks}

    @router.delete("/documents/{doc_id}/bookmarks/{bookmark_id}")
    async def api_reader_delete_bookmark(doc_id: str, bookmark_id: str) -> dict:
        doc = get_store().delete_bookmark(doc_id, bookmark_id)
        if doc is None:
            raise HTTPException(status_code=404, detail="Document not found")
        return {"bookmarks": doc.bookmarks}

    @router.delete("/documents/{doc_id}")
    async def api_reader_delete_document(doc_id: str) -> dict:
        ok = get_store().delete_document(doc_id)
        if not ok:
            raise HTTPException(status_code=404, detail="Document not found")
        return {"deleted": True, "id": doc_id}

    @router.get("/cache")
    async def api_reader_cache_stats() -> dict:
        cache = ReaderAudioCache(get_store().reader_dir / "cache")
        return cache.stats()

    @router.delete("/cache")
    async def api_reader_cache_clear() -> dict:
        cache = ReaderAudioCache(get_store().reader_dir / "cache")
        return cache.clear()

    return router
