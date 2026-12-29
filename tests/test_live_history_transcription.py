import io
from pathlib import Path
import tempfile
import unittest
import wave
from backend.orchestrator.live_history_transcription import transcribe_live_tracks

def wav(first, second):
    out = io.BytesIO()
    with wave.open(out, "wb") as wf:
        wf.setparams((1, 2, 8000, 0, "NONE", ""))
        wf.writeframes(first * 120000 + second * 8000)
    return out.getvalue()

class HistoryTracksTest(unittest.TestCase):
    def test_aligned_offline_tracks(self):
        silence = bytes(2)
        with tempfile.TemporaryDirectory() as tmp:
            def fake(path):
                with wave.open(str(path), "rb") as f:
                    return str(f.readframes(1)[0])
            user = wav(bytes([1, 0]), silence)
            assistant = wav(silence, bytes([2, 0]))
            result = transcribe_live_tracks(user, assistant, Path(tmp), fake)
            self.assertEqual([(r["speaker"], r["startSeconds"], r["endSeconds"], r["text"]) for r in result["segments"]],
                             [("user", 0, 15, "1"), ("assistant", 15, 16, "2")])
            self.assertEqual(list(Path(tmp).iterdir()), [])
            with self.assertRaises(ValueError):
                transcribe_live_tracks(user, assistant[:-3], Path(tmp), fake)
