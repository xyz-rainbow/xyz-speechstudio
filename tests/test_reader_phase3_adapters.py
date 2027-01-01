"""Unit tests for Phase 3 Reader adapters (ASS/SSA, CSV/TSV/JSON/XML, PPTX/ODP) and LRU cache."""

from __future__ import annotations

import os
import time
import zipfile
from pathlib import Path

import pytest

from backend.orchestrator.reader_adapters import ReaderAdapterError, list_adapters
from backend.orchestrator.reader_adapters.data_adapter import DataAdapter
from backend.orchestrator.reader_adapters.presentation_adapter import OdpAdapter, PptxAdapter
from backend.orchestrator.reader_adapters.subtitle_adapter import SubtitleAdapter
from backend.orchestrator.reader_cache import ReaderAudioCache


def _make_minimal_pptx(path: Path) -> None:
    slide1 = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
           xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
      <p:cSld><p:spTree><p:sp><p:txBody>
        <a:p><a:r><a:t>Architecture Overview</a:t></a:r></a:p>
        <a:p><a:r><a:t>Modular adapters normalize files.</a:t></a:r></a:p>
      </p:txBody></p:sp></p:spTree></p:cSld>
    </p:sld>"""
    note1 = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
             xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
      <p:cSld><p:spTree><p:sp><p:txBody>
        <a:p><a:r><a:t>Mention local privacy.</a:t></a:r></a:p>
      </p:txBody></p:sp></p:spTree></p:cSld>
    </p:notes>"""
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("ppt/slides/slide1.xml", slide1)
        zf.writestr("ppt/notesSlides/notesSlide1.xml", note1)


def _make_minimal_odp(path: Path) -> None:
    content = """<?xml version="1.0" encoding="UTF-8"?>
    <office:document-content
      xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
      xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"
      xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"
      xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0">
      <office:body><office:presentation>
        <draw:page draw:name="page1">
          <draw:frame><draw:text-box><text:p>ODP Heading</text:p><text:p>Slide body.</text:p></draw:text-box></draw:frame>
          <presentation:notes><draw:frame><draw:text-box><text:p>Speaker hint.</text:p></draw:text-box></draw:frame></presentation:notes>
        </draw:page>
      </office:presentation></office:body>
    </office:document-content>"""
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("content.xml", content)


def test_list_adapters_includes_phase3_formats() -> None:
    exts = {ext for item in list_adapters() for ext in item["extensions"]}
    assert {".ass", ".ssa", ".csv", ".tsv", ".json", ".xml", ".pptx", ".odp"}.issubset(exts)


def test_ass_subtitle_adapter_strips_styles_and_overrides(tmp_path: Path) -> None:
    ass = tmp_path / "show.ass"
    ass.write_text(
        "[Script Info]\nTitle: Demo\n\n[Events]\n"
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
        "Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,{\\pos(100,200)}Hello\\Nworld!\n",
        encoding="utf-8",
    )
    _, chapters = SubtitleAdapter().parse_file(ass)
    assert "Hello world!" in chapters[0].chunks[0]
    assert "\\pos" not in chapters[0].chunks[0]
    assert "Demo" not in chapters[0].chunks[0]


def test_data_adapter_csv_tsv_json_xml(tmp_path: Path) -> None:
    csv_f = tmp_path / "metrics.csv"
    csv_f.write_text("Model,Speed\nKokoro,fast\nPiper,light\n", encoding="utf-8")
    _, csv_ch = DataAdapter().parse_file(csv_f)
    assert "Model: Kokoro" in csv_ch[0].chunks[0]

    tsv_f = tmp_path / "metrics.tsv"
    tsv_f.write_text("Name\tScore\nAlpha\t10\n", encoding="utf-8")
    _, tsv_ch = DataAdapter().parse_file(tsv_f)
    assert "Name: Alpha" in tsv_ch[0].chunks[0]

    json_f = tmp_path / "data.json"
    json_f.write_text('{"app":"Speech Studio","modes":["read","voice"]}', encoding="utf-8")
    _, json_ch = DataAdapter().parse_file(json_f)
    assert "app: Speech Studio" in json_ch[0].chunks[0]

    xml_f = tmp_path / "data.xml"
    xml_f.write_text("<root><item>Hello XML</item></root>", encoding="utf-8")
    _, xml_ch = DataAdapter().parse_file(xml_f)
    assert "Hello XML" in xml_ch[0].chunks[0]

    evil = tmp_path / "evil.xml"
    evil.write_text('<!DOCTYPE x [<!ENTITY a "boom">]><root/>', encoding="utf-8")
    with pytest.raises(ReaderAdapterError):
        DataAdapter().parse_file(evil)


def test_presentation_adapters_include_speaker_notes(tmp_path: Path) -> None:
    pptx = tmp_path / "deck.pptx"
    _make_minimal_pptx(pptx)
    _, pptx_ch = PptxAdapter().parse_file(pptx)
    text = " ".join(pptx_ch[0].chunks)
    assert "Architecture Overview" in text
    assert "Mention local privacy." in text

    odp = tmp_path / "deck.odp"
    _make_minimal_odp(odp)
    _, odp_ch = OdpAdapter().parse_file(odp)
    odp_text = " ".join(odp_ch[0].chunks)
    assert "ODP Heading" in odp_text
    assert "Speaker hint." in odp_text


def test_reader_audio_cache_hit_miss_and_lru_eviction(tmp_path: Path) -> None:
    cache = ReaderAudioCache(tmp_path / "cache", max_bytes=12)
    k1 = cache.build_key(doc_id="d", chapter=0, chunk=0, text="one", model_id="m", profile_id="p", language="es")
    k2 = cache.build_key(doc_id="d", chapter=0, chunk=1, text="two", model_id="m", profile_id="p", language="es")
    k3 = cache.build_key(doc_id="d", chapter=0, chunk=2, text="three", model_id="m", profile_id="p", language="es")

    assert cache.get(k1) is None
    p1 = cache.put(k1, b"123456")
    old_ts = time.time() - 10
    os.utime(p1, (old_ts, old_ts))
    cache.put(k2, b"123456")
    assert cache.get(k1) is not None and cache.get(k2) is not None

    # Adding k3 pushes total to 18 > 12 -> evicts oldest (k2 or k1 depending on touch).
    cache.put(k3, b"123456")
    stats = cache.stats()
    assert stats["bytes"] <= 12
    assert stats["files"] == 2

    cleared = cache.clear()
    assert cleared["bytes"] == 0 and cleared["files"] == 0
