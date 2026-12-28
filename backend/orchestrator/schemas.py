"""Pydantic request schemas shared across the orchestrator API."""

from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel

from .catalog_capabilities import ModelKind


class CaptionsLockRequest(BaseModel):
    active: bool


class LoadQwenRequest(BaseModel):
    model_id: Optional[str] = None
    device: Optional[Literal["gpu", "cpu"]] = None
    force_stop_captions: bool = False


class DownloadModelRequest(BaseModel):
    model_id: str
    quant_id: Optional[str] = None


class HfInspectRequest(BaseModel):
    url: str


class HfInstallRequest(BaseModel):
    repo_id: str
    name: str
    kind: ModelKind = "stt"
    files: list[str]


class UrlInstallRequest(BaseModel):
    source: Literal["huggingface", "modelscope", "direct"] = "huggingface"
    repo_id: str
    name: str
    kind: ModelKind = "stt"
    files: list[str]
    direct_urls: dict[str, str] = {}
    crispasr_ready: bool = False
    crispasr_backend: Optional[str] = None
    convert_to_gguf: bool = False
    convert_script: Optional[str] = None


class LocalImportRequest(BaseModel):
    source_path: str
    name: str
    kind: ModelKind = "stt"


class LoadSttRequest(BaseModel):
    model_id: Optional[str] = None
    device: Optional[Literal["gpu", "cpu"]] = None
    force_stop_captions: bool = False


class CreateProfileRequest(BaseModel):
    name: str
    language: str = "Spanish"
    engine: Literal[
        "qwen",
        "xtts",
        "f5",
        "fish",
        "chatterbox",
        "chatterbox-turbo",
        "cosyvoice3-tts",
        "orpheus",
        "indextts",
        "omnivoice",
        "voxcpm2-tts",
    ] = "qwen"
    ref_audio_path: str = ""
    ref_text: str = ""
    build_voice: bool = True
    force_stop_captions: bool = False


class UpdateProfileRequest(BaseModel):
    name: Optional[str] = None
    language: Optional[str] = None
    engine: Optional[
        Literal[
            "qwen",
            "xtts",
            "f5",
            "fish",
            "chatterbox",
            "chatterbox-turbo",
            "cosyvoice3-tts",
            "orpheus",
            "indextts",
            "omnivoice",
            "voxcpm2-tts",
        ]
    ] = None
    ref_audio_path: Optional[str] = None
    ref_text: Optional[str] = None
    rebuild_voice: bool = False
    force_stop_captions: bool = False


class TrimProfileRequest(BaseModel):
    max_seconds: float = 12.0


class FragmentProfileRequest(BaseModel):
    start_s: float = 0.0
    end_s: float = 12.0
    ref_text: Optional[str] = None


class SliceAudioRequest(BaseModel):
    audio_path: str
    start_s: float = 0.0
    end_s: float = 12.0


class ModelRuntimeRequest(BaseModel):
    runtime: Literal["crispasr", "python"]


class SynthesizeRequest(BaseModel):
    profile_id: str
    text: str
    language: Optional[str] = None
    voice: Optional[str] = None
    mode: Literal["play", "wav"] = "play"
    seed: int = -1
    force_stop_captions: bool = False


class TranscribeFileRequest(BaseModel):
    audio_path: str
    language: Optional[str] = None
    model_id: Optional[str] = None


class SaveAsRequest(BaseModel):
    dest_path: str


class UpdateCurrentRequest(BaseModel):
    current: str = ""


class SpeechRequest(BaseModel):
    model: str = "qwen3-1.7b"
    input: str
    voice: str = "mario"
    response_format: str = "wav"
    language: Optional[str] = None
    seed: int = -1


class WindowsSapiAvailability(BaseModel):
    enabled: bool


class UninstallLanguageRequest(BaseModel):
    family_id: str
    language: str
    install_mode: Literal["shared_weights", "per_language_checkpoint", "voices_pack"] = (
        "per_language_checkpoint"
    )


class LoquendoInstallRequest(BaseModel):
    source_path: str
    license_confirmed: bool = False


class TtsPlanRequest(BaseModel):
    text: str
    max_chars: Optional[int] = None
    enabled: Optional[bool] = None
