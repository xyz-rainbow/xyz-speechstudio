**English** | [Español](README.es.md)

# Speech Studio

Local Windows desktop app for text-to-speech, voice cloning, and transcription — published by **Rainbow Technology**.

The current published release is **[v0.3.0](https://github.com/xyz-rainbow/xyz-speechstudio/releases/tag/v0.3.0)**, with Windows Setup, Linux AMD64 DEB and macOS Intel/Apple Silicon DMG packages. The Windows installer bundles standalone Python and CrispASR CPU without requiring system Python or `uv`. See the [current delivery plan](docs/roadmap/continuidad-qwen.md) and [platform matrix](docs/roadmap/platform-delivery-matrix.md) for verified coverage and open gates.

[![CI](https://github.com/xyz-rainbow/xyz-speechstudio/actions/workflows/ci.yml/badge.svg)](https://github.com/xyz-rainbow/xyz-speechstudio/actions/workflows/ci.yml) [![Latest release](https://img.shields.io/github/v/release/xyz-rainbow/xyz-speechstudio?style=flat-square&color=39ff14)](https://github.com/xyz-rainbow/xyz-speechstudio/releases/latest) [![License: Proprietary](https://img.shields.io/badge/license-Proprietary-red?style=flat-square)](LICENSE) [![Windows](https://img.shields.io/badge/platform-Windows-0078d4?style=flat-square&logo=windows&logoColor=white)](https://www.microsoft.com/windows) [![Tauri](https://img.shields.io/badge/Tauri-2-24c8db?style=flat-square&logo=tauri&logoColor=white)](https://tauri.app/) [![Python](https://img.shields.io/badge/Python-3.12-3776ab?style=flat-square&logo=python&logoColor=white)](https://www.python.org/)

Speech Studio is a [Tauri 2](https://tauri.app/) desktop shell (React + TypeScript + Rust) paired with a Python FastAPI orchestrator, bundled **[CrispASR](https://github.com/CrispStrobe/CrispASR)** (C++ CPU/CUDA, persistent `--server` VRAM mode), optional **`pytts`** Python environment, and native CPU **eSpeak NG** (`espeakng-loader`). Windows 10/11 (x64) is the primary platform; Linux and macOS packages are also published. Native capture, UI Automation and engine availability vary by platform.

![Speech Studio banner](docs/assets/banner.svg)

![Speech Studio interface](docs/assets/screenshot.png)

## Studio sections

The proposed navigation brings the complete audio workflow into one studio. Transcriber and the currently separate Subtitles tab are planned to become one section with Files and Live modes. The table distinguishes features already present from planned sections and expansions; planned features are not yet part of the current release.

| Section | Purpose | Features and direction | Status |
| --- | --- | --- | --- |
| **Synthesize** | Text to speech | Text editor, model/voice/language selection, chunked generation, playback and audio export. | Available |
| **Reader** | Listen to documents and long texts | PDF/EPUB/TXT/DOCX import, synchronized highlighting, chapters, bookmarks, speed, voice and resume position. | Planned |
| **Live** | Real-time voice conversations | Voice calls, conversation profiles, duplex audio, Infinity, optional memory, captions and history. Additional conversational providers are planned. | Available · expanding |
| **Transcriber** | Audio to text, from files or live | **Files:** local/external STT, timestamps, editing/export. **Live:** desktop audio capture, real-time captions and floating overlay. Planned: unified screen, speaker identification where supported, optional translation and expanded history/export. | Available as two sections · unification planned |
| **Editor** | Build complete audio projects | Multitrack timeline, clips, multiple narrators, generated/imported audio, transitions, effects, mixing, captions and final export. | Planned |
| **Crafter** | Process and transform audio | Format conversion, trimming, joining, normalization, silence removal, voice isolation and batch operations. Preserve source files. | Planned |
| **Persona** | Discover voices | Voice catalog, previews and language/provider filters; a unified multi-provider catalog and favorites are planned. | Available · expanding |
| **Profiles** | Manage my custom voices | Create, clone, design, edit and preview voice profiles; import and share where supported. | Available |
| **Models** | Manage engines and connections | Live/STT/TTS/LLM catalogs, installation, quantization, VRAM, Explore Hub and local/endpoint choices. A dedicated **Providers** area is planned here (not a separate sidebar tab). | Available · expanding |
| **Settings** | Configure Speech Studio | Appearance, audio, local storage, device selection, shortcuts, privacy, updates and diagnostics; optional account sign-in is planned. | Available · expanding |

**Workflow:** Synthesize → Reader → Live → Transcriber → Editor → Crafter → Persona → Profiles; Models and Settings remain at the bottom of the sidebar.

Providers will expose their complete supported voice and language catalogs, with explicit capabilities, authentication, remote processing and quota information. Local workflows will remain usable without an account. A shared local audio library and direct **Send to…** actions are planned, so the user can move between sections without repeated exports/imports or unnecessary file copies. For example: send a transcript to Reader, synthesized audio to Editor, a voice from Persona to Profiles, or an edited clip to Crafter. Handoffs will preserve relevant metadata and original files; remote processing remains explicit.

![Architecture: Tauri shell, orchestrator, and workers](docs/assets/architecture.svg)

![Flow from bootstrap to synthesis](docs/assets/flow.svg)

## Features

- **TTS Studio (`Synthesize`)** — sentence- and word-aware section chunking with progressive background prefetching so long texts start playing faster; shared loading-bar / `<ChunkedAudioPlayer>` slot (timeline buffer, seek, volume/mute, cyclic speed `0.75x–3x`, sanitized output filenames); red/rose **Stop** button cancelling backend generation (`POST /api/tts/cancel`); lime-green `FloatingPlaybackIsland` when navigating to other tabs; Smart Save WAV concatenation into `outputs_dir`; and automatic ephemeral `data/tmp/play_session/` cleanup.
- **Voice profiles (`Profiles`) & Persona** — identity-first profiles (TTS engine is chosen in **Synthesize**, not per card): non-destructive reference audio with fragment waveform selection, Play/STT on the range, **Apply** without mutating the original, Ready vs Adjust for long clips, **Custom (VoiceDesign)** via Qwen3-TTS VoiceDesign, and **Persona** discovery for local/k3s library installs with SHA-256 verification. Synthesize lists any cloning profile regardless of legacy `engine` tag and lets synthesis language (including **Auto**) differ from the profile language. Also includes standalone **`xyz-Ioquendo`** voice-pack selection in Synthesize backed by Qwen3-TTS Base (vertical 2-voice sample bundled; full pack held pending license review).
- **Transcriber** — transcribe `.wav`, `.mp3`, `.m4a`, `.flac`, or `.opus` files using local CrispASR **Whisper** / `faster-whisper` (with selectable `int8`, `int8_float16`, `float16` compute modes) or external STT endpoints, returning full text + timestamped segments with auto language detection, cancellation (`/api/stt/cancel`), and an explicit clear (`×`) action. Local ONNX Parakeet/Moonshine checkpoints remain blocked from activation until CrispASR/ONNX runtime support lands.
- **Live Captions (`Subtitles`)** — Discord-style paginated `2×2` window picker (`WindowPickerModal`), safe window enumeration (`spawn_blocking` + `IsHungAppWindow`), Windows WASAPI process-loopback PCM capture, and an overlay streaming captions from the selected STT backend.
- **Models & Hub** — grouped **Featured** catalog with multi-quantization installation, switching, and safe deletion preserving shared weights, unified GGUF paths for **Piper** and **Kokoro**, honest gating of `post_quantize` / non-supported runtimes, **Explore Hub** live Hugging Face search, **Import** from Hugging Face / ModelScope / URLs / local files, and **`CrispASR | Python`** runtime toggles.
- **Global CLI (`speechstudio`)** — connects to a running backend via `data/runtime.json` or spins up a temporary headless orchestrator (`play`, `status`, `models`, `profiles`, `transcribe`, `config`, `endpoints`, `--json`).
- **Optional OpenAI-compatible Local API & External Endpoints** — `POST /v1/audio/speech` (supporting user profiles and `pack:xyz-ioquendo/...` voices) and `POST /v1/audio/transcriptions` (`127.0.0.1` or `0.0.0.0` with required Bearer token), plus presets for OpenAI, Groq, ElevenLabs, and Deepgram with connection testing and cURL snippet generation.
- **Desktop shell & Update** — resizable/maximizable window (`880×580` default), system tray, close confirmation popup (**Minimize App** vs **Close & Shut Down**), system autostart toggle, NVIDIA VRAM meter, GPU/CPU device toggles, global UI Automation read-selection hotkey, architecture-aware verified release updater (**launched** vs **completed** feedback), and download toast alerts via `scripts/notify.ps1`.

### TTS & STT engines

| Runtime | Engines | Notes |
| --- | --- | --- |
| **CrispASR** (C++ CPU bundled; optional CUDA via installer/in-app fetch) | **Qwen3-TTS** (`1.7B Base`, `0.6B Base`, `CustomVoice`, `VoiceDesign`), **Kokoro 82M** (GGUF), **Piper** (GGUF), **Chatterbox / Turbo**, **CosyVoice3 0.5B**, **IndexTTS 1.5**, **Orpheus 3B**, **Whisper** (GGML) | Persistent `--server` mode frees VRAM on **Eject**; `xyz-Ioquendo` uses Qwen3-TTS Base references (`manifest.vertical.v1.json` bundled for vertical verification) |
| **Optional Python (`pytts` / `faster-whisper`)** | **Coqui XTTS v2**, **F5-TTS**, **Fish Speech 1.5**, **KittenTTS 2 Mini**, **faster-whisper** (`int8` / `int8_float16` / `float16`) | Uninstalled `post_quantize` / ONNX ASR (`Parakeet`, `Moonshine`) stay blocked from activation until supported by the runtime |
| **Native CPU** | **eSpeak NG** (`espeak-ng.dll` via `espeakng-loader` / `ctypes`) | Works out of the box on clean installs inside standalone `runtime/python` with zero weights download |
| **Windows SAPI 5** | **SAPI 5 / Loquendo**, IVONA, and OneCore voices | Optional Hub integration (disabled on new installs); uses voices already installed on Windows |

## Requirements

- **End users (Windows 10/11 x64):** run **`SpeechStudio_0.3.0_Setup.exe`** (or latest GitHub Release). Bundles standalone Python 3.12 (`runtime/python`), CrispASR CPU (`runtime/bin/cpu/`), and eSpeak NG — **no system Python, `uv`, or Vite required**. Optional CUDA binaries are fetched on demand (`scripts/fetch-crispasr.ps1`). Portable Mode supported (`/PORTABLE=1`).
- **From source / development only:** [`uv`](https://docs.astral.sh/uv/), 64-bit Python 3.12, [Node.js](https://nodejs.org/) 20+, Rust stable, and [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/).
- Optional: NVIDIA GPU + driver (`nvidia-smi` / NVML) for CUDA acceleration & VRAM meter; [BurntToast](https://github.com/Windos/BurntToast) PowerShell module for Windows toast notifications.

### Linux (Ubuntu 24.04) — development

Install [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for Linux:

```bash
sudo apt update
sudo apt install -y libwebkit2gtk-4.1-dev build-essential curl wget file \
  libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev
```

`installer/setup-env.ps1` is Windows-only. On Linux, create `core`, `stt` and `pytts` with `uv` (`bin/python` instead of `Scripts/python.exe`):

```bash
uv venv --python 3.12 runtime/envs/core
uv pip install --python runtime/envs/core/bin/python -r installer/requirements-core.txt

uv venv --python 3.12 runtime/envs/stt
uv pip install --python runtime/envs/stt/bin/python -r installer/requirements-stt.txt

uv venv --python 3.12 runtime/envs/pytts
uv pip install --python runtime/envs/pytts/bin/python torch torchaudio --torch-backend=auto
uv pip install --python runtime/envs/pytts/bin/python -r installer/requirements-pytts.txt
```

Then run `npm install` and `npm run tauri dev`. On Unix, the Rust sidecar manages a process group instead of Windows Job Objects and uses `notify-send` when notifications are enabled.

## Installation (Windows from Source)

```powershell
git clone https://github.com/xyz-rainbow/xyz-speechstudio.git
cd xyz-speechstudio
npm install
powershell -NoProfile -ExecutionPolicy Bypass -File .\installer\setup-env.ps1 -AppRoot (Get-Location).Path
```

`setup-env.ps1` creates the three runtime environments under `runtime\envs\` (local dev trees also detect `.venvs\`):

| Venv | Requirements | Used for |
| --- | --- | --- |
| `runtime\envs\core` | `installer/requirements-core.txt` | Orchestrator (`backend.orchestrator.main`) + native CPU **eSpeak NG** |
| `runtime\envs\stt` | `installer/requirements-stt.txt` | Optional Python STT runtime (faster-whisper) |
| `runtime\envs\pytts` | PyTorch + `installer/requirements-pytts.txt` | Unified Python TTS venv (**XTTS v2**, **F5-TTS**, **Fish Speech 1.5**, **KittenTTS 2 Mini**) |

Model weights are not committed to git and are downloaded cleanly from the in-app **Models** (`+`) modal (`Featured`, `Explore Hub`, `Import`).

## Usage

```powershell
npm run tauri dev
```

1. Open **Models**, click **`+`**, and download a TTS model (for example **Qwen3-TTS**, **Kokoro 82M**, **XTTS v2**, or **F5-TTS Spanish**) and an STT model (**Parakeet TDT 0.6B v3** or **faster-whisper**).
2. Open **Profiles**, pick/adjust a reference clip (waveform fragment + optional STT), and save the identity profile.
3. Open **Synthesize**, choose the TTS model, any saved profile, and synthesis language (or **Auto**), then **Play** / **Save**.
4. Open **Transcriber** for audio-to-text, or **Subtitles** to stream Live Captions from a selected desktop app.

Closing the window opens the **Close Confirmation** dialog (**Minimize App** to tray or **Close & Shut Down**). The app enforces a single instance and focuses the active window if launched again.

### Local API

In **Settings**, enable *Serve Local OpenAI-Compatible API* (`127.0.0.1` or `0.0.0.0` with a required Bearer token):

```powershell
curl.exe -X POST "http://127.0.0.1:<port>/v1/audio/speech" `
  -H "Authorization: Bearer <token>" `
  -H "Content-Type: application/json" `
  -d "{\"input\":\"Hello\",\"voice\":\"<profile-id>\",\"response_format\":\"wav\"}" `
  --output speech.wav

curl.exe -X POST "http://127.0.0.1:<port>/v1/audio/transcriptions" `
  -H "Authorization: Bearer <token>" `
  -F "file=@audio.wav" `
  -F "model=parakeet-tdt-0.6b-v3-gguf"
```

## Configuration

Settings live in `data/settings.json` (created on first run):

| Key | Meaning |
| --- | --- |
| `language` | UI language: `en` or `es` |
| `theme`, `accent` | `dark` / `light` and neon accent (`cyber`, `emerald`, `amber`, `rose`) |
| `models_dir`, `outputs_dir` | Custom folders; empty uses `data/models` and `data/outputs` |
| `chunking_enabled`, `chunking_max_chars` | Split long TTS inputs into Play sections (`180 / 300 / 500` presets or slider) |
| `model_runtimes` | Per-model runtime preference (`crispasr` or `python`) on dual-runtime models |
| `tts_device`, `stt_device` | `gpu` or `cpu`; new installations prefer GPU when NVIDIA telemetry detects a device, otherwise CPU. Saved choices are preserved. |
| `tts_source`, `stt_source` | `local` or `endpoint` |
| `active_tts_model`, `active_stt_model` | Catalog model ids |
| `api_endpoint_enabled`, `api_bind_host`, `api_fixed_port`, `api_bearer_token` | OpenAI-compatible Local API |
| `read_hotkey` | Global UI Automation “read selection” accelerator |
| `notifications_enabled` | Windows toast notifications |
| `external_endpoints` | Saved external TTS/STT endpoint presets |

Do not commit `data/`, voice profiles, API keys, or model weights; they are ignored by `.gitignore`.

## Development

| Command | What it does |
| --- | --- |
| `npm run dev` | Vite UI only (`http://localhost:1420`) |
| `npm run tauri dev` | Full desktop shell + Vite (preferred local loop) |
| `npm run build` | TypeScript check (`tsc --noEmit`) + Vite production bundle |
| `npm run tauri build --no-bundle` | Build `src-tauri/target/release/speech-studio.exe` |

Debug `src-tauri/target/debug/speech-studio.exe` loads `http://localhost:1420` (`tauri.conf.json` `devUrl`). Launching that exe **without** `npm run dev` / `npm run tauri dev` shows a localhost connection-refused page even if the Python orchestrator is healthy.
| `.\installer\windows\build.ps1` | Package Inno Setup `installer/Output/SpeechStudio_<ver>_Setup.exe` |
| `python scripts/sync_version.py --check` | Verify synced version across Tauri, npm, Cargo, locales, and Inno Setup |
| `python -m compileall backend` | Syntax-check orchestrator and workers |

## Documentation

- [CHANGELOG.md](CHANGELOG.md) — full change history (`v0.2.1`).
- [docs/releases/v0.2.1.md](docs/releases/v0.2.1.md) — `v0.2.1` release notes.
- [docs/crispasr-research.md](docs/crispasr-research.md) — compatibility research across CrispASR C++ backends and unified `pytts`.
- [docs/README.md](docs/README.md) — community spec, known issues, and app notes.

## Contributing

Issues, discussions, and pull requests are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md). Security reports go through [SECURITY.md](SECURITY.md), not public issues.

## Sponsor

If the project is useful, you can [sponsor xyz-rainbow](https://github.com/sponsors/xyz-rainbow). Other platforms are listed in [`.github/FUNDING.yml`](.github/FUNDING.yml).

## License

Proprietary — all rights reserved. Copyright (c) 2026 Rainbow Technology (xyz-rainbow).

The source may be viewed and evaluated in this repository. Copying, redistribution, sublicensing, published forks, derivative works, and any commercial or production use are prohibited without prior written permission. Issues and pull requests are welcome. A GitHub fork is allowed only to prepare pull requests to this repository.

See [LICENSE](LICENSE) for the full terms, including the contribution assignment, and [CONTRIBUTING.md](CONTRIBUTING.md) if you want to send a change.
