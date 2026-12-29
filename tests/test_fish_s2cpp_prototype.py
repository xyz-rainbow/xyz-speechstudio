import subprocess
import sys
import tempfile
import unittest
import wave
from pathlib import Path
from unittest.mock import patch
from backend.orchestrator.fish_s2cpp_prototype import synthesize

class S2PrototypeTest(unittest.TestCase):
    def test_synthetic_success_failure_and_cleanup(self):
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            exe, model, tokens = (d / name for name in ("s2.exe", "s2-pro-q4_k_m.gguf", "tokenizer.json"))
            exe.touch()
            model.write_bytes(b"GGUF")
            tokens.write_text("{}")
            seen = []
            def fake_run(argv, **kw):
                output = Path(argv[argv.index("--output")+1])
                seen.append(output)
                self.assertFalse(kw["shell"])
                self.assertIs(kw["stdin"], subprocess.DEVNULL)
                if sys.platform == "win32":
                    self.assertEqual(kw["creationflags"], getattr(subprocess, "CREATE_NO_WINDOW", 0))
                    if hasattr(subprocess, "STARTUPINFO"):
                        si = kw.get("startupinfo")
                        self.assertIsNotNone(si)
                        self.assertTrue(si.dwFlags & subprocess.STARTF_USESHOWWINDOW)
                        self.assertEqual(si.wShowWindow, subprocess.SW_HIDE)
                self.assertEqual(argv[argv.index("--text")+1], 'Literal & "prueba"')
                self.assertNotIn("--cuda", argv)
                self.assertEqual(argv[argv.index("--gpu-layers")+1], "0")
                with wave.open(str(output), "wb") as f:
                    f.setparams((1, 2, 44100, 0, "NONE", "not compressed"))
                    f.writeframes(b"\0\0"*10)
            with patch("subprocess.run", side_effect=fake_run):
                self.assertTrue(synthesize(exe, model, tokens, 'Literal & "prueba"').startswith(b"RIFF"))
            self.assertFalse(seen[0].exists())
            with patch("subprocess.run", side_effect=subprocess.TimeoutExpired([], 2)):
                with self.assertRaises(RuntimeError):
                    synthesize(exe, model, tokens, "timeout", timeout=2)
            with patch("subprocess.run"):
                with self.assertRaises(ValueError):
                    synthesize(exe, model, tokens, "invalid output", cuda_layers=10)
