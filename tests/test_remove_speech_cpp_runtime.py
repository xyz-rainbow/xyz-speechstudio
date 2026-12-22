from pathlib import Path
import tempfile
import threading
import unittest

from backend.orchestrator.runtimes.manager import ManagedRuntimeManager, RuntimeInstallJob


class RemoveSpeechCppTest(unittest.TestCase):
    def test_only_user_runtime_and_no_active_install(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            manager = ManagedRuntimeManager(app_root=root / "app", data_dir=root / "data")
            user = manager.user_runtime_dir("speech.cpp")
            bundled = manager.bundled_runtime_dir("speech.cpp")
            model = root / "data" / "models" / "model.gguf"
            for f in (user / "runtime_meta.json", bundled / "speech-server.exe", model):
                f.parent.mkdir(parents=True, exist_ok=True)
                f.write_bytes(b"fake")
            manager._jobs["active"] = RuntimeInstallJob(job_id="active", engine="speech.cpp", status="cancelled")
            manager._cancels["active"] = threading.Event()
            with self.assertRaises(RuntimeError):
                manager.uninstall_speech_cpp()
            self.assertTrue(user.is_dir())
            manager._cancels.clear()
            self.assertTrue(manager.can_uninstall_speech_cpp())
            self.assertTrue(manager.uninstall_speech_cpp())
            self.assertFalse(manager.uninstall_speech_cpp())
            self.assertFalse(manager.can_uninstall_speech_cpp())
            self.assertTrue((bundled / "speech-server.exe").exists())
            self.assertTrue(model.exists())
