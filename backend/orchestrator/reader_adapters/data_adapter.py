"""Structured data (.csv, .tsv, .json, .xml) adapters using Python stdlib."""

from __future__ import annotations

import csv
import io
import json
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

from ..chunking import split_text_into_chunks
from .base import ReaderAdapterError, ReaderChapter
from .plain_text import _read_text_with_fallback

MAX_DATA_ROWS = 5_000
MAX_NESTING_DEPTH = 16


def _reject_xml_entities(raw: str) -> None:
    if "<!ENTITY" in raw[:64_000].upper():
        raise ReaderAdapterError("XML file contains disallowed entity declarations.")


def _flatten_json(value: Any, *, prefix: str = "", depth: int = 0) -> list[str]:
    if depth > MAX_NESTING_DEPTH:
        raise ReaderAdapterError(f"JSON nesting exceeds maximum depth ({MAX_NESTING_DEPTH}).")
    lines: list[str] = []
    if isinstance(value, dict):
        for k, v in value.items():
            key = f"{prefix}.{k}" if prefix else str(k)
            lines.extend(_flatten_json(v, prefix=key, depth=depth + 1))
    elif isinstance(value, list):
        for idx, item in enumerate(value[:MAX_DATA_ROWS], start=1):
            key = f"{prefix} {idx}".strip()
            lines.extend(_flatten_json(item, prefix=key, depth=depth + 1))
    else:
        text = str(value).strip() if value is not None else ""
        if text:
            lines.append(f"{prefix}: {text}" if prefix else text)
    return lines


def _flatten_xml(elem: ET.Element, *, prefix: str = "", depth: int = 0) -> list[str]:
    if depth > MAX_NESTING_DEPTH:
        raise ReaderAdapterError(f"XML nesting exceeds maximum depth ({MAX_NESTING_DEPTH}).")
    tag = elem.tag.rsplit("}", 1)[-1]
    label = f"{prefix} {tag}".strip()
    lines: list[str] = []
    text = (elem.text or "").strip()
    if text:
        lines.append(f"{label}: {text}")
    for child in list(elem):
        lines.extend(_flatten_xml(child, prefix=label, depth=depth + 1))
    return lines


class DataAdapter:
    name = "structured-data"
    family = "data"
    extensions = (".csv", ".tsv", ".json", ".xml")
    phase = 3

    def parse_file(self, path: Path, *, max_chunk_chars: int = 360) -> tuple[str, list[ReaderChapter]]:
        ext = path.suffix.lower()
        raw = _read_text_with_fallback(path)
        title = path.stem.replace("_", " ").strip() or "Data"

        if ext in {".csv", ".tsv"}:
            delimiter = "\t" if ext == ".tsv" else ","
            reader = csv.reader(io.StringIO(raw), delimiter=delimiter)
            rows = list(reader)
            if not rows:
                return title, []
            headers = [h.strip() for h in rows[0]]
            lines: list[str] = []
            for row_idx, row in enumerate(rows[1 : MAX_DATA_ROWS + 1], start=1):
                pairs = []
                for col_idx, cell in enumerate(row):
                    val = cell.strip()
                    if not val:
                        continue
                    head = headers[col_idx] if col_idx < len(headers) and headers[col_idx] else f"Col {col_idx + 1}"
                    pairs.append(f"{head}: {val}")
                if pairs:
                    lines.append(f"Row {row_idx}. " + ", ".join(pairs) + ".")
            chunks = split_text_into_chunks("\n\n".join(lines), max_chars=max_chunk_chars)
            return title, [ReaderChapter(title=title, chunks=chunks)] if chunks else []

        if ext == ".json":
            try:
                parsed = json.loads(raw)
            except json.JSONDecodeError as exc:
                raise ReaderAdapterError(f"Invalid JSON: {exc}") from exc
            lines = _flatten_json(parsed)
            chunks = split_text_into_chunks("\n\n".join(lines), max_chars=max_chunk_chars)
            return title, [ReaderChapter(title=title, chunks=chunks)] if chunks else []

        if ext == ".xml":
            _reject_xml_entities(raw)
            try:
                root = ET.fromstring(raw)
            except ET.ParseError as exc:
                raise ReaderAdapterError(f"Invalid XML: {exc}") from exc
            lines = _flatten_xml(root)
            chunks = split_text_into_chunks("\n\n".join(lines), max_chars=max_chunk_chars)
            return title, [ReaderChapter(title=title, chunks=chunks)] if chunks else []

        raise ReaderAdapterError(f"Unsupported data format: {ext}")
