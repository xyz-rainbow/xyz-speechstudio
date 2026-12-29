from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import wave

from backend.orchestrator.runtimes.phonon_prototype import synthesize_local_phonon


class PhononPrototypeTests(unittest.TestCase):
    def test_mock_cpu_local_only(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            exe, voice, model = root / "ptts.exe", root / "voice.safetensors", root / "model"
            model.mkdir()
            exe.touch()
            voice.touch()
            for name, data in (("config.json", b"{}"), ("tokenizer.json", b"{}"), ("model.q8.gguf", b"GGUF")):
                (model / name).write_bytes(data)

            def runner(argv, **flags):
                self.assertFalse(flags["shell"])
                self.assertIs(flags["stdin"], subprocess.DEVNULL)
                if sys.platform == "win32":
                    self.assertEqual(flags["creationflags"], getattr(subprocess, "CREATE_NO_WINDOW", 0))
                    if hasattr(subprocess, "STARTUPINFO"):
                        si = flags.get("startupinfo")
                        self.assertIsNotNone(si)
                        self.assertTrue(si.dwFlags & subprocess.STARTF_USESHOWWINDOW)
                        self.assertEqual(si.wShowWindow, subprocess.SW_HIDE)
                self.assertEqual(flags["env"]["HF_HUB_OFFLINE"], "1")
                self.assertTrue(Path(argv[argv.index("--model") + 1]).samefile(model))
                self.assertEqual(argv[argv.index("--device") + 1], "cpu")
                self.assertEqual(Path(argv[argv.index("--file") + 1]).read_text(encoding="utf-8"), "Hola; prueba.")
                with wave.open(argv[-1], "wb") as audio:
                    audio.setparams((1, 2, 24000, 0, "NONE", ""))
                    audio.writeframes(b"\x01\x00" * 40)

            data = synthesize_local_phonon(exe, model, voice, root, "Hola; prueba.", runner=runner)
            self.assertTrue(data.startswith(b"RIFF"))
            self.assertEqual(len(list(root.glob("phonon-smoke-*"))), 0)
            (model / "tokenizer.json").unlink()
            with self.assertRaises(FileNotFoundError):
                synthesize_local_phonon(exe, model, voice, root, "Hola.", runner=runner)


if __name__ == "__main__":
    unittest.main()
