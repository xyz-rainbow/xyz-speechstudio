"""Subtitle (.srt, .vtt) adapter using Python stdlib."""

from __future__ import annotations

import re
from pathlib import Path

from ..chunking import split_text_into_chunks
from .base import ReaderChapter
from .plain_text import _read_text_with_fallback

_TIMESTAMP_RE = re.compile(r"\d{1,2}:\d{2}(?::\d{2})?[.,]\d{3}\s*-->\s*\d{1,2}:\d{2}(?::\d{2})?[.,]\d{3}")
_INDEX_RE = re.compile(r"^\d+$")
_TAG_RE = re.compile(r"<[^>]+>")


def _clean_cue_text(raw: str) -> str:
    return " ".join(_TAG_RE.sub("", raw).split()).strip()


def _parse_subtitle_lines(raw: str) -> list[str]:
    lines: list[str] = []
    skip_note = False
    for raw_line in raw.splitlines():
        stripped = raw_line.strip()
        if not stripped:
            skip_note = False
            continue
        if skip_note:
            continue
        if stripped.upper().startswith("WEBVTT"):
            continue
        if stripped.upper().startswith(("NOTE", "STYLE", "REGION")):
            skip_note = True
            continue
        if _INDEX_RE.match(stripped) or _TIMESTAMP_RE.search(stripped):
            continue
        cleaned = _clean_cue_text(stripped)
        if cleaned:
            lines.append(cleaned)
    return lines


class SubtitleAdapter:
    name = "subtitle-text"
    family = "subtitles"
    extensions = (".srt", ".vtt")
    phase = 2

    def parse_file(self, path: Path, *, max_chunk_chars: int = 360) -> tuple[str, list[ReaderChapter]]:
        raw = _read_text_with_fallback(path)
        dialogue_lines = _parse_subtitle_lines(raw)
        title = path.stem.replace("_", " ").strip() or "Subtitles"
        joined = " ".join(dialogue_lines)
        chunks = split_text_into_chunks(joined, max_chars=max_chunk_chars)
        return title, [ReaderChapter(title=title, chunks=chunks)] if chunks else []
