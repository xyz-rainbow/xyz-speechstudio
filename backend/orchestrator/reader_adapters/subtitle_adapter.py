"""Subtitle (.srt, .vtt, .ass, .ssa) adapter using Python stdlib."""

from __future__ import annotations

import re
from pathlib import Path

from ..chunking import split_text_into_chunks
from .base import ReaderChapter
from .plain_text import _read_text_with_fallback

_TIMESTAMP_RE = re.compile(r"\d{1,2}:\d{2}(?::\d{2})?[.,]\d{3}\s*-->\s*\d{1,2}:\d{2}(?::\d{2})?[.,]\d{3}")
_INDEX_RE = re.compile(r"^\d+$")
_TAG_RE = re.compile(r"<[^>]+>")
_ASS_OVERRIDE_RE = re.compile(r"\{[^}]*\}")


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


def _parse_ass_lines(raw: str) -> list[str]:
    lines: list[str] = []
    in_events = False
    text_col = 9
    for raw_line in raw.splitlines():
        stripped = raw_line.strip()
        if not stripped:
            continue
        if stripped.startswith("[") and stripped.endswith("]"):
            in_events = stripped.lower() == "[events]"
            continue
        if not in_events:
            continue
        if stripped.lower().startswith("format:"):
            cols = [c.strip().lower() for c in stripped.split(":", 1)[1].split(",")]
            if "text" in cols:
                text_col = cols.index("text")
            continue
        if stripped.lower().startswith("dialogue:"):
            payload = stripped.split(":", 1)[1]
            parts = payload.split(",", text_col)
            if len(parts) <= text_col:
                continue
            dialogue = parts[text_col]
            dialogue = _ASS_OVERRIDE_RE.sub("", dialogue)
            dialogue = dialogue.replace("\\N", " ").replace("\\n", " ").replace("\\h", " ")
            cleaned = " ".join(dialogue.split()).strip()
            if cleaned:
                lines.append(cleaned)
    return lines


class SubtitleAdapter:
    name = "subtitle-text"
    family = "subtitles"
    extensions = (".srt", ".vtt", ".ass", ".ssa")
    phase = 2

    def parse_file(self, path: Path, *, max_chunk_chars: int = 360) -> tuple[str, list[ReaderChapter]]:
        raw = _read_text_with_fallback(path)
        ext = path.suffix.lower()
        dialogue_lines = _parse_ass_lines(raw) if ext in {".ass", ".ssa"} else _parse_subtitle_lines(raw)
        title = path.stem.replace("_", " ").strip() or "Subtitles"
        joined = " ".join(dialogue_lines)
        chunks = split_text_into_chunks(joined, max_chars=max_chunk_chars)
        return title, [ReaderChapter(title=title, chunks=chunks)] if chunks else []
