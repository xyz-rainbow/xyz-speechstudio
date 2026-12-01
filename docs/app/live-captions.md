# Live Captions

Los subtítulos usan el STT elegido en Modelos (faster-whisper local, CrispASR STT si hay binario, o endpoint externo).

## Captura por sistema

| SO | Mecanismo | Requisitos | Estado |
| --- | --- | --- | --- |
| **Windows** | WASAPI process loopback (`VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK` + árbol de procesos) → 16 kHz mono s16le | App con audio real | Código listo; **smoke audio real OK** (Edge/Discord, mantenedor 2026-12) |
| **Linux** | `pactl list sink-inputs` + `parec --monitor-stream=<index>` 16 kHz mono | `pulseaudio-utils` / PipeWire | Código listo; sesión PipeWire/Pulse real pendiente |
| **macOS** | `ffmpeg -f avfoundation` sobre dispositivo de **loopback virtual compartido** (p. ej. BlackHole) | BlackHole (o similar) + `ffmpeg` | Código listo; **no** captura por aplicación; el selector ofrece «System loopback» (pid 0) y ventanas solo como contexto UX |

`live_captions_supported` es verdadero en Win/Linux/macOS para que la pestaña muestre errores de captura en vez del aviso genérico de plataforma.

## Flujo

```text
Captura nativa (WASAPI / parec / ffmpeg)
        │
        ▼
Rust  frames 100 ms  (16 kHz mono s16le)
        │  ws://{orquestador}/api/captions/stream
        ▼
orquestador  (stt_source al conectar)
        ├─ local     proxy worker STT  o  CrispASR clip STT
        └─ endpoint  WAV temporal + transcribe_external
        │
        ▼
JSON partial | final | error | status
        │
        ▼
evento Tauri "caption"  →  overlay + pestaña Subtitles
```

### Arranque (anti-carrera)

1. UI prepara STT.
2. **Muestra el overlay de inmediato** (`show_overlay`) anclado abajo-centro sobre la ventana elegida (`hwnd` en Windows; fallback al monitor del cursor/primario).
3. Llama `start_live_captions` (hilo nativo).
4. **No** marca `running` ni `captions/lock` hasta recibir `{"type":"status","text":"started"}` (emitido tras WASAPI/`parec`/`ffmpeg` + WebSocket `start`).
5. Si llega `error` o timeout (~12 s), UI limpia, **oculta overlay**, para captura y no deja la sesión “activa”.
6. **Parar** (UI, bandeja, o cerrar overlay): `stop_live_captions` + **`hide_overlay`** + unlock + **eject STT**.
7. Tras Iniciar, el overlay se puede arrastrar libremente; un intervalo de re-anclaje ya **no** lo devuelve al sitio.
8. Al cambiar la ventana elegida (o al reiniciar), el overlay vuelve a abajo-centro del nuevo `hwnd` una sola vez.
9. La sesión en la pestaña Subtítulos es seleccionable/copiable (`Copiar sesión`).
10. El worker faster-whisper `/stream` transcribe **sin bloquear** el drenaje PCM (evita backpressure/deadlock con el mutex WS de Rust).

### Smoke audio real (Windows)

- **Comprobado (2026-12):** captura WASAPI + texto en pestaña/overlay con apps reales (p. ej. Edge/Discord) en la máquina del mantenedor.
- Linux PipeWire / macOS BlackHole: sigue pendiente de sesión interactiva.

### Partial vs final

| Tipo | Cuándo | UI |
| --- | --- | --- |
| `partial` | ~1 s con voz (RMS) | Línea viva; overlay en itálica |
| `final` | ~400 ms de pausa tras ≥0.3 s de voz | Historial (sin duplicar consecutivos); overlay sólido |
| `error` | fallo captura/STT | Toast / texto error; `running=false` |
| `status` | `started` | Solo lifecycle UI |

Silencio: no emite partial/final. Parar: `stop_live_captions` + `captions/lock=false`. Cambiar fuente/STT: solo aplica en la **siguiente** sesión.

## Comprobado en código (2026-11-28)

- Race UI: `SubtitlesView` espera `status=started` antes de `setRunning(true)`.
- Emit `started` en `audio_capture/{windows,linux,macos}.rs` tras el `start` del socket.
- Overlay distingue partial / final / error.
- `pytest tests/test_captions_helpers.py` (RMS/WAV/idioma).
- Sesión con audio real: **no** verificada en este agente (Windows/Linux/macOS desktop).

## Pendiente

- Linux PipeWire / Pulse sesión interactiva.
- macOS con BlackHole instalado.

Parakeet/Moonshine GGUF ya entran por CrispASR en el mismo socket de captions cuando el modelo está instalado y el binario está presente.
