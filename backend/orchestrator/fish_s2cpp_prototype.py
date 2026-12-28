"""Opt-in, unintegrated s2.cpp CLI prototype; supply trusted compatible local artifacts."""
from pathlib import Path
import math
import subprocess
import sys
import tempfile
import wave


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

def _file(value):
    path = Path(value)
    if not path.is_absolute() or not path.is_file() or str(path).startswith(("//", "\\\\")):
        raise ValueError("Expected an explicit absolute local file")
    path = path.resolve(strict=True)
    if str(path).startswith(("//", "\\\\")):
        raise ValueError("Expected an explicit absolute local file")
    return path

def synthesize(executable, weights, tokenizer, text, *, timeout=180, cuda_layers=0):
    """Return validated PCM WAV bytes. No connection, registry, or model fallback."""
    exe, model, tokens = map(_file, (executable, weights, tokenizer))
    if exe.name.casefold() not in ("s2", "s2.exe") or model.name.casefold() != "s2-pro-q4_k_m.gguf" or tokens.name != "tokenizer.json":
        raise ValueError("Expected s2 executable and bundled S2 Pro Q4_K_M with tokenizer.json")
    with model.open("rb") as f:
        if f.read(4) != b"GGUF":
            raise ValueError("Invalid GGUF header")
    if not isinstance(text,str) or not text.strip() or "\0" in text or len(text)>3000:
        raise ValueError("Expected 1–3000 text characters and no NUL")
    if type(cuda_layers) is not int or not 0 <= cuda_layers <= 10 or not math.isfinite(timeout) or not 1 <= timeout <= 600:
        raise ValueError("Invalid layers or timeout")
    with tempfile.TemporaryDirectory(prefix="speechstudio-s2-") as tmp:
        out = Path(tmp) / "speech.wav"
        argv = [str(exe), "--model", str(model), "--tokenizer", str(tokens), "--text", text,
                "--output", str(out), "--gpu-layers", str(cuda_layers), "--codec-cpu"]
        if cuda_layers:
            argv += ["--cuda", "0"]
        try:
            subprocess.run(argv, cwd=tmp, check=True, timeout=timeout, shell=False,
                           stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                           **_hidden_subprocess_kwargs())
        except (subprocess.SubprocessError, OSError):
            raise RuntimeError("Local S2 synthesis failed or timed out") from None
        try:
            if not 44 < out.stat().st_size <= 128 * 1024 * 1024:
                raise ValueError("Unexpected WAV size")
            with wave.open(str(out), "rb") as wav:
                ch, width, rate, n, _, _ = wav.getparams()
                if ch != 1 or width != 2 or rate != 44100 or not n or len(wav.readframes(n)) != n * ch * width:
                    raise ValueError("Unexpected or incomplete S2 WAV")
            return out.read_bytes()
        except (OSError, EOFError, wave.Error):
            raise ValueError("Missing or invalid S2 WAV") from None
