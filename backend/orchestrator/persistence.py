"""Replace JSON files only after the complete new content reaches disk.

Uses an in-process RLock plus a cross-process file lock so desktop + CLI
sharing the same data dir cannot corrupt profiles/history/settings.
"""

from __future__ import annotations

import json
import os
import sys
import tempfile
import threading
import time
from contextlib import contextmanager
from functools import wraps
from pathlib import Path
from typing import Callable, Iterator


_transaction_lock = threading.RLock()
_held_paths = threading.local()


def _held_set() -> set[str]:
    held = getattr(_held_paths, "paths", None)
    if held is None:
        held = set()
        _held_paths.paths = held
    return held


class _ProcessFileLock:
    """Best-effort exclusive lock via a sibling ``*.lock`` file."""

    def __init__(self, target: Path, *, timeout_s: float = 30.0) -> None:
        self._lock_path = Path(str(target) + ".lock")
        self._timeout_s = timeout_s
        self._fh = None

    def acquire(self) -> None:
        self._lock_path.parent.mkdir(parents=True, exist_ok=True)
        deadline = time.monotonic() + self._timeout_s
        while True:
            fh = open(self._lock_path, "a+b")
            try:
                if sys.platform == "win32":
                    import msvcrt

                    fh.seek(0)
                    if fh.read(1) == b"":
                        fh.write(b"\0")
                        fh.flush()
                    fh.seek(0)
                    msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)
                else:
                    import fcntl

                    fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                self._fh = fh
                return
            except OSError:
                fh.close()
                if time.monotonic() >= deadline:
                    raise TimeoutError(f"timed out locking {self._lock_path}")
                time.sleep(0.05)

    def release(self) -> None:
        fh = self._fh
        self._fh = None
        if fh is None:
            return
        try:
            if sys.platform == "win32":
                import msvcrt

                fh.seek(0)
                msvcrt.locking(fh.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                import fcntl

                fcntl.flock(fh.fileno(), fcntl.LOCK_UN)
        except OSError:
            pass
        try:
            fh.close()
        except OSError:
            pass


@contextmanager
def interprocess_lock(path: Path) -> Iterator[None]:
    """Hold an exclusive cross-process lock for ``path`` (sibling ``.lock``).

    Re-entrant for the same thread + path so RMW helpers can call
    ``write_json_atomic`` while already holding the lock.
    """
    key = str(Path(path).resolve()) if Path(path).exists() else str(Path(path))
    held = _held_set()
    if key in held:
        yield
        return
    lock = _ProcessFileLock(Path(path))
    lock.acquire()
    held.add(key)
    try:
        yield
    finally:
        held.discard(key)
        lock.release()


def json_transaction(function: Callable | None = None, *, lock_path: Callable[[], Path] | Path | None = None):
    """Serialize read-modify-write across threads and (optionally) processes."""

    def decorator(fn: Callable) -> Callable:
        @wraps(fn)
        def wrapped(*args, **kwargs):
            path = lock_path() if callable(lock_path) else lock_path
            with _transaction_lock:
                if path is not None:
                    with interprocess_lock(Path(path)):
                        return fn(*args, **kwargs)
                return fn(*args, **kwargs)

        return wrapped

    if function is not None:
        return decorator(function)
    return decorator


def _write_json_unlocked(path: Path, value: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", dir=path.parent, delete=False
        ) as stream:
            temporary = Path(stream.name)
            json.dump(value, stream, indent=2, ensure_ascii=False)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
        temporary = None
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def write_json_atomic(path: Path, value: object) -> None:
    path = Path(path)
    with interprocess_lock(path):
        _write_json_unlocked(path, value)
