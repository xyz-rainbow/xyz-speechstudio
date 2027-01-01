"""Bounded LRU local audio cache for Speech Studio Reader."""

from __future__ import annotations

import hashlib
import os
from pathlib import Path
from threading import RLock

DEFAULT_MAX_CACHE_BYTES = 500 * 1024 * 1024


class ReaderAudioCache:
    def __init__(self, cache_dir: Path, *, max_bytes: int = DEFAULT_MAX_CACHE_BYTES) -> None:
        self.cache_dir = cache_dir
        self.max_bytes = max(1, int(max_bytes))
        self._lock = RLock()

    @staticmethod
    def build_key(
        *,
        doc_id: str,
        chapter: int,
        chunk: int,
        text: str,
        model_id: str,
        profile_id: str,
        language: str,
    ) -> str:
        payload = f"{doc_id}|{chapter}|{chunk}|{model_id}|{profile_id}|{language}|{text}".encode("utf-8")
        return hashlib.sha256(payload).hexdigest()

    def _entry_path(self, key: str) -> Path:
        safe = "".join(c for c in key if c.isalnum())
        if not safe:
            raise ValueError("Invalid cache key")
        return self.cache_dir / f"{safe}.wav"

    def get(self, key: str) -> Path | None:
        with self._lock:
            target = self._entry_path(key)
            if not target.is_file():
                return None
            # Touch mtime for LRU ordering
            os.utime(target, None)
            return target

    def put(self, key: str, audio_bytes: bytes) -> Path:
        with self._lock:
            self.cache_dir.mkdir(parents=True, exist_ok=True)
            target = self._entry_path(key)
            tmp = target.with_suffix(".wav.tmp")
            tmp.write_bytes(audio_bytes)
            tmp.replace(target)
            self._evict_if_needed()
            return target

    def _evict_if_needed(self) -> None:
        files = [p for p in self.cache_dir.glob("*.wav") if p.is_file()]
        total = sum(p.stat().st_size for p in files)
        if total <= self.max_bytes:
            return
        files.sort(key=lambda p: p.stat().st_mtime)
        for old in files:
            if total <= self.max_bytes:
                break
            size = old.stat().st_size
            try:
                old.unlink()
                total -= size
            except OSError:
                continue

    def stats(self) -> dict:
        with self._lock:
            if not self.cache_dir.is_dir():
                return {"bytes": 0, "files": 0, "max_bytes": self.max_bytes}
            files = [p for p in self.cache_dir.glob("*.wav") if p.is_file()]
            return {
                "bytes": sum(p.stat().st_size for p in files),
                "files": len(files),
                "max_bytes": self.max_bytes,
            }

    def clear(self) -> dict:
        with self._lock:
            removed = 0
            if self.cache_dir.is_dir():
                for p in self.cache_dir.glob("*.wav"):
                    try:
                        p.unlink()
                        removed += 1
                    except OSError:
                        continue
            return {"removed": removed, "bytes": 0, "files": 0}
