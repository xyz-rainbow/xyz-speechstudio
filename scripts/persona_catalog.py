"""Build a static Persona catalog (index.json + audio/) ready to upload to Hugging Face.

Source layout (one folder per persona)::

    personas/
      es-clara/
        persona.json      # metadata (same fields as the Persona publish API, see below)
        audio.wav         # reference clip (wav / mp3 / flac / ogg / m4a)

Output layout (upload this folder as a Hugging Face *dataset*)::

    dataset/
      index.json
      audio/es-clara.wav

Usage::

    python scripts/persona_catalog.py build personas dataset
    python scripts/persona_catalog.py check personas
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from services.persona.storage import (  # noqa: E402
    ALLOWED_AUDIO_FORMATS,
    PersonaMetadataIn,
    detect_audio_format,
    inspect_audio_bytes,
    slugify_persona_id,
    utc_now_iso,
    _SAFE_SLUG_RE,
)

# Keeps the catalog (and the repo) small; matches the in-app install limit by a wide margin.
MAX_AUDIO_BYTES = 10 * 1024 * 1024


class CatalogError(ValueError):
    pass


def _find_audio(folder: Path) -> Path:
    for ext in sorted(ALLOWED_AUDIO_FORMATS):
        candidate = folder / f"audio.{ext}"
        if candidate.is_file():
            return candidate
    raise CatalogError(f"{folder.name}: missing audio.<wav|mp3|flac|ogg|m4a>")


def load_persona(folder: Path) -> tuple[dict, bytes, str]:
    """Validate one persona folder and return (record_without_download_url, audio_bytes, format)."""
    meta_path = folder / "persona.json"
    if not meta_path.is_file():
        raise CatalogError(f"{folder.name}: missing persona.json")
    try:
        meta = PersonaMetadataIn.model_validate(json.loads(meta_path.read_text(encoding="utf-8")))
    except Exception as exc:  # noqa: BLE001 - report any parse/validation problem clearly
        raise CatalogError(f"{folder.name}: invalid persona.json: {exc}") from exc

    if not meta.name.strip() or not meta.description.strip() or not meta.ref_text.strip():
        raise CatalogError(f"{folder.name}: name, description and ref_text are required")
    if not meta.consent.speaker_consent_confirmed:
        raise CatalogError(f"{folder.name}: speaker_consent_confirmed must be true to publish")

    audio_path = _find_audio(folder)
    audio = audio_path.read_bytes()
    if not audio:
        raise CatalogError(f"{folder.name}: audio file is empty")
    if len(audio) > MAX_AUDIO_BYTES:
        raise CatalogError(f"{folder.name}: audio exceeds {MAX_AUDIO_BYTES} bytes")
    fmt = detect_audio_format(audio[:32])
    if fmt not in ALLOWED_AUDIO_FORMATS:
        raise CatalogError(f"{folder.name}: audio signature is not wav/mp3/flac/ogg/m4a")
    declared = audio_path.suffix.lower().lstrip(".")
    if declared != fmt:
        raise CatalogError(f"{folder.name}: extension .{declared} does not match detected format {fmt}")

    raw_id = (meta.id or meta.slug or folder.name or slugify_persona_id(meta.name)).strip()
    if ".." in raw_id or not _SAFE_SLUG_RE.match(raw_id):
        raise CatalogError(f"{folder.name}: invalid persona id '{raw_id}'")
    slug = slugify_persona_id(meta.slug or raw_id)

    sample_rate, channels, duration = inspect_audio_bytes(audio, fmt)
    now = utc_now_iso()
    record = {
        "id": raw_id,
        "slug": slug,
        "version": meta.version,
        "name": meta.name.strip(),
        "language": meta.language,
        "locale": meta.locale,
        "origin": meta.origin,
        "description": meta.description.strip(),
        "author": meta.author,
        "tags": list(meta.tags),
        "ref_text": meta.ref_text.strip(),
        "audio": {
            "format": fmt,
            "sample_rate_hz": sample_rate,
            "channels": channels,
            "duration_s": duration,
            "sha256": hashlib.sha256(audio).hexdigest(),
            "size_bytes": len(audio),
        },
        "consent": meta.consent.model_dump(),
        "recommended_engines": list(meta.recommended_engines),
        "created_at": now,
        "updated_at": now,
    }
    return record, audio, fmt


def collect(src: Path) -> list[tuple[dict, bytes, str]]:
    if not src.is_dir():
        raise CatalogError(f"source folder not found: {src}")
    folders = sorted(p for p in src.iterdir() if p.is_dir() and not p.name.startswith("."))
    entries = [load_persona(folder) for folder in folders]
    seen_ids: set[str] = set()
    seen_slugs: set[str] = set()
    for record, _audio, _fmt in entries:
        if record["id"] in seen_ids or record["slug"] in seen_slugs:
            raise CatalogError(f"duplicate persona id or slug: {record['id']}")
        seen_ids.add(record["id"])
        seen_slugs.add(record["slug"])
    return entries


def build(src: Path, out: Path) -> dict:
    entries = collect(src)
    audio_dir = out / "audio"
    audio_dir.mkdir(parents=True, exist_ok=True)

    # Keep timestamps stable for personas that are already published.
    previous: dict[str, dict] = {}
    index_path = out / "index.json"
    if index_path.is_file():
        try:
            for item in json.loads(index_path.read_text(encoding="utf-8")).get("items", []):
                previous[str(item.get("id"))] = item
        except (OSError, ValueError):
            previous = {}

    items: list[dict] = []
    keep: set[str] = set()
    for record, audio, fmt in entries:
        filename = f"{record['id']}.{fmt}"
        (audio_dir / filename).write_bytes(audio)
        keep.add(filename)
        record["audio"]["download_url"] = f"audio/{filename}"
        old = previous.get(record["id"])
        if old and old.get("audio", {}).get("sha256") == record["audio"]["sha256"]:
            record["created_at"] = old.get("created_at", record["created_at"])
            record["updated_at"] = old.get("updated_at", record["updated_at"])
        elif old:
            record["created_at"] = old.get("created_at", record["created_at"])
        items.append(record)

    for stale in audio_dir.iterdir():
        if stale.is_file() and stale.name not in keep:
            stale.unlink()

    catalog = {"api_version": "v1", "total": len(items), "items": items}
    index_path.write_text(json.dumps(catalog, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return catalog


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="cmd", required=True)
    p_build = sub.add_parser("build", help="validate personas and write index.json + audio/")
    p_build.add_argument("src", type=Path)
    p_build.add_argument("out", type=Path)
    p_check = sub.add_parser("check", help="validate personas without writing anything")
    p_check.add_argument("src", type=Path)
    args = parser.parse_args(argv)

    try:
        if args.cmd == "check":
            entries = collect(args.src)
            print(f"OK: {len(entries)} persona(s) valid")
        else:
            catalog = build(args.src, args.out)
            print(f"OK: wrote {catalog['total']} persona(s) to {args.out / 'index.json'}")
    except CatalogError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
