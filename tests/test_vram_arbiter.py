"""Tests for global VRAM fit classification and hybrid call placement."""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.orchestrator.runtimes.vram_arbiter import VramArbiter, classify_vram_fit  # noqa: E402


def test_classify_vram_fit_on_8gb_gpu() -> None:
    assert classify_vram_fit(3000, 8192) == "optimal"
    assert classify_vram_fit(7000, 8192) == "tight"
    assert classify_vram_fit(9000, 8192) == "cpu_only"
    assert classify_vram_fit(0, 8192) == "unknown"


def test_plan_call_offloads_stt_to_cpu_when_tight() -> None:
    arb = VramArbiter()
    plan = arb.plan_call(
        total_vram_mib=8192,
        mode="live_call",
        stt_vram_mib=1500,
        llm_vram_mib=3200,
        tts_vram_mib=3400,
    )
    assert plan["fit"] == "tight"
    assert plan["placements"]["stt"] == "cpu"
    assert plan["placements"]["llm"] == "gpu"
    assert plan["placements"]["tts"] == "gpu"


def test_plan_session_for_haru_on_8gb_gpu() -> None:
    arb = VramArbiter()
    q4 = arb.plan_call(total_vram_mib=8192, mode="session", live_vram_mib=4800)
    assert q4["fit"] == "optimal"
    assert q4["placements"]["live"] == "gpu"

    q8 = arb.plan_call(total_vram_mib=8192, mode="session", live_vram_mib=7200)
    assert q8["fit"] == "tight"
    assert q8["placements"]["live"] == "gpu"

    huge = arb.plan_call(total_vram_mib=8192, mode="session", live_vram_mib=9500)
    assert huge["fit"] == "cpu_only"
    assert huge["placements"]["live"] == "cpu"
