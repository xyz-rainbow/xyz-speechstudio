"""Self-contained native runtime installer and resolver.

End-user isolation rules:
- Never searches system PATH or arbitrary external folders.
- Only resolves binaries from:
    1. DATA_DIR / "runtimes" / <engine>  (in-app managed installs, writable without UAC)
    2. APP_ROOT / "runtime" / "bin" / <engine>  (installer-bundled payload)
- Verifies exact SHA-256 digests from official GitHub releases before extraction.
"""

from __future__ import annotations

import hashlib
import json
import os
import platform as _platform
import re
import shutil
import stat
import tarfile
import threading
import time
import uuid
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Literal, Optional

import httpx
from pydantic import BaseModel

from ..config import APP_ROOT, DATA_DIR

ManagedEngine = Literal["speech.cpp", "llama.cpp", "ptts"]

_USER_AGENT = "SpeechStudio-RuntimeManager"
_ALLOWED_ENGINES: tuple[ManagedEngine, ...] = ("speech.cpp", "llama.cpp", "ptts")


class RuntimeInstallJob(BaseModel):
    job_id: str
    engine: ManagedEngine
    status: Literal["queued", "downloading", "verifying", "extracting", "completed", "failed", "cancelled"] = "queued"
    progress: int = 0
    downloaded_bytes: int = 0
    total_bytes: int = 0
    tag: str = ""
    asset_name: str = ""
    error: str = ""
    started_at: float = 0.0
    finished_at: float = 0.0


@dataclass(frozen=True)
class ReleaseAssetChoice:
    tag: str
    name: str
    download_url: str
    size: int
    sha256: str


def _normalize_arch(machine: Optional[str] = None) -> str:
    raw = (machine or _platform.machine() or "").lower()
    if raw in ("amd64", "x86_64", "x64"):
        return "x64"
    if raw in ("arm64", "aarch64"):
        return "arm64"
    return raw


def _executable_name(engine: ManagedEngine, system: Optional[str] = None) -> str:
    sys_name = (system or _platform.system()).lower()
    is_win = sys_name.startswith("win")
    if engine == "speech.cpp":
        return "speech.exe" if is_win else "speech"
    if engine == "ptts":
        return "ptts.exe" if is_win else "ptts"
    return "llama-server.exe" if is_win else "llama-server"


def _search_exe_in_dir(base_dir: Path, exe_name: str) -> Optional[Path]:
    """Find executable directly inside base_dir or up to 1 subdirectory deep."""
    if not base_dir.is_dir():
        return None
    direct = base_dir / exe_name
    if direct.is_file():
        return direct
    for child in sorted(base_dir.iterdir()):
        if child.is_dir():
            nested = child / exe_name
            if nested.is_file():
                return nested
    return None


def _select_speech_cpp_asset(
    release: dict[str, Any],
    *,
    system: Optional[str] = None,
    arch: Optional[str] = None,
) -> Optional[ReleaseAssetChoice]:
    sys_name = (system or _platform.system()).lower()
    cpu_arch = _normalize_arch(arch)
    assets = release.get("assets") or []
    tag = str(release.get("tag_name") or "")

    patterns: list[str]
    if sys_name.startswith("win") and cpu_arch == "x64":
        patterns = [r"^speech-.*-windows-x64-vulkan\.zip$"]
    elif sys_name == "linux" and cpu_arch == "x64":
        patterns = [r"^speech-.*-linux-x64-vulkan\.zip$", r"^speech-.*-linux-x64-cpu\.zip$"]
    elif sys_name == "darwin" and cpu_arch == "arm64":
        patterns = [r"^speech-.*-macos-arm64-metal\.zip$"]
    else:
        return None

    return _pick_asset_matching(tag, assets, patterns, expected_host="https://github.com/nyosegawa/speech.cpp/releases/download/")


def _select_llama_cpp_asset(
    releases: list[dict[str, Any]],
    *,
    system: Optional[str] = None,
    arch: Optional[str] = None,
) -> Optional[ReleaseAssetChoice]:
    sys_name = (system or _platform.system()).lower()
    cpu_arch = _normalize_arch(arch)

    patterns: list[str]
    if sys_name.startswith("win") and cpu_arch == "x64":
        patterns = [r"^llama-.*-bin-win-vulkan-x64\.zip$", r"^llama-.*-bin-win-cpu-x64\.zip$"]
    elif sys_name.startswith("win") and cpu_arch == "arm64":
        patterns = [r"^llama-.*-bin-win-vulkan-arm64\.zip$", r"^llama-.*-bin-win-cpu-arm64\.zip$"]
    elif sys_name == "linux" and cpu_arch == "x64":
        patterns = [r"^llama-.*-bin-ubuntu-vulkan-x64\.tar\.gz$", r"^llama-.*-bin-ubuntu-x64\.tar\.gz$"]
    elif sys_name == "linux" and cpu_arch == "arm64":
        patterns = [r"^llama-.*-bin-ubuntu-vulkan-arm64\.tar\.gz$", r"^llama-.*-bin-ubuntu-arm64\.tar\.gz$"]
    elif sys_name == "darwin" and cpu_arch == "arm64":
        patterns = [r"^llama-.*-bin-macos-arm64\.tar\.gz$"]
    else:
        return None

    for rel in releases:
        choice = _pick_asset_matching(
            str(rel.get("tag_name") or ""),
            rel.get("assets") or [],
            patterns,
            expected_host="https://github.com/ggml-org/llama.cpp/releases/download/",
        )
        if choice is not None:
            return choice
    return None


def _parse_sha256sums(text: str) -> dict[str, str]:
    sums: dict[str, str] = {}
    for line in (text or "").splitlines():
        m = re.match(r"^\s*([0-9a-fA-F]{64})\s+\*?\.?/?([^\s]+)\s*$", line)
        if not m:
            continue
        digest, fname = m.group(1).lower(), m.group(2)
        sums[fname] = digest
        sums[Path(fname).name] = digest
    return sums


def _select_ptts_asset(
    release: dict[str, Any],
    *,
    system: Optional[str] = None,
    arch: Optional[str] = None,
    checksums_fetcher: Optional[Callable[[str], str]] = None,
) -> Optional[ReleaseAssetChoice]:
    sys_name = (system or _platform.system()).lower()
    cpu_arch = _normalize_arch(arch)
    assets = release.get("assets") or []
    tag = str(release.get("tag_name") or "")

    patterns: list[str]
    if sys_name.startswith("win") and cpu_arch == "x64":
        patterns = [r"^ptts-.*x86_64-pc-windows-msvc\.zip$", r"^ptts-.*windows.*(x64|x86_64).*\.zip$"]
    elif sys_name == "linux" and cpu_arch == "x64":
        patterns = [r"^ptts-.*x86_64-unknown-linux-.*\.(tar\.gz|tar\.xz|zip)$", r"^ptts-.*linux.*(x64|x86_64).*\.(tar\.gz|zip)$"]
    elif sys_name == "linux" and cpu_arch == "arm64":
        patterns = [r"^ptts-.*aarch64-unknown-linux-.*\.(tar\.gz|tar\.xz|zip)$", r"^ptts-.*linux.*(arm64|aarch64).*\.(tar\.gz|zip)$"]
    elif sys_name == "darwin" and cpu_arch == "arm64":
        patterns = [r"^ptts-.*aarch64-apple-darwin\.(tar\.gz|tar\.xz|zip)$", r"^ptts-.*macos.*(arm64|aarch64).*\.(tar\.gz|zip)$"]
    elif sys_name == "darwin" and cpu_arch == "x64":
        patterns = [r"^ptts-.*x86_64-apple-darwin\.(tar\.gz|tar\.xz|zip)$", r"^ptts-.*macos.*(x64|x86_64).*\.(tar\.gz|zip)$"]
    else:
        return None

    expected_host = "https://github.com/gradium-ai/xn-ptts/releases/download/"
    direct = _pick_asset_matching(tag, assets, patterns, expected_host=expected_host)
    if direct is not None:
        return direct

    if checksums_fetcher is None:
        return None

    matched_asset: Optional[dict[str, Any]] = None
    for pat in patterns:
        regex = re.compile(pat, re.IGNORECASE)
        for asset in assets:
            name = str(asset.get("name") or "")
            url = str(asset.get("browser_download_url") or "")
            if regex.match(name) and url.startswith(expected_host):
                matched_asset = asset
                break
        if matched_asset is not None:
            break
    if matched_asset is None:
        return None

    asset_name = str(matched_asset.get("name") or "")
    asset_url = str(matched_asset.get("browser_download_url") or "")
    asset_size = int(matched_asset.get("size") or 0)

    checksum_asset = next(
        (
            a
            for a in assets
            if str(a.get("name") or "") in {"SHA256SUMS", "SHA256SUMS.txt", f"{asset_name}.sha256"}
            and str(a.get("browser_download_url") or "").startswith(expected_host)
        ),
        None,
    )
    if checksum_asset is None:
        return None

    text = checksums_fetcher(str(checksum_asset.get("browser_download_url") or ""))
    parsed = _parse_sha256sums(text)
    sha = parsed.get(asset_name) or parsed.get(Path(asset_name).name)
    if not sha and str(checksum_asset.get("name") or "") == f"{asset_name}.sha256":
        single = re.match(r"^\s*([0-9a-fA-F]{64})\s*$", (text or "").strip())
        if single:
            sha = single.group(1).lower()
    if not sha or len(sha) != 64:
        return None
    return ReleaseAssetChoice(tag=tag, name=asset_name, download_url=asset_url, size=asset_size, sha256=sha)


def _pick_asset_matching(
    tag: str,
    assets: list[dict[str, Any]],
    patterns: list[str],
    *,
    expected_host: str,
) -> Optional[ReleaseAssetChoice]:
    for pat in patterns:
        regex = re.compile(pat, re.IGNORECASE)
        for asset in assets:
            name = str(asset.get("name") or "")
            if not regex.match(name):
                continue
            url = str(asset.get("browser_download_url") or "")
            if not url.startswith(expected_host):
                continue
            digest = str(asset.get("digest") or "")
            if not digest.startswith("sha256:"):
                continue
            sha = digest.removeprefix("sha256:").strip().lower()
            size = int(asset.get("size") or 0)
            if len(sha) == 64:
                return ReleaseAssetChoice(tag=tag, name=name, download_url=url, size=size, sha256=sha)
    return None


def verify_sha256(file_path: Path, expected_hex: str, expected_size: int = 0) -> bool:
    """Verify exact SHA-256 hex digest (and optional file size)."""
    if expected_size > 0 and file_path.stat().st_size != expected_size:
        return False
    digest = hashlib.sha256()
    with file_path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest().lower() == expected_hex.strip().lower()


def _safe_extract_zip(archive_path: Path, dest_dir: Path) -> None:
    root = dest_dir.resolve()
    with zipfile.ZipFile(archive_path, "r") as zf:
        for info in zf.infolist():
            target = (root / info.filename).resolve()
            if root not in target.parents and target != root:
                raise ValueError(f"Unsafe zip member path rejected: {info.filename}")
        zf.extractall(root)


def _safe_extract_tar(archive_path: Path, dest_dir: Path) -> None:
    root = dest_dir.resolve()
    with tarfile.open(archive_path, "r:*") as tf:
        tf.extractall(root, filter="data")


def _mark_executables(folder: Path, exe_name: str) -> None:
    if os.name == "nt":
        return
    for candidate in folder.rglob(exe_name):
        if candidate.is_file():
            mode = candidate.stat().st_mode
            candidate.chmod(mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)


def _github_headers() -> dict[str, str]:
    headers = {
        "User-Agent": _USER_AGENT,
        "Accept": "application/vnd.github+json",
    }
    token = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return headers


class ManagedRuntimeManager:
    """Resolves and installs self-contained native runtimes inside Speech Studio folders."""

    def __init__(self, *, app_root: Optional[Path] = None, data_dir: Optional[Path] = None) -> None:
        self._app_root = app_root
        self._data_dir = data_dir
        self._lock = threading.Lock()
        self._jobs: dict[str, RuntimeInstallJob] = {}
        self._cancels: dict[str, threading.Event] = {}

    @property
    def app_root(self) -> Path:
        return self._app_root if self._app_root is not None else APP_ROOT

    @property
    def data_dir(self) -> Path:
        return self._data_dir if self._data_dir is not None else DATA_DIR

    def user_runtime_dir(self, engine: ManagedEngine) -> Path:
        return self.data_dir / "runtimes" / engine

    def _speech_cpp_removal_path(self) -> Path:
        root = self.data_dir.resolve(strict=True)
        parent = self.data_dir / "runtimes"
        target = self.user_runtime_dir("speech.cpp")
        for part in (parent, target):
            if part.is_symlink() or getattr(part, "is_junction", lambda: False)():
                raise ValueError("Managed runtime path is redirected")
        if target.resolve() != root / "runtimes" / "speech.cpp":
            raise ValueError("Managed runtime escaped the user data directory")
        if target.exists() and not target.is_dir():
            raise ValueError("Managed runtime path is not a directory")
        return target

    def can_uninstall_speech_cpp(self) -> bool:
        try:
            return self._speech_cpp_removal_path().is_dir()
        except (OSError, ValueError):
            return False

    def uninstall_speech_cpp(self) -> bool:
        with self._lock:
            if any(job.engine == "speech.cpp" and job.job_id in self._cancels
                   for job in self._jobs.values()):
                raise RuntimeError("Speech.cpp installation is still active")
            if not self.data_dir.exists():
                return False
            target = self._speech_cpp_removal_path()
            if not target.exists():
                return False
            shutil.rmtree(target)
            return True

    def bundled_runtime_dir(self, engine: ManagedEngine) -> Path:
        return self.app_root / "runtime" / "bin" / engine

    def resolve_binary(self, engine: ManagedEngine) -> Optional[Path]:
        """Strictly resolves DATA_DIR/runtimes/<engine> then APP_ROOT/runtime/bin/<engine>.

        Intentionally does NOT inspect system PATH or external user directories.
        """
        exe_name = _executable_name(engine)
        for folder in (self.user_runtime_dir(engine), self.bundled_runtime_dir(engine)):
            found = _search_exe_in_dir(folder, exe_name)
            if found is not None:
                return found
        return None

    def is_installed(self, engine: ManagedEngine) -> bool:
        return self.resolve_binary(engine) is not None

    def metadata(self, engine: ManagedEngine) -> dict[str, Any]:
        exe = self.resolve_binary(engine)
        if exe is None:
            return {
                "engine": engine,
                "installed": False,
                "source": None,
                "binary_path": None,
                "tag": "",
                "asset": "",
                "sha256": "",
            }
        user_dir = self.user_runtime_dir(engine)
        source = "user_data" if _is_within(exe, user_dir) else "bundled"
        meta_root = user_dir if source == "user_data" else self.bundled_runtime_dir(engine)
        meta_file = meta_root / "runtime_meta.json"
        meta: dict[str, Any] = {}
        if meta_file.is_file():
            try:
                loaded = json.loads(meta_file.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    meta = loaded
            except Exception:
                meta = {}
        return {
            "engine": engine,
            "installed": True,
            "source": source,
            "binary_path": str(exe),
            "tag": str(meta.get("tag") or ""),
            "asset": str(meta.get("asset") or ""),
            "sha256": str(meta.get("sha256") or ""),
        }

    def list_jobs(self) -> list[RuntimeInstallJob]:
        with self._lock:
            return [j.model_copy() for j in self._jobs.values()]

    def active_job_for(self, engine: ManagedEngine) -> Optional[RuntimeInstallJob]:
        with self._lock:
            for job in self._jobs.values():
                if job.engine == engine and job.status in ("queued", "downloading", "verifying", "extracting"):
                    return job.model_copy()
        return None

    def cancel_job(self, job_id: str) -> bool:
        with self._lock:
            ev = self._cancels.get(job_id)
            if ev is None:
                return False
            ev.set()
            job = self._jobs.get(job_id)
            if job and job.status in ("queued", "downloading"):
                job.status = "cancelled"
                job.finished_at = time.time()
            return True

    def fetch_latest_asset(self, engine: ManagedEngine) -> ReleaseAssetChoice:
        headers = _github_headers()
        with httpx.Client(timeout=30.0, follow_redirects=True, headers=headers) as client:
            if engine == "speech.cpp":
                resp = client.get("https://api.github.com/repos/nyosegawa/speech.cpp/releases/latest")
                resp.raise_for_status()
                choice = _select_speech_cpp_asset(resp.json())
            elif engine == "llama.cpp":
                resp = client.get("https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=10")
                resp.raise_for_status()
                choice = _select_llama_cpp_asset(resp.json())
            elif engine == "ptts":
                resp = client.get("https://api.github.com/repos/gradium-ai/xn-ptts/releases/latest")
                resp.raise_for_status()

                def _fetch_sums(url: str) -> str:
                    r = client.get(url)
                    r.raise_for_status()
                    return r.text

                choice = _select_ptts_asset(resp.json(), checksums_fetcher=_fetch_sums)
            else:
                raise ValueError(f"Unsupported managed runtime engine: {engine}")
        if choice is None:
            raise RuntimeError(
                f"No compatible prebuilt release asset found for '{engine}' on {_platform.system()}/{_normalize_arch()}."
            )
        return choice

    def start_install(
        self,
        engine: ManagedEngine,
        *,
        on_complete: Optional[Callable[[], None]] = None,
    ) -> RuntimeInstallJob:
        if engine not in _ALLOWED_ENGINES:
            raise ValueError(f"Unsupported managed runtime engine: {engine}")
        with self._lock:
            for existing in self._jobs.values():
                if existing.engine == engine and existing.status in ("queued", "downloading", "verifying", "extracting"):
                    return existing.model_copy()
            job_id = uuid.uuid4().hex[:10]
            job = RuntimeInstallJob(
                job_id=job_id,
                engine=engine,
                status="queued",
                started_at=time.time(),
            )
            cancel_ev = threading.Event()
            self._jobs[job_id] = job
            self._cancels[job_id] = cancel_ev

        t = threading.Thread(
            target=self._run_install,
            args=(job_id, engine, cancel_ev, on_complete),
            daemon=True,
        )
        t.start()
        return job.model_copy()

    def _update_job(self, job_id: str, **updates: Any) -> None:
        with self._lock:
            job = self._jobs.get(job_id)
            if job is None:
                return
            for k, v in updates.items():
                setattr(job, k, v)

    def _run_install(
        self,
        job_id: str,
        engine: ManagedEngine,
        cancel_ev: threading.Event,
        on_complete: Optional[Callable[[], None]] = None,
    ) -> None:
        runtimes_root = self.data_dir / "runtimes"
        runtimes_root.mkdir(parents=True, exist_ok=True)
        staging_dir = runtimes_root / f".{engine}.staging-{job_id}"
        archive_path: Optional[Path] = None
        try:
            choice = self.fetch_latest_asset(engine)
            if cancel_ev.is_set():
                self._update_job(job_id, status="cancelled", finished_at=time.time())
                return
            self._update_job(
                job_id,
                status="downloading",
                tag=choice.tag,
                asset_name=choice.name,
                total_bytes=choice.size,
                progress=1,
            )

            staging_dir.mkdir(parents=True, exist_ok=True)
            archive_path = staging_dir / choice.name
            downloaded = 0
            headers = {"User-Agent": _USER_AGENT}
            with httpx.Client(timeout=httpx.Timeout(300.0, connect=30.0), follow_redirects=True, headers=headers) as client:
                with client.stream("GET", choice.download_url) as resp:
                    resp.raise_for_status()
                    header_total = int(resp.headers.get("content-length") or 0)
                    expected_total = choice.size or header_total
                    if expected_total > 0:
                        self._update_job(job_id, total_bytes=expected_total)
                    with archive_path.open("wb") as out_fh:
                        for chunk in resp.iter_bytes(chunk_size=1024 * 256):
                            if cancel_ev.is_set():
                                self._update_job(job_id, status="cancelled", finished_at=time.time())
                                return
                            out_fh.write(chunk)
                            downloaded += len(chunk)
                            pct = int(min(82, (downloaded * 82) / expected_total)) if expected_total > 0 else 10
                            self._update_job(job_id, downloaded_bytes=downloaded, progress=pct)

            self._update_job(job_id, status="verifying", progress=85)
            if not verify_sha256(archive_path, choice.sha256, choice.size):
                archive_path.unlink(missing_ok=True)
                raise RuntimeError(f"SHA-256 verification failed for {choice.name}.")

            self._update_job(job_id, status="extracting", progress=92)
            extract_dir = staging_dir / "extracted"
            extract_dir.mkdir(parents=True, exist_ok=True)
            if choice.name.lower().endswith(".zip"):
                _safe_extract_zip(archive_path, extract_dir)
            else:
                _safe_extract_tar(archive_path, extract_dir)

            exe_name = _executable_name(engine)
            found_exe = _search_exe_in_dir(extract_dir, exe_name)
            if found_exe is None:
                # Some archives wrap binaries under build/bin or bin/
                matches = [p for p in extract_dir.rglob(exe_name) if p.is_file()]
                if not matches:
                    raise RuntimeError(f"Extracted archive did not contain expected binary '{exe_name}'.")
                found_exe = matches[0]
            payload_dir = found_exe.parent
            _mark_executables(payload_dir, exe_name)

            meta_payload = {
                "engine": engine,
                "tag": choice.tag,
                "asset": choice.name,
                "sha256": choice.sha256,
                "installed_at": time.time(),
            }
            (payload_dir / "runtime_meta.json").write_text(
                json.dumps(meta_payload, indent=2),
                encoding="utf-8",
            )

            target_dir = self.user_runtime_dir(engine)
            backup_dir = runtimes_root / f".{engine}.previous-{job_id}"
            if target_dir.exists():
                target_dir.rename(backup_dir)
            try:
                shutil.move(str(payload_dir), str(target_dir))
            except Exception:
                if backup_dir.exists() and not target_dir.exists():
                    shutil.move(str(backup_dir), str(target_dir))
                raise
            finally:
                if backup_dir.exists():
                    shutil.rmtree(backup_dir, ignore_errors=True)

            self._update_job(job_id, status="completed", progress=100, finished_at=time.time())
            if on_complete is not None:
                on_complete()
        except Exception as exc:
            self._update_job(job_id, status="failed", error=str(exc), finished_at=time.time())
        finally:
            if archive_path is not None:
                archive_path.unlink(missing_ok=True)
            if staging_dir.exists():
                shutil.rmtree(staging_dir, ignore_errors=True)
            with self._lock:
                self._cancels.pop(job_id, None)


def _is_within(child: Path, root: Path) -> bool:
    try:
        child.resolve().relative_to(root.resolve())
        return True
    except ValueError:
        return False


runtime_manager = ManagedRuntimeManager()
