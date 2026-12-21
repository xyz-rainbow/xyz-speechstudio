"""Global VRAM snapshot and placement planner across TTS, STT, Live S2S, and LLM runtimes."""

from __future__ import annotations

import subprocess
from typing import Any, Literal

from ..config import AppSettings
from .llama_cpp import llama_cpp_manager
from .llm import llm_registry
from .speech_cpp import speech_cpp_manager


def query_gpu_info() -> dict[str, Any]:
    """Query GPU name and VRAM via nvidia-smi without popping a console window."""
    try:
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        out = subprocess.check_output(
            [
                "nvidia-smi",
                "--query-gpu=name,memory.total,memory.used,memory.free",
                "--format=csv,noheader,nounits",
                "-i",
                "0",
            ],
            text=True,
            timeout=3,
            creationflags=creationflags,
        ).strip()
        first = out.splitlines()[0].split(",")
        name = first[0].strip()
        total_mib = int(first[1].strip())
        used_mib = int(first[2].strip())
        free_mib = int(first[3].strip())
        return {
            "available": total_mib > 0,
            "gpu": name,
            "total_mib": total_mib,
            "used_mib": used_mib,
            "free_mib": free_mib,
        }
    except Exception:
        return {
            "available": False,
            "gpu": "No NVIDIA GPU detected",
            "total_mib": 0,
            "used_mib": 0,
            "free_mib": 0,
        }


def classify_vram_fit(
    est_vram_mib: int,
    total_vram_mib: int,
) -> Literal["optimal", "tight", "cpu_only", "unknown"]:
    """Classify whether a model comfortably fits in the detected GPU VRAM."""
    if est_vram_mib <= 0 or total_vram_mib <= 0:
        return "unknown"
    headroom = total_vram_mib - 512  # reserve OS / desktop compositor margin
    if est_vram_mib <= int(headroom * 0.78):
        return "optimal"
    if est_vram_mib <= headroom:
        return "tight"
    return "cpu_only"


class VramArbiter:
    """Unified VRAM accounting and hybrid GPU/CPU placement planner."""

    def snapshot(self, settings: AppSettings, supervisor: Any = None) -> dict[str, Any]:
        gpu = query_gpu_info()
        breakdown: dict[str, int] = {}

        if supervisor is not None:
            snap = supervisor.status_snapshot()
            for fam, info in (snap.get("workers") or {}).items():
                if info.get("running") and info.get("device") == "gpu":
                    breakdown[fam] = int(info.get("vram_est_mib") or 0)

        sc_st = speech_cpp_manager.status()
        if sc_st.get("running") and sc_st.get("device") == "gpu":
            breakdown["speech_cpp"] = int(sc_st.get("vram_est_mib") or 0)

        lc_st = llama_cpp_manager.status()
        if lc_st.get("running") and lc_st.get("device") == "gpu":
            breakdown["llama_cpp"] = int(lc_st.get("vram_est_mib") or 0)

        try:
            ollama_vram = llm_registry.ollama.loaded_vram_mib(settings)
            if ollama_vram > 0:
                breakdown["ollama"] = ollama_vram
        except Exception:
            pass

        return {
            **gpu,
            "breakdown_mib": breakdown,
            "managed_used_mib": sum(breakdown.values()),
        }

    def plan_call(
        self,
        *,
        total_vram_mib: int,
        mode: Literal["session", "live_call"],
        live_vram_mib: int = 0,
        stt_vram_mib: int = 0,
        llm_vram_mib: int = 0,
        tts_vram_mib: int = 0,
        reserve_mib: int = 640,
    ) -> dict[str, Any]:
        """Compute a safe GPU/CPU placement plan for S2S Session or STT+LLM+TTS Live Call."""
        if total_vram_mib <= 0:
            if mode == "session":
                return {
                    "fit": "cpu_only",
                    "estimated_gpu_mib": 0,
                    "budget_mib": 0,
                    "placements": {"live": "cpu"},
                    "note": "No NVIDIA GPU detected; running on CPU.",
                }
            return {
                "fit": "cpu_only",
                "estimated_gpu_mib": 0,
                "budget_mib": 0,
                "placements": {"stt": "cpu", "llm": "cpu", "tts": "cpu"},
                "note": "No NVIDIA GPU detected; running all components on CPU.",
            }

        budget = max(0, total_vram_mib - reserve_mib)

        if mode == "session":
            if live_vram_mib <= int(budget * 0.85):
                fit = "optimal"
                device = "gpu"
                note = "Native S2S model fits comfortably on GPU."
            elif live_vram_mib <= budget:
                fit = "tight"
                device = "gpu"
                note = "Native S2S model fits tightly on GPU; keep max duration moderate."
            else:
                fit = "cpu_only"
                device = "cpu"
                note = "Native S2S model exceeds GPU VRAM budget; falling back to CPU or choose a smaller quantization."
            return {
                "fit": fit,
                "estimated_gpu_mib": live_vram_mib if device == "gpu" else 0,
                "budget_mib": budget,
                "placements": {"live": device},
                "note": note,
            }

        # live_call: prioritize LLM + TTS on GPU, offload STT to CPU first when tight.
        all_gpu = stt_vram_mib + llm_vram_mib + tts_vram_mib
        if all_gpu <= budget:
            fit = "optimal" if all_gpu <= int(budget * 0.85) else "tight"
            return {
                "fit": fit,
                "estimated_gpu_mib": all_gpu,
                "budget_mib": budget,
                "placements": {"stt": "gpu", "llm": "gpu", "tts": "gpu"},
                "note": "All Live Call models fit on GPU.",
            }

        llm_tts = llm_vram_mib + tts_vram_mib
        if llm_tts <= budget:
            return {
                "fit": "tight",
                "estimated_gpu_mib": llm_tts,
                "budget_mib": budget,
                "placements": {"stt": "cpu", "llm": "gpu", "tts": "gpu"},
                "note": "Hybrid placement: moving STT to CPU keeps LLM and TTS responsive on GPU.",
            }

        if llm_vram_mib <= budget:
            return {
                "fit": "tight",
                "estimated_gpu_mib": llm_vram_mib,
                "budget_mib": budget,
                "placements": {"stt": "cpu", "llm": "gpu", "tts": "cpu"},
                "note": "Hybrid placement: keeping LLM on GPU while STT and TTS run on CPU.",
            }

        return {
            "fit": "cpu_only",
            "estimated_gpu_mib": 0,
            "budget_mib": budget,
            "placements": {"stt": "cpu", "llm": "cpu", "tts": "cpu"},
            "note": "Combined models exceed GPU VRAM budget; choose smaller quantizations or run on CPU.",
        }


vram_arbiter = VramArbiter()
