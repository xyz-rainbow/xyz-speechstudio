"""Opt-in local Phonon CPU smoke adapter. Not registered with Speech Studio."""
from pathlib import Path
import math
import os
import subprocess
import sys
import tempfile
import wave

MAX_WAV = 24_000 * 2 * 120 + 65536


def _hidden_subprocess_kwargs() -> dict:
    if sys.platform != "win32":
        return {}
    kwargs: dict = {"creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0)}
    if hasattr(subprocess, "STARTUPINFO"):
        si = subprocess.STARTUPINFO()
        si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
        si.wShowWindow = subprocess.SW_HIDE
        kwargs["startupinfo"] = si
    return kwargs


def _local(path: Path, *, folder: bool = False) -> Path:
    if not path.is_absolute() or str(path).startswith(("\\\\", "//")):
        raise ValueError("Expected an explicit local absolute path")
    path = path.resolve(strict=True)
    if str(path).startswith(("\\\\", "//")) or not (path.is_dir() if folder else path.is_file()):
        raise ValueError("Invalid local asset")
    return path


def synthesize_local_phonon(executable: Path, model_dir: Path, voice: Path,
                            test_dir: Path, text: str, *, timeout: float = 45,
                            runner=subprocess.run) -> bytes:
    exe, model, embedding, work = (_local(executable), _local(model_dir, folder=True),
                                    _local(voice), _local(test_dir, folder=True))
    if exe.name.lower() not in {"ptts.exe", "ptts"} or embedding.suffix.lower() != ".safetensors":
        raise ValueError("Expected ptts and a local voice embedding")
    if not text.strip() or len(text.encode("utf-8")) > 1600 or not math.isfinite(timeout) or not 1 <= timeout <= 90:
        raise ValueError("Invalid text or timeout")
    for name in ("config.json", "tokenizer.json", "model.q8.gguf"):
        asset = _local(model / name)
        if not asset.is_relative_to(model) or not 0 < asset.stat().st_size <= 250_000_000:
            raise ValueError("Missing or invalid model asset")
    with (model / "model.q8.gguf").open("rb") as f:
        if f.read(4) != b"GGUF":
            raise ValueError("Unsupported weight format")
    env = {k: v for k, v in os.environ.items() if k.upper() not in {"HF_TOKEN", "HUGGING_FACE_HUB_TOKEN"}}
    env.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1")
    with tempfile.TemporaryDirectory(prefix="phonon-smoke-", dir=work) as temp:
        folder = Path(temp)
        input_file = folder / "input.txt"
        output = folder / "speech.wav"
        input_file.write_text(text, encoding="utf-8")
        runner([str(exe), "--model", str(model), "--lang", "es", "--quant", "q8",
                "--device", "cpu", "--threads", "2", "--voice", str(embedding),
                "--file", str(input_file), "-o", str(output)], cwd=folder, env=env,
               timeout=timeout, check=True, shell=False, stdin=subprocess.DEVNULL,
               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
               **_hidden_subprocess_kwargs())
        if not output.is_file() or output.is_symlink() or not 44 < output.stat().st_size <= MAX_WAV:
            raise ValueError("Invalid or oversized WAV")
        with wave.open(str(output), "rb") as wav:
            frames = wav.getnframes()
            if (wav.getnchannels(), wav.getframerate(), wav.getsampwidth()) != (1, 24000, 2) or not 0 < frames <= 2_880_000:
                raise ValueError("Expected 24 kHz mono PCM16")
            samples = wav.readframes(frames)
            if len(samples) != frames * 2 or not any(samples):
                raise ValueError("WAV is silent or truncated")
        return output.read_bytes()
