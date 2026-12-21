import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from backend.orchestrator.history_local_stt import transcribe_local


class TestHistoryLocalSTT(unittest.TestCase):
    def test_two_lanes_and_local_only(self):
        with tempfile.TemporaryDirectory() as tmp:
            local = Path(tmp)
            for name in ("model.bin", "config.json", "tokenizer.json", "preprocessor_config.json"):
                (local / name).write_bytes(b"synthetic")
            seen = []

            class FakeModel:
                def __init__(self, path, **opts):
                    assert Path(path) == local.resolve()
                    assert opts == dict(device="cpu", compute_type="int8", local_files_only=True)

                def transcribe(self, path, **opts):
                    seen.append((Path(path).stem, opts))
                    return [SimpleNamespace(start=0.25, end=1.5, text=Path(path).stem)], SimpleNamespace(language="es", duration=2)

            with patch.dict(sys.modules, faster_whisper=SimpleNamespace(WhisperModel=FakeModel)):
                for lane in ("local", "remote"):
                    path = local / f"{lane}.wav"
                    path.write_bytes(b"synthetic")
                    self.assertEqual(transcribe_local(local, path)["segments"], [{"start": 0.25, "end": 1.5, "text": lane}])
                self.assertEqual(seen, [(lane, {"language": None, "vad_filter": True}) for lane in ("local", "remote")])
                (local / "tokenizer.json").unlink()
                with self.assertRaisesRegex(ValueError, "tokenizer"):
                    transcribe_local(local, path)
                self.assertEqual(len(seen), 2)

    def test_rejects_unc_before_filesystem_resolve(self):
        with patch("backend.orchestrator.history_local_stt.Path.resolve") as mock_resolve:
            with self.assertRaisesRegex(ValueError, "Network paths"):
                transcribe_local(r"\\server\share\model", r"C:\tmp\a.wav")
            with self.assertRaisesRegex(ValueError, "Network paths"):
                transcribe_local(r"C:\tmp\model", r"//server/share/a.wav")
            mock_resolve.assert_not_called()
