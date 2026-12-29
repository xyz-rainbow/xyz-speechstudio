"""Routes for temporary synthesis previews and TTS generation history."""

from __future__ import annotations

import re
from pathlib import Path

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse

from . import history
from .config import DEFAULT_TMP_DIR
from .schemas import SaveAsRequest

router = APIRouter()


@router.get("/api/tts/tmp/{filename}")
def get_tmp_wav(filename: str):
    if not re.fullmatch(r"preview_[a-f0-9]+\.wav", filename):
        raise HTTPException(status_code=400, detail="Invalid filename.")
    fp = DEFAULT_TMP_DIR / filename
    if not fp.exists():
        raise HTTPException(status_code=404, detail="Temporary audio expired.")
    return FileResponse(fp, media_type="audio/wav", filename=filename)


@router.get("/api/tts/history")
def get_history():
    return {"history": [r.model_dump() for r in history.list_history()]}


@router.get("/api/tts/history/{rec_id}/audio")
def get_history_audio(rec_id: str):
    rec = history.get_record(rec_id)
    if rec is None:
        raise HTTPException(status_code=404, detail="History record not found.")
    fp = Path(rec.saved_path) if rec.saved_path and Path(rec.saved_path).exists() else Path(rec.file_path)
    if not fp.exists():
        raise HTTPException(status_code=404, detail="Audio file missing on disk.")
    return FileResponse(fp, media_type="audio/wav", filename=fp.name)


@router.post("/api/tts/history/{rec_id}/save_as")
def save_history_as(rec_id: str, req: SaveAsRequest):
    updated = history.set_saved_path(rec_id, req.dest_path)
    if updated is None:
        raise HTTPException(status_code=404, detail="History record not found.")
    return {"record": updated.model_dump()}


@router.delete("/api/tts/history/{rec_id}")
def delete_history_item(rec_id: str):
    if not history.delete_record(rec_id):
        raise HTTPException(status_code=404, detail="History record not found.")
    return {"deleted": True, "id": rec_id}
