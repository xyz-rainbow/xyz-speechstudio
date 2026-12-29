"""Tests for ManagedRuntimeManager: strict isolation (no PATH) and SHA-256 verification."""

from __future__ import annotations

import hashlib
import io
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.orchestrator.runtimes.manager import (  # noqa: E402
    ManagedRuntimeManager,
    _select_llama_cpp_asset,
    _select_speech_cpp_asset,
    verify_sha256,
)


def test_resolve_binary_ignores_system_path(tmp_path: Path, monkeypatch) -> None:
    fake_path_dir = tmp_path / "system_bin"
    fake_path_dir.mkdir()
    (fake_path_dir / "speech.exe").write_bytes(b"fake")
    (fake_path_dir / "speech").write_bytes(b"fake")
    monkeypatch.setenv("PATH", str(fake_path_dir))

    mgr = ManagedRuntimeManager(app_root=tmp_path / "app", data_dir=tmp_path / "data")
    assert mgr.resolve_binary("speech.cpp") is None
    assert mgr.is_installed("speech.cpp") is False


def test_resolve_binary_prefers_user_data_over_bundled(tmp_path: Path) -> None:
    app_root = tmp_path / "app"
    data_dir = tmp_path / "data"
    exe = "speech.exe" if sys.platform == "win32" else "speech"

    bundled = app_root / "runtime" / "bin" / "speech.cpp"
    bundled.mkdir(parents=True)
    (bundled / exe).write_bytes(b"bundled")

    mgr = ManagedRuntimeManager(app_root=app_root, data_dir=data_dir)
    assert mgr.resolve_binary("speech.cpp") == bundled / exe
    assert mgr.metadata("speech.cpp")["source"] == "bundled"

    user_dir = data_dir / "runtimes" / "speech.cpp"
    user_dir.mkdir(parents=True)
    (user_dir / exe).write_bytes(b"user")
    assert mgr.resolve_binary("speech.cpp") == user_dir / exe
    assert mgr.metadata("speech.cpp")["source"] == "user_data"


def test_verify_sha256_accepts_good_and_rejects_bad(tmp_path: Path) -> None:
    payload = b"speech-studio-runtime-check"
    f = tmp_path / "archive.bin"
    f.write_bytes(payload)
    good = hashlib.sha256(payload).hexdigest()
    assert verify_sha256(f, good, len(payload)) is True
    assert verify_sha256(f, "0" * 64, len(payload)) is False
    assert verify_sha256(f, good, len(payload) + 1) is False


def test_select_speech_cpp_and_llama_cpp_assets() -> None:
    fake_sha = "a" * 64
    speech_rel = {
        "tag_name": "v0.19.0",
        "assets": [
            {
                "name": "speech-0.19.0-windows-x64-vulkan.zip",
                "browser_download_url": "https://github.com/nyosegawa/speech.cpp/releases/download/v0.19.0/speech-0.19.0-windows-x64-vulkan.zip",
                "size": 123,
                "digest": f"sha256:{fake_sha}",
            }
        ],
    }
    choice = _select_speech_cpp_asset(speech_rel, system="Windows", arch="AMD64")
    assert choice is not None
    assert choice.tag == "v0.19.0"
    assert choice.sha256 == fake_sha

    # Skips top release missing Windows asset (e.g. nightly-tag.txt or partial upload)
    llama_rels = [
        {"tag_name": "b13494", "assets": [{"name": "nightly-tag.txt", "browser_download_url": "x", "size": 7, "digest": f"sha256:{fake_sha}"}]},
        {
            "tag_name": "b13492",
            "assets": [
                {
                    "name": "llama-b13492-bin-win-vulkan-x64.zip",
                    "browser_download_url": "https://github.com/ggml-org/llama.cpp/releases/download/b13492/llama-b13492-bin-win-vulkan-x64.zip",
                    "size": 456,
                    "digest": f"sha256:{fake_sha}",
                }
            ],
        },
    ]
    llama_choice = _select_llama_cpp_asset(llama_rels, system="Windows", arch="x86_64")
    assert llama_choice is not None
    assert llama_choice.tag == "b13492"
    assert "win-vulkan-x64" in llama_choice.name


def test_parse_speech_info_produces_declarative_schema() -> None:
    from backend.orchestrator.runtimes.speech_cpp import parse_speech_info

    sample = """haru-4b
task           dialogue at 24000 Hz
options        voice           string, none until a voice is added; steers
               language        string, default auto, one of de, en, es, fr, ja (or auto); steers
               max_seconds     float, default 3600, above 0 to 3600; steers
               temperature     float, default 0.7, from 0; steers
               speak_first     bool, default false; steers
"""
    meta, specs = parse_speech_info(sample)
    assert meta["task"] == "dialogue at 24000 Hz"
    by_key = {s.key: s for s in specs}
    assert by_key["voice"].kind == "voice_ref"
    assert by_key["language"].kind == "enum"
    assert "es" in by_key["language"].choices
    assert by_key["max_seconds"].max == 3600.0
    assert by_key["speak_first"].kind == "bool"
    assert by_key["temperature"].mutable_live is False


def test_safe_extract_rejects_zip_slip(tmp_path: Path) -> None:
    from backend.orchestrator.runtimes.manager import _safe_extract_zip

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("../escape.txt", "boom")
    bad_zip = tmp_path / "bad.zip"
    bad_zip.write_bytes(buf.getvalue())
    dest = tmp_path / "extract"
    dest.mkdir()
    try:
        _safe_extract_zip(bad_zip, dest)
        assert False, "Expected ValueError on zip slip"
    except ValueError:
        pass


def test_import_local_model_recognizes_builtin_gguf_and_preserves_source(tmp_path: Path, monkeypatch) -> None:
    from backend.orchestrator import downloader
    from backend.orchestrator.config import AppSettings

    src_dir = tmp_path / "source"
    src_dir.mkdir()
    src_gguf = src_dir / "Haru-4B-Q4_K.gguf"
    payload = b"dummy-haru-gguf-payload"
    src_gguf.write_bytes(payload)

    models_dir = tmp_path / "models"
    models_dir.mkdir()
    settings = AppSettings(models_dir=str(models_dir))

    # Do not trigger real network runtime installs during unit test
    monkeypatch.setattr("backend.orchestrator.runtimes.runtime_manager.is_installed", lambda _e: True)

    entry = downloader.import_local_model(
        settings,
        source_path=str(src_gguf),
        name="Haru",
        kind="live",
    )
    assert entry.id == "haru-4b"
    assert entry.installed is True
    assert "Q4_K" in entry.installed_quants
    canonical = models_dir / "live" / "haru-4b" / "Haru-4B-Q4_K.gguf"
    assert canonical.is_file()
    assert canonical.read_bytes() == payload

    downloader.remove_installed_model(settings, "haru-4b")
    assert not canonical.exists()
    assert src_gguf.is_file()
    assert src_gguf.read_bytes() == payload


def test_select_ptts_asset_digest_and_sha256sums_fallback() -> None:
    from backend.orchestrator.runtimes.manager import _select_ptts_asset

    fake_sha = "b" * 64
    base_url = "https://github.com/gradium-ai/xn-ptts/releases/download/v0.1.0"

    # 1. Direct GitHub asset.digest (Windows x64)
    rel_digest = {
        "tag_name": "v0.1.0",
        "assets": [
            {
                "name": "ptts-0.1.0-x86_64-pc-windows-msvc.zip",
                "browser_download_url": f"{base_url}/ptts-0.1.0-x86_64-pc-windows-msvc.zip",
                "size": 100,
                "digest": f"sha256:{fake_sha}",
            }
        ],
    }
    choice = _select_ptts_asset(rel_digest, system="Windows", arch="AMD64")
    assert choice is not None and choice.sha256 == fake_sha

    # 2. Fallback to sibling SHA256SUMS (Linux x64 & macOS arm64)
    rel_sums = {
        "tag_name": "v0.1.0",
        "assets": [
            {
                "name": "ptts-0.1.0-x86_64-unknown-linux-gnu.tar.gz",
                "browser_download_url": f"{base_url}/ptts-0.1.0-x86_64-unknown-linux-gnu.tar.gz",
                "size": 200,
            },
            {
                "name": "ptts-0.1.0-aarch64-apple-darwin.tar.gz",
                "browser_download_url": f"{base_url}/ptts-0.1.0-aarch64-apple-darwin.tar.gz",
                "size": 300,
            },
            {
                "name": "SHA256SUMS",
                "browser_download_url": f"{base_url}/SHA256SUMS",
                "size": 256,
            },
        ],
    }
    sums_text = (
        f"{'c' * 64}  ptts-0.1.0-x86_64-unknown-linux-gnu.tar.gz\n"
        f"{'d' * 64} *./ptts-0.1.0-aarch64-apple-darwin.tar.gz\n"
    )
    linux_choice = _select_ptts_asset(rel_sums, system="Linux", arch="x86_64", checksums_fetcher=lambda _u: sums_text)
    mac_choice = _select_ptts_asset(rel_sums, system="Darwin", arch="arm64", checksums_fetcher=lambda _u: sums_text)
    assert linux_choice is not None and linux_choice.sha256 == "c" * 64
    assert mac_choice is not None and mac_choice.sha256 == "d" * 64

    # 3. Fail closed when digest and checksums are missing
    assert _select_ptts_asset(rel_sums, system="Linux", arch="x86_64", checksums_fetcher=None) is None
    assert _select_ptts_asset(rel_sums, system="Linux", arch="x86_64", checksums_fetcher=lambda _u: "no match") is None

    # 4. Reject foreign host even with valid digest
    rel_foreign = {
        "tag_name": "v0.1.0",
        "assets": [
            {
                "name": "ptts-0.1.0-x86_64-pc-windows-msvc.zip",
                "browser_download_url": "https://evil.example/ptts-0.1.0-x86_64-pc-windows-msvc.zip",
                "size": 100,
                "digest": f"sha256:{fake_sha}",
            }
        ],
    }
    assert _select_ptts_asset(rel_foreign, system="Windows", arch="AMD64") is None


def test_resolve_ptts_binary_prefers_user_data_and_ignores_path(tmp_path: Path, monkeypatch) -> None:
    fake_path = tmp_path / "sysbin"
    fake_path.mkdir()
    (fake_path / "ptts.exe").write_bytes(b"sys")
    (fake_path / "ptts").write_bytes(b"sys")
    monkeypatch.setenv("PATH", str(fake_path))

    app_root = tmp_path / "app"
    data_dir = tmp_path / "data"
    exe = "ptts.exe" if sys.platform == "win32" else "ptts"
    mgr = ManagedRuntimeManager(app_root=app_root, data_dir=data_dir)
    assert mgr.resolve_binary("ptts") is None

    bundled = app_root / "runtime" / "bin" / "ptts"
    bundled.mkdir(parents=True)
    (bundled / exe).write_bytes(b"bundled")
    assert mgr.resolve_binary("ptts") == bundled / exe
    assert mgr.metadata("ptts")["source"] == "bundled"

    user_dir = data_dir / "runtimes" / "ptts"
    user_dir.mkdir(parents=True)
    (user_dir / exe).write_bytes(b"user")
    assert mgr.resolve_binary("ptts") == user_dir / exe
    assert mgr.metadata("ptts")["source"] == "user_data"
