"""Self-contained runtime adapters and global VRAM arbitration for Speech Studio."""

from __future__ import annotations

from .llama_cpp import LlamaCppServerManager, llama_cpp_manager
from .llm import LlmProviderRegistry, llm_registry
from .manager import ManagedRuntimeManager, RuntimeInstallJob, runtime_manager
from .speech_cpp import SpeechCppServerManager, speech_cpp_manager
from .vram_arbiter import VramArbiter, vram_arbiter

__all__ = [
    "LlamaCppServerManager",
    "LlmProviderRegistry",
    "ManagedRuntimeManager",
    "RuntimeInstallJob",
    "SpeechCppServerManager",
    "VramArbiter",
    "llama_cpp_manager",
    "llm_registry",
    "runtime_manager",
    "speech_cpp_manager",
    "vram_arbiter",
]
