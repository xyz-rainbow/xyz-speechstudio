"""Catalog capability contract (Fase 1) — pure helpers, no I/O except uninstall."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any, Literal, Optional

from pydantic import BaseModel, Field

ModelKind = Literal["tts", "stt", "live", "llm"]
RuntimeId = Literal["crispasr", "speech.cpp", "python", "ollama", "lmstudio", "llama.cpp", "remote"]
InstallMode = Literal["shared_weights", "per_language_checkpoint", "voices_pack"]
VoiceMode = Literal["clone_profile", "builtin_voices"]
QuantPolicy = Literal["gguf", "checkpoint", "onnx", "binary", "post_quantize"]
ParameterKind = Literal["enum", "float", "int", "bool", "string", "text", "voice_ref"]
ParameterGroup = Literal["identity", "context", "turn_taking", "sampling", "voice", "system"]

INSTALL_MODES: tuple[InstallMode, ...] = (
    "shared_weights",
    "per_language_checkpoint",
    "voices_pack",
)
VOICE_MODES: tuple[VoiceMode, ...] = ("clone_profile", "builtin_voices")
QUANT_POLICIES: tuple[QuantPolicy, ...] = (
    "gguf",
    "checkpoint",
    "onnx",
    "binary",
    "post_quantize",
)

# Defaults by engine when BUILTIN_MODELS omit explicit capabilities.
_ENGINE_DEFAULTS: dict[str, dict[str, Any]] = {
    "qwen": {
        "install_mode": "shared_weights",
        "voice_mode": "clone_profile",
        "quant_policy": "gguf",
        "languages": ["en", "zh", "ja", "ko", "de", "fr", "ru", "pt", "es", "it"],
    },
    "chatterbox": {
        "install_mode": "shared_weights",
        "voice_mode": "clone_profile",
        "quant_policy": "gguf",
        "languages": ["en", "es", "fr", "de", "it", "pt", "ja", "ko", "zh", "ru", "ar", "hi", "nl", "pl", "tr"],
    },
    "cosyvoice3-tts": {
        "install_mode": "shared_weights",
        "voice_mode": "clone_profile",
        "quant_policy": "gguf",
        "languages": ["en", "zh", "ja", "ko", "de", "fr", "ru", "es", "it"],
    },
    "orpheus": {
        "install_mode": "shared_weights",
        "voice_mode": "builtin_voices",
        "quant_policy": "gguf",
        "languages": ["en", "de"],
    },
    "indextts": {
        "install_mode": "shared_weights",
        "voice_mode": "clone_profile",
        "quant_policy": "gguf",
        "languages": ["zh", "en"],
    },
    "omnivoice": {
        "install_mode": "shared_weights",
        "voice_mode": "clone_profile",
        "quant_policy": "gguf",
        "languages": ["en", "zh", "es", "fr", "de", "ja", "ko", "it", "pt", "ru"],
    },
    "voxcpm2-tts": {
        "install_mode": "shared_weights",
        "voice_mode": "clone_profile",
        "quant_policy": "gguf",
        "languages": ["en", "zh", "es", "fr", "de", "ja", "ko", "it", "pt", "ru"],
    },
    "phonon-40m-es": {
        "install_mode": "shared_weights",
        "voice_mode": "builtin_voices",
        "quant_policy": "gguf",
        "languages": ["es"],
    },
    "fish-s2-pro-gguf": {
        "install_mode": "shared_weights",
        "voice_mode": "builtin_voices",
        "quant_policy": "gguf",
        "languages": ["en", "zh", "ja", "de", "fr", "es", "ko", "ar", "ru", "nl", "it", "pl", "pt"],
    },
    "xtts": {
        "install_mode": "shared_weights",
        "voice_mode": "clone_profile",
        "quant_policy": "checkpoint",
        "languages": [
            "en", "es", "fr", "de", "it", "pt", "pl", "tr", "ru", "nl", "cs", "ar", "zh", "hu", "ko", "ja", "hi",
        ],
    },
    "f5-tts": {
        "install_mode": "per_language_checkpoint",
        "voice_mode": "clone_profile",
        "quant_policy": "checkpoint",
        "languages": [],  # filled per variant
    },
    "fish-audio": {
        "install_mode": "shared_weights",
        "voice_mode": "clone_profile",
        "quant_policy": "post_quantize",
        "languages": ["en", "zh", "ja", "de", "fr", "es", "ko", "ar", "ru", "nl", "it", "pl", "pt"],
    },
    "kokoro": {
        "install_mode": "shared_weights",
        "voice_mode": "builtin_voices",
        "quant_policy": "onnx",
        "languages": ["en", "es", "fr", "hi", "it", "ja", "pt", "zh"],
    },
    "piper": {
        "install_mode": "shared_weights",
        "voice_mode": "builtin_voices",
        "quant_policy": "onnx",
        "languages": ["es", "en", "de", "fr", "it", "pt", "ru", "nl", "pl"],
    },
    "espeak": {
        "install_mode": "shared_weights",
        "voice_mode": "builtin_voices",
        "quant_policy": "binary",
        "languages": ["es", "en", "de", "fr", "it", "pt", "ru", "nl", "pl"],
    },
    "sapi5": {
        "install_mode": "shared_weights",
        "voice_mode": "builtin_voices",
        "quant_policy": "binary",
        "languages": ["all", "es-ES", "en-US"],
    },
    "kitten": {
        "install_mode": "shared_weights",
        "voice_mode": "builtin_voices",
        "quant_policy": "onnx",
        "languages": [
            "en", "de", "es", "it", "pt", "ru", "hi", "fr", "da", "fi", "ja", "ko", "nl", "sv", "sw", "tr",
        ],
    },
    "faster-whisper": {
        "install_mode": "shared_weights",
        "voice_mode": "builtin_voices",
        "quant_policy": "checkpoint",
        "languages": [],
    },
    "parakeet": {
        "install_mode": "shared_weights",
        "voice_mode": "builtin_voices",
        "quant_policy": "gguf",
        "languages": [
            "en", "es", "fr", "de", "it", "pt", "nl", "pl", "ru", "uk", "cs", "sk",
            "sl", "hr", "bg", "ro", "hu", "el", "sv", "da", "fi", "et", "lv", "lt", "mt",
        ],
    },
    "moonshine": {
        "install_mode": "shared_weights",
        "voice_mode": "builtin_voices",
        "quant_policy": "gguf",
        "languages": ["en"],
    },
    "speech-cpp-dialogue": {
        "install_mode": "shared_weights",
        "voice_mode": "clone_profile",
        "quant_policy": "gguf",
        "languages": ["de", "en", "es", "fr", "ja", "ko", "pt", "ru", "zh"],
        "live_duplex": True,
        "live_text_injection": False,
        "supports_speak_first": True,
        "supports_barge_in": True,
        "audio_sample_rate": 24000,
    },
    "gguf-llm": {
        "install_mode": "shared_weights",
        "voice_mode": "builtin_voices",
        "quant_policy": "gguf",
        "languages": ["en", "es", "fr", "de", "it", "pt", "ja", "ko", "zh", "ru"],
        "live_duplex": False,
        "live_text_injection": True,
        "supports_speak_first": True,
        "supports_barge_in": True,
        "audio_sample_rate": 24000,
    },
}


class ParameterSpec(BaseModel):
    key: str
    label: str
    label_key: str = ""
    kind: ParameterKind = "string"
    group: ParameterGroup = "sampling"
    default: Any = None
    min: Optional[float] = None
    max: Optional[float] = None
    step: Optional[float] = None
    choices: list[str] = Field(default_factory=list)
    steers: bool = True
    mutable_live: bool = False


class ModelCapabilities(BaseModel):
    install_mode: InstallMode = "shared_weights"
    voice_mode: VoiceMode = "clone_profile"
    quant_policy: QuantPolicy = "checkpoint"
    languages: list[str] = Field(default_factory=list)
    live_duplex: bool = False
    live_text_injection: bool = False
    supports_speak_first: bool = False
    supports_barge_in: bool = False
    audio_sample_rate: int = 24000


def defaults_for_engine(engine: str) -> ModelCapabilities:
    raw = _ENGINE_DEFAULTS.get(engine, {})
    return ModelCapabilities(
        install_mode=raw.get("install_mode", "shared_weights"),
        voice_mode=raw.get("voice_mode", "clone_profile"),
        quant_policy=raw.get("quant_policy", "checkpoint"),
        languages=list(raw.get("languages", [])),
        live_duplex=bool(raw.get("live_duplex", False)),
        live_text_injection=bool(raw.get("live_text_injection", False)),
        supports_speak_first=bool(raw.get("supports_speak_first", False)),
        supports_barge_in=bool(raw.get("supports_barge_in", False)),
        audio_sample_rate=int(raw.get("audio_sample_rate", 24000)),
    )


def capabilities_from_spec(spec: dict[str, Any]) -> ModelCapabilities:
    """Merge explicit catalog fields with engine defaults."""
    base = defaults_for_engine(str(spec.get("engine", "")))
    langs = spec.get("languages")
    if langs is None:
        langs = base.languages
    return ModelCapabilities(
        install_mode=spec.get("install_mode", base.install_mode),
        voice_mode=spec.get("voice_mode", base.voice_mode),
        quant_policy=spec.get("quant_policy", base.quant_policy),
        languages=[str(x) for x in langs],
        live_duplex=bool(spec.get("live_duplex", base.live_duplex)),
        live_text_injection=bool(spec.get("live_text_injection", base.live_text_injection)),
        supports_speak_first=bool(spec.get("supports_speak_first", base.supports_speak_first)),
        supports_barge_in=bool(spec.get("supports_barge_in", base.supports_barge_in)),
        audio_sample_rate=int(spec.get("audio_sample_rate", base.audio_sample_rate)),
    )


def default_parameter_schema_for_engine(engine: str) -> list[ParameterSpec]:
    """Declarative parameter schema for dynamic Custom modal & live Settings drawer."""
    eng = (engine or "").strip().lower()
    if eng == "speech-cpp-dialogue":
        return [
            ParameterSpec(
                key="name", label="Character Name", label_key="live.param.name",
                kind="string", group="identity", default="", steers=True, mutable_live=False,
            ),
            ParameterSpec(
                key="persona", label="Persona / Style", label_key="live.param.persona",
                kind="text", group="identity", default="", steers=True, mutable_live=False,
            ),
            ParameterSpec(
                key="gender", label="Gender", label_key="live.param.gender",
                kind="enum", group="identity", default="", choices=["", "female", "male"], steers=True, mutable_live=False,
            ),
            ParameterSpec(
                key="other_name", label="User Name", label_key="live.param.otherName",
                kind="string", group="context", default="", steers=True, mutable_live=False,
            ),
            ParameterSpec(
                key="relationship", label="Relationship", label_key="live.param.relationship",
                kind="string", group="context", default="", steers=True, mutable_live=False,
            ),
            ParameterSpec(
                key="situation", label="Situation", label_key="live.param.situation",
                kind="text", group="context", default="", steers=True, mutable_live=False,
            ),
            ParameterSpec(
                key="language", label="Language", label_key="live.param.language",
                kind="enum", group="context", default="auto",
                choices=["auto", "de", "en", "es", "fr", "ja", "ko", "pt", "ru", "zh"],
                steers=True, mutable_live=False,
            ),
            ParameterSpec(
                key="backchannel", label="Backchannel Frequency", label_key="live.param.backchannel",
                kind="enum", group="turn_taking", default="mid", choices=["low", "mid", "high"],
                steers=True, mutable_live=False,
            ),
            ParameterSpec(
                key="speak_first", label="Speak First", label_key="live.param.speakFirst",
                kind="bool", group="turn_taking", default=False, steers=True, mutable_live=False,
            ),
            ParameterSpec(
                key="max_seconds", label="Max Session Seconds", label_key="live.param.maxSeconds",
                kind="float", group="system", default=120, min=10, max=3600, step=10,
                steers=True, mutable_live=False,
            ),
            ParameterSpec(
                key="temperature", label="Temperature", label_key="live.param.temperature",
                kind="float", group="sampling", default=0.7, min=0.0, max=2.0, step=0.05,
                steers=True, mutable_live=False,
            ),
            ParameterSpec(
                key="top_k", label="Top K", label_key="live.param.topK",
                kind="int", group="sampling", default=25, min=0, max=248320, step=1,
                steers=True, mutable_live=False,
            ),
            ParameterSpec(
                key="top_p", label="Top P", label_key="live.param.topP",
                kind="float", group="sampling", default=1.0, min=0.05, max=1.0, step=0.05,
                steers=True, mutable_live=False,
            ),
            ParameterSpec(
                key="guidance_scale", label="Guidance Scale", label_key="live.param.guidanceScale",
                kind="float", group="sampling", default=1.5, min=1.0, max=2.0, step=0.05,
                steers=True, mutable_live=False,
            ),
            ParameterSpec(
                key="eop_bias", label="EOP Bias", label_key="live.param.eopBias",
                kind="float", group="turn_taking", default=0.0, min=-10000.0, max=10000.0, step=0.5,
                steers=True, mutable_live=False,
            ),
            ParameterSpec(
                key="seed", label="Seed", label_key="live.param.seed",
                kind="int", group="sampling", default=None, min=0, max=9007199254740991, step=1,
                steers=True, mutable_live=False,
            ),
            ParameterSpec(
                key="voice", label="Reference Voice", label_key="live.param.voice",
                kind="voice_ref", group="voice", default="", steers=True, mutable_live=False,
            ),
        ]
    if eng in ("gguf-llm", "live_call"):
        return [
            ParameterSpec(
                key="system_prompt", label="System Prompt", label_key="live.param.systemPrompt",
                kind="text", group="identity", default="", steers=True, mutable_live=True,
            ),
            ParameterSpec(
                key="temperature", label="Temperature", label_key="live.param.temperature",
                kind="float", group="sampling", default=0.7, min=0.0, max=2.0, step=0.05,
                steers=True, mutable_live=True,
            ),
            ParameterSpec(
                key="top_p", label="Top P", label_key="live.param.topP",
                kind="float", group="sampling", default=0.9, min=0.05, max=1.0, step=0.05,
                steers=True, mutable_live=True,
            ),
            ParameterSpec(
                key="max_tokens", label="Max Tokens", label_key="live.param.maxTokens",
                kind="int", group="sampling", default=256, min=16, max=4096, step=16,
                steers=True, mutable_live=True,
            ),
            ParameterSpec(
                key="speak_first", label="Speak First", label_key="live.param.speakFirst",
                kind="bool", group="turn_taking", default=False, steers=True, mutable_live=False,
            ),
        ]
    return []


def resolve_quant(quants: list[Any], quant_id: Optional[str] = None) -> Any | None:
    """Pick a quant option by id, else recommended, else first."""
    if not quants:
        return None
    if quant_id:
        for q in quants:
            qid = q.id if hasattr(q, "id") else q.get("id")
            if qid == quant_id:
                return q
    for q in quants:
        rec = q.recommended if hasattr(q, "recommended") else q.get("recommended", False)
        if rec:
            return q
    return quants[0]


def languages_for_engine(engine: str, spec: dict[str, Any] | None = None) -> list[str]:
    if spec is not None:
        return capabilities_from_spec(spec).languages
    return defaults_for_engine(engine).languages


def is_language_ready(
    family_id: str,
    language: str,
    installed_languages: dict[str, list[str]],
) -> bool:
    ready = installed_languages.get(family_id) or []
    return language in ready


def resolve_install_target(
    *,
    install_mode: InstallMode,
    family_id: str,
    model_id: str,
    language: Optional[str],
) -> dict[str, str]:
    """Describe what an Install click should download for this mode."""
    if install_mode == "per_language_checkpoint":
        if not language:
            raise ValueError("language is required for per_language_checkpoint installs")
        return {
            "mode": install_mode,
            "family_id": family_id,
            "model_id": model_id,
            "language": language,
            "unit": "language_checkpoint",
        }
    if install_mode == "voices_pack":
        if not language:
            raise ValueError("language is required for voices_pack installs")
        return {
            "mode": install_mode,
            "family_id": family_id,
            "model_id": model_id,
            "language": language,
            "unit": "voice_pack",
        }
    return {
        "mode": install_mode,
        "family_id": family_id,
        "model_id": model_id,
        "language": language or "",
        "unit": "shared_weights",
    }


def uninstall_language_pack(
    *,
    models_root: Path,
    install_mode: InstallMode,
    family_id: str,
    language: str,
    catalog_specs: list[dict[str, Any]],
) -> list[str]:
    """
    Remove on-disk language units. Returns deleted paths (as strings).

    - per_language_checkpoint: delete install dirs of catalog entries whose
      languages list is exactly that language (or contains only it as primary).
    - voices_pack: delete voice pack files matching the language under the family dir.
    - shared_weights: no-op (remove whole model via existing delete).
    """
    deleted: list[str] = []
    lang = language.strip().lower()
    fam = (family_id or "").strip().lower()
    if not lang:
        raise ValueError("language is required")
    if not re.fullmatch(r"[a-z0-9][a-z0-9._-]*", fam):
        raise ValueError(f"Unsafe family_id: {family_id}")
    if not re.fullmatch(r"[a-z]{2,3}(?:-[a-z0-9]{2,8})?", lang):
        raise ValueError(f"Unsafe language code: {language}")
    family_id = fam
    tts_root = (models_root / "tts").resolve()

    def _safe_within_tts(candidate: Path) -> bool:
        try:
            resolved = candidate.resolve()
            return resolved != tts_root and resolved.is_relative_to(tts_root)
        except (OSError, ValueError):
            return False

    if install_mode == "shared_weights":
        return deleted

    if install_mode == "per_language_checkpoint":
        for spec in catalog_specs:
            if spec.get("family_id") != family_id:
                continue
            caps = capabilities_from_spec(spec)
            if caps.install_mode != "per_language_checkpoint":
                continue
            langs = [x.lower() for x in caps.languages]
            # Match variants tagged for this language (e.g. f5-tts-spanish → ["es"]).
            if lang not in langs:
                continue
            if len(langs) > 1 and langs != [lang]:
                # Multi-lang shared checkpoint: skip (use full model remove).
                continue
            for name in spec.get("dir_names", [spec["id"]]):
                target = models_root / "tts" / name
                if target.is_dir() and _safe_within_tts(target):
                    import shutil

                    shutil.rmtree(target, ignore_errors=True)
                    deleted.append(str(target))
        return deleted

    # voices_pack
    family_dir = models_root / "tts" / family_id
    if not family_dir.is_dir() or not _safe_within_tts(family_dir):
        return deleted
    patterns = [
        f"voices_{lang}.npz",
        f"voices_{lang}.bin",
        f"voices/{lang}",
    ]
    # Kokoro-style voice prefix: e=es, a=en-US, etc. — leave file wipe to Fase 2 mapping;
    # here remove obvious packs and lang subdirs.
    for pat in patterns:
        path = family_dir / pat
        if not _safe_within_tts(path):
            continue
        if path.is_file():
            path.unlink(missing_ok=True)
            deleted.append(str(path))
        elif path.is_dir():
            import shutil

            shutil.rmtree(path, ignore_errors=True)
            deleted.append(str(path))
    # Piper locale folders: es/es_ES/...
    for child in family_dir.iterdir():
        if child.is_dir() and _safe_within_tts(child) and (
            child.name == lang or child.name.startswith(f"{lang}_") or child.name.startswith(f"{lang}-")
        ):
            import shutil

            shutil.rmtree(child, ignore_errors=True)
            deleted.append(str(child))
    return deleted


def resolve_runtime_envs_root(app_root: Path) -> Path:
    """Canonical runtime/envs with legacy .venvs read fallback."""
    canonical = app_root / "runtime" / "envs"
    legacy = app_root / ".venvs"
    if canonical.is_dir():
        return canonical
    if legacy.is_dir():
        return legacy
    return canonical


def resolve_runtime_python(app_root: Path, family: str, *, windows: bool) -> Path:
    """Resolve each environment independently during partial runtime upgrades."""
    roots = [app_root / "runtime" / "envs", app_root / ".venvs"]
    families = ["pytts", family] if family in {"xtts", "f5", "fish", "kitten"} else [family]
    suffix = ("Scripts", "python.exe") if windows else ("bin", "python")
    for name in families:
        for root in roots:
            candidate = root.joinpath(name, *suffix)
            if candidate.is_file():
                return candidate
    bundled = app_root / "runtime" / "python" / ("python.exe" if windows else "bin/python3")
    if family == "stt" and bundled.is_file():
        return bundled
    return roots[0].joinpath(family, *suffix)
