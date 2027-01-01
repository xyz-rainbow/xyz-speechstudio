"""Base models and protocol for modular Speech Studio Reader adapters."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Protocol
import zipfile

MAX_UNCOMPRESSED_ARCHIVE_BYTES = 50 * 1024 * 1024


def check_zip_uncompressed_size(zf: zipfile.ZipFile, *, max_bytes: int = MAX_UNCOMPRESSED_ARCHIVE_BYTES) -> None:
    total = sum(info.file_size for info in zf.infolist())
    if total > max_bytes:
        raise ReaderAdapterError(f"Archive exceeds the {max_bytes // (1024 * 1024)} MB uncompressed limit.")


def reject_xml_entities(raw: str | bytes) -> None:
    head = raw[:64_000].decode("utf-8", errors="ignore") if isinstance(raw, bytes) else raw[:64_000]
    if "<!ENTITY" in head.upper():
        raise ReaderAdapterError("XML document contains disallowed entity declarations.")


@dataclass
class ReaderChapter:
    title: str
    chunks: list[str] = field(default_factory=list)

    def to_dict(self) -> dict:
        return {"title": self.title, "chunks": list(self.chunks)}


@dataclass
class ReaderDocument:
    id: str
    title: str
    format: str
    adapter: str
    source: str
    chapters: list[ReaderChapter] = field(default_factory=list)
    created_at: str = ""
    original_path: str = ""
    last_chapter: int = 0
    last_chunk: int = 0
    last_char_offset: int = 0
    bookmarks: list[dict] = field(default_factory=list)

    @property
    def total_chars(self) -> int:
        total = 0
        for chapter in self.chapters:
            for chunk in chapter.chunks:
                total += len(chunk) + 1
        return max(total, 0)

    def to_dict(self) -> dict:
        data = asdict(self)
        data["total_chars"] = self.total_chars
        return data

    def to_summary(self) -> dict:
        char_pos = 0
        found = False
        for ch_idx, chapter in enumerate(self.chapters):
            for ck_idx, chunk in enumerate(chapter.chunks):
                if ch_idx == self.last_chapter and ck_idx == self.last_chunk:
                    char_pos += min(len(chunk), max(0, self.last_char_offset))
                    found = True
                    break
                char_pos += len(chunk) + 1
            if found:
                break
        return {
            "id": self.id,
            "title": self.title,
            "format": self.format,
            "adapter": self.adapter,
            "source": self.source,
            "created_at": self.created_at,
            "chapter_count": len(self.chapters),
            "bookmark_count": len(self.bookmarks),
            "total_chars": self.total_chars,
            "last_chapter": self.last_chapter,
            "last_chunk": self.last_chunk,
            "last_char_offset": self.last_char_offset,
            "progress_chars": min(self.total_chars, char_pos),
        }


class ReaderAdapterError(ValueError):
    """Raised when an adapter cannot parse a document cleanly."""


class ReaderAdapter(Protocol):
    name: str
    family: str
    extensions: tuple[str, ...]
    phase: int

    def parse_file(self, path: Path, *, max_chunk_chars: int = 360) -> tuple[str, list[ReaderChapter]]:
        ...
