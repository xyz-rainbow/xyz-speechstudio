# Plan: Perfiles, STT, fragmento de audio y multi-engine

**Repo:** `Z:\[🛠️] [Tools]\xyz-speech-studio`  
**Estado:** en ejecución (2026-12-01) — Fases 0–5b + polish A + **5b-B waveform** + **5c FAB** + **Synthesize identidad** hechas; **Fase 6 operativa** (lazy adapt on-demand + chips + cards §2.2) hecha; migración `SpeakerProfile` / `assets[]` sigue pendiente  
**Restricciones globales:** commits por fase cuando se acuerde; sin push salvo petición explícita; cambios mínimos por fase; código/IDs/tests en inglés; conversación en español.

---

## 1. Contexto y bugs actuales (Fase bugs)

Evidencia UI (modal Nuevo Perfil):

1. Un usuario no puede crear perfil con audio ~**1 min / ~2.42 MB** (bloqueo o fallo poco claro).
2. El selector STT del modal no permite cambiar de motor (p. ej. queda en Faster-Whisper Tiny).
3. Transcribir con Faster-Whisper: `STT Transcribe failed: Internal Server Error` (también visto `Failed to fetch`).
4. Con el modal abierto, el botón **+ Nuevo Perfil** del header sigue visible/activo → debe ocultarse o deshabilitarse.
5. **Personalizada** está lejos (header); debe ir en la fila inferior del modal junto a **Cancelar**, selector STT y **Transcribir**.

Hipótesis de trabajo (a validar en Fase 0):

- 1 min / 2.42 MB no es “archivo grande”; es “referencia larga”. El problema probable es timeout STT, trim/límite duro, o UI que no deja cambiar STT tras fallo de Tiny — no un tope de ~2.4 MB.
- Ya existen specs por motor (`ENGINE_AUDIO_SPECS` / `ENGINE_AUDIO_REQUIREMENTS`) y adaptación no destructiva (`ref_original_path`, `switch-engine`, `adapted/`).

---

## 2. Decisiones de producto (cerradas)

### 2.1 Identidad vs motor (UI ya en Fase 5a; datos en Fase 6)

- **Un perfil = una identidad de voz**, no un perfil por cada TTS.
- El motor TTS se elige en **Synthesize** y **no cambia** al pulsar **Usar** en un perfil (se mantiene el TTS que el usuario ya tenía seleccionado).
- En la **card de lista** (Fase 5a):
  - **Quitar** el `<select>` de motor y no llamar `handleSwitchEngine` desde la lista.
  - Badge: **solo idioma** (sin nombre de motor). La UI deja de vender el motor como “dueño” del perfil.
- Persistencia `engine` en `profiles.json` queda legacy / “último usado” hasta **Fase 6** (SpeakerProfile); no se rediseña el modelo de datos en 5a.
- Motores con `supports_cloning=false` no reciben el perfil como clon; UI honesta (`Sin clonación`) en Synthesize (Fase 6).
- Base a reutilizar: `ref_original_path`, `ref_original_text`, adaptación lazy, specs por motor.

### 2.2 Layout de cards (acordado)

- **Lista por defecto (1 col):** cada card ocupa el **ancho del panel** ≈ lo que hoy ocupan **2 cards juntas**; alineación a la **izquierda**.
- **Si la app crece:** matriz con **auto-fill** manteniendo el **tamaño de card actual** (el de una card de hoy), sin estirar cards a pantalla completa de forma absurda.
- Implementación orientativa en [`ProfilesView.tsx`](src/components/ProfilesView.tsx): sustituir `grid-cols-1 md:grid-cols-2` por contenedor lista/auto-fill con `minmax` ≈ ancho de una card actual; en viewport estrecho una sola card a ancho de fila (panel).

### 2.3 Duración / Ready / Ajustar (sin auto-trim)

**Reglas cerradas:**

- **Nunca** trim silencioso.
- **Nunca** CTA principal en la card que diga “Recortar” / llame `trim_profile_audio` a ciegas.
- Umbral: `duration > recomendado` (p. ej. >12–15 s; más adelante `recommended_duration_s` del motor activo en Synthesize).
- Estado en card:
  - **Listo (verde / Ready):** perfil usable “perfecto” (duración dentro de recomendado, o fragmento ya ajustado y texto coherente).
  - **Amarillo:** necesita ajuste de duración → texto del aviso + botón **Ajustar**.
- **Ajustar** abre el **editor de perfil** (Fase 5b) con selector de **rango de audio**, Play, texto manual y STT sobre la selección; opcionalmente “ajustar automáticamente” vía STT del fragmento — **no** trim ciego de API.
- **Restaurar original** y acciones de recorte/fragmento: **solo dentro del editor**, no como flujo verde “Recortado a Xs” en la lista.
- Conservar siempre `ref_original_*` intactos.

### 2.4 Editor de fragmento en Perfiles (Fase 5b)

En crear/editar el usuario debe poder:

1. **Seleccionar un fragmento** (inicio/fin; waveform o scrubber).
2. **Play** de solo esa selección.
3. Texto **manual** del fragmento.
4. **STT** sobre la selección (mismo selector completo que Transcriber).
5. Guardar selección + texto sin destruir original ni texto completo.
6. Entrada desde card: botón **Ajustar** (estado amarillo).

### 2.4 Adaptación de audio por motor (lazy)

Regla: original intacto → derivado cacheado por motor bajo `profiles/<id>/adapted/<engine>/`.

Pipeline:

1. Leer formato / sample rate / canales / duración del original (o del fragmento activo).
2. Aplicar solo lo que pida `EngineAudioSpec` de ese motor.
3. Cachear; invalidar si cambia el hash del original o de la selección.
4. Adaptar **on-demand** al sintetizar o al primer uso del motor — no al crear el perfil (salvo STT del texto de referencia).

Resumen de specs (ya documentados en `docs/app/persona.md`):

| Motor | SR / formato | Duración | ref_text |
| --- | --- | --- | --- |
| Qwen, Chatterbox, Cosy, IndexTTS, F5 | 24 kHz mono PCM16 WAV | F5 máx ~12 s (aviso); resto recomendado 5–15 s | F5 obligatorio; otros recomendado/opcional |
| XTTS | 22.05 kHz mono | recomendado 6–12 s | opcional |
| Fish | 44.1 kHz mono | recomendado 5–15 s | recomendado |
| Builtin (Kokoro, Piper, …) | N/A | N/A | no clona |

Extras: embeddings Qwen (`.spk`/`.rvq`) post-wav cuando aplique.

**No hacer:** un único `ref_24k.wav` global como verdad; adaptar a todos los motores al crear; sobrescribir el original al cambiar de motor.

---

## 3. Prompt base para subagentes

```text
Repo: Z:\[🛠️] [Tools]\xyz-speech-studio
No commits/push. Cambios mínimos por fase. No explorar fuera del flujo asignado.

Contexto producto:
- Un perfil = identidad de voz (multi-engine después).
- Original audio/texto intactos.
- Recorte NUNCA automático: el usuario selecciona fragmento, Play, texto manual y/o STT sobre la selección.
- Motores con max_duration solo avisan y piden fragmento si hace falta.

Fase actual: <N>
Objetivo: <1 bug o 1 feature>
DoD: characterization/regression verdes + fix + test del cambio (fail before / pass after cuando aplique).
Solo tocar archivos del flujo asignado.
Mensajes STT accionables (no solo Internal Server Error opaco).
No romper contratos de la sección Estrategia de tests (baseline).
```

---

## 4. Estrategia de tests (obligatoria)

Principio: **primero congelar lo que ya funciona**, luego tests del bug/feature, luego suite de regresión en cada fase.

```mermaid
flowchart LR
  Baseline[Baseline_characterization] --> Fix[Fix_o_feature]
  Fix --> NewTests[Tests_del_cambio]
  NewTests --> Gate[Gate_suite_perfiles_STT]
```

### 4.1 Baseline — cómo funciona hoy (antes de romper nada)

**Fase 0b** (tras el mapa, **antes** de fixes): ampliar/asegurar characterization tests que documenten el comportamiento actual. Si ya existen, ejecutarlos y tratarlos como gate; si faltan huecos, añadir tests que fallen solo si alguien rompe el contrato.

Contratos actuales a proteger (reutilizar y extender suites existentes):

| Área | Contrato que no se puede arruinar | Suites / anclas actuales |
| --- | --- | --- |
| Perfiles + original | `create_profile` guarda original; `switch-engine` / `adapt_audio` no mutan `ref_original_path` | `tests/test_persona_and_profiles.py` |
| Trim + texto | trim alinea transcript por palabras; restore recupera audio y texto originales | idem (`test_trim_aligns_…`, restore) |
| Persona install | install remoto/local no pisa perfil personal; SHA; desambiguación de nombre | `tests/test_persona_e2e_integration.py`, `test_persona_install*` |
| Packs | voces `pack:…` resolubles sin fila en `profiles.json`; no edit/delete vía API de perfiles | `tests/test_xyz_ioquendo_e2e.py` |
| STT flow | cancel, compute_type switch, errores externos tipados (p. ej. 502) | `tests/test_stt_flow.py`, `test_model_hub_variants.py` |
| Specs motor | motores sin clonación rechazados; multi-engine adapt preserva original | `test_engine_adaptation_rules_…`, `test_adapt_audio_for_multiple_engines_…` |

**Regla de gate:** en Fases 1–6, tras cada cambio, debe pasar al menos:

```text
pytest tests/test_persona_and_profiles.py tests/test_stt_flow.py -q
```

más los tests nuevos de esa fase. Antes de dar por cerrada una fase mayor, ampliar a Persona/packs si se tocaron rutas compartidas.

### 4.2 Characterization nueva (huecos a cubrir en 0b)

Añadir tests explícitos del comportamiento **actual** del modal/create/STT (aunque el bug exista: el test puede documentar el bug como xfail o fijar el happy path que sí funciona):

1. **Create profile happy path** — audio corto + `ref_text` → perfil persistido con `ref_original_path` / `ref_original_text`.
2. **STT transcribe happy path** — mock de Faster-Whisper/handle → `/api/stt/transcribe` 200 + texto (sin depender de GPU/modelo real si no está).
3. **STT model_id** — el request respeta el `model_id`/motor elegido (selector no es cosmética).
4. **Límites actuales** — documentar qué hace hoy create/trim con audio largo (assert del contrato real; si hoy rechaza, el test lo fija hasta que Fase 2 lo cambie y entonces se actualiza el assert).
5. **Compat UI rules** — `ENGINE_AUDIO_REQUIREMENTS` / evaluate: F5 max duration, builtin `unsupported_no_cloning` (unit TS o Python mirror).

Marcar con `@pytest.mark.xfail` **solo** el caso del bug 500 si se quiere CI verde mientras se arregla; quitar xfail en el mismo cambio del fix.

### 4.3 Tests por fase de cambio (nuevos + no regresión)

| Fase | Tests nuevos (deben fallar antes del fix si aplica) | Regresión obligatoria |
| --- | --- | --- |
| 1 STT 500 + selector | Transcribe Faster-Whisper Tiny (mock/real) no 500; error tipado; cambiar `model_id` en modal/API funciona | `test_stt_flow.py` completo |
| 2 Audio ~60 s | `create_profile` acepta ~60 s / ~2.4 MB (fixture o duración mock); aviso vs rechazo documentado | create + original path; packs |
| 3 UI modal | Frontend: modal abierto ⇒ `+ Nuevo Perfil` hidden/disabled; `Personalizada` en fila Cancelar/STT | smoke frontend perfiles existente si hay |
| 5a Cards | Sin select engine en card; badge solo idioma; Usar no cambia TTS; Ready vs Ajustar | create/list perfiles |
| 5b Fragmento | Selección start/end; Play; STT subclip; Ajustar abre editor; no trim ciego | restore/Persona baseline |
| 6 Multi-engine | Un perfil → adapt+ready en ≥2 clone engines; builtin no clone; migración `profiles.json` backward-compatible | toda la tabla §4.1 |

### 4.4 Matriz de regresión continua

Tras **cada** fase mergeable, el agente debe reportar:

1. Comando(s) pytest/frontend ejecutados.
2. Lista de tests nuevos añadidos.
3. Confirmación de que baseline §4.1 sigue verde.
4. Qué no se pudo verificar (modelo STT real ausente, GPU, etc.) y qué mock se usó.

### 4.5 Roles test-architect

- **0b:** characterization + inventario de tests existentes vs huecos.
- **Con cada Fase 1–3 y 5–6:** tests del cambio + actualizar asserts de characterization si el contrato cambia a propósito.
- Nunca borrar un test de baseline sin reemplazarlo por el nuevo contrato documentado en la misma fase.

---

## 5. Fases de ejecución

```mermaid
flowchart TD
  F0[Fase0_Mapa_quick] --> F0b[Fase0b_Baseline_tests]
  F0b --> F1[Fase1_STT_500_y_selector]
  F0b --> F2[Fase2_Limites_audio_largo]
  F0b --> F3[Fase3_UI_modal]
  F1 --> F4[Fase4_Gate_regresion]
  F2 --> F4
  F3 --> F4
  F4 --> F5a[Fase5a_Cards_layout_Ready_Ajustar]
  F5a --> F5b[Fase5b_Editor_fragmento]
  F5b --> F6[Fase6_SpeakerProfile_multi_engine]
```

### Fase 0 — Mapa (1× explore `quick`)

**Objetivo:** lista corta de rutas, sin informe de arquitectura completo.

Localizar solo:

- Modal Nuevo Perfil / create profile UI
- Botón header `+ Nuevo Perfil` y visibilidad con modal abierto
- Botón `Personalizada`
- Selector STT + endpoint transcribe / Faster-Whisper
- Límites duración/tamaño en create/adapt
- Filtro de perfiles por `engine` en Studio
- Tests existentes tocados (§4.1) y huecos

**Entrega:** paths + 5 líneas de hipótesis + lista de tests baseline. Luego Fase 0b.

### Fase 0b — Baseline / characterization (test-architect)

- Ejecutar suites §4.1; arreglar solo flakiness de entorno si bloquea (no “arreglar” producto aún).
- Añadir characterization de §4.2 donde falte.
- Entrega: informe “contratos congelados” + comandos verdes. **Sin cambios de producto.**

### Fase 1 — STT 500 + selector usable (prioridad real)

- Reproducir/trazar `STT Transcribe failed: Internal Server Error` con Faster-Whisper.
- Arreglar causa (worker, modelo Tiny, path, timeout, ffmpeg, etc.).
- Desbloquear o corregir el selector STT del modal (poder elegir otro motor).
- Error accionable en UI.
- Tests §4.3 Fase 1 + gate `test_stt_flow.py`.

### Fase 2 — Límites audio ~1 min / ~2.42 MB

- No rechazar creación por duración “larga” razonable.
- Si hay límite duro mal puesto → corregir o sustituir por aviso.
- Mensaje claro si algo falla (timeout STT ≠ archivo inválido).
- Tests §4.3 Fase 2; actualizar characterization de límites si el contrato cambia a propósito.

### Fase 3 — UI modal Nuevo Perfil

- Ocultar/deshabilitar `+ Nuevo Perfil` mientras el modal de creación está abierto.
- Mover `Personalizada` a la fila inferior junto a Cancelar + selector STT + Transcribir.
- Tests frontend del estado “modal abierto” + no romper create happy path.

### Fase 4 — Gate de regresión bugs

- Un test automático por bug cerrado (ya añadidos en 1–3).
- Correr matriz §4.4 (baseline + nuevos).
- Checklist manual rápida del modal con audio real corto + STT alternativo.

### Fase 5a — Cards lista/matriz + identidad UI + Ready/Ajustar

Archivo principal: [`src/components/ProfilesView.tsx`](src/components/ProfilesView.tsx).

**Layout (§2.2):**

- Lista 1 col: card = ancho del panel (≈ 2 cards actuales juntas), alineada a la izquierda.
- Viewport grande: auto-fill / matriz manteniendo tamaño de **una** card actual.

**Identidad vs TTS (§2.1):**

- Quitar `<select>` de motor en la card y el switch desde la lista.
- Badge solo **idioma**.
- **Usar** → Synthesize **sin** cambiar el TTS activo del usuario.

**Duración (§2.3):**

- Quitar CTA “Recortar” / banner verde “Recortado a …” como flujo principal de lista.
- Si duración OK → estado **Listo** (Ready).
- Si duración > recomendado → estado **amarillo** + **Ajustar** → abre editor (5b).
- Restaurar / fragmento solo en editor.

También ya acordado en modal (hecho o a completar si falta): notes TTS solo tras elegir motor; `SttModelSelector` completo en crear/editar.

Tests: layout no rompe acciones Usar/Editar/Borrar; no hay select de engine en DOM de card; badge sin engine.

### Fase 5b — Editor de fragmento ✅ (+ polish A)

- Tip: `formatEngineRefHint` (capabilities + mapa); sin datos → ocultar; hover = notes largas; + Restaurar 1 línea.
- Cabecera: **Cerrar** danger (descarta panel, no Save). Footer: `[Guardar · Personalizada] | [STT · Transcribir]` 1 línea sin scroll-x.
- Controles rango + Play selección + STT subclip + **Aplicar**; Save puede aplicar rango al crear.
- Persistencia: `ref_original_*` intactos; `POST /fragment` + `/audio/slice`.

### Fase 5b-B — Waveform ✅

- Componente `AudioFragmentWaveform`: decode WebAudio → picos; región + handles; click fuera recentra ventana; sin sliders.
- Clip Xs + Play selección + **Aplicar**; fallback onda procedural (`approx`).
- Lazy al abrir editor con audio.

Tests: `tests/test_profile_fragment.py` + gate `test_persona_and_profiles`.

### Subtarea 5c — Barra flotante de lista ✅

Mover **Personalizada** y **+ Nuevo Perfil** de la fila superior del listado a botones flotantes estáticos al fondo del panel (`src/components/ProfilesView.tsx`).

- Izquierda: **Personalizada** (botón púrpura actual). Derecha: **+ Nuevo Perfil** (`BorderBeamButton`).
- Visibles al scrollear perfiles: barra `absolute` al fondo del panel relativo; el grid hace scroll dentro.
- Solo si el editor está cerrado (`!editingId`). Con el editor abierto desaparecen.
- `pb-20` en el grid para no tapar Usar / Editar / Borrar de la última card.
- Fuera: rediseño de cards y Fase 6.

### Fase 6 — SpeakerProfile multi-engine (después)

Modelo objetivo:

```text
SpeakerProfile (identidad)
  - id, name, language, consent, tags
  - ref_original_path + ref_original_text
  - selección activa opcional (start/end + texto de fragmento)
  - assets[] derivados lazy por engine
  - ready_for: { qwen: true, f5: false, ... }
```

Trabajo:

- Creación de perfil **sin** obligar motor TTS (datos).
- Migración: perfiles actuales → identidad; `engine` = último usado o se elimina de create.
- Adaptación lazy según §2.4.
- Studio: dejar de filtrar duro por `engine`; un perfil usable con el TTS elegido en Synthesize; chips `listo` / `se adaptará` / `sin clonación`.
- Tests §4.3 Fase 6 + migración `profiles.json` + packs/Persona.

---

## 6. Orquestación de subagentes

| Fase | Tipo | Prompt | Paralelo |
| --- | --- | --- | --- |
| 0 | explore `quick` | Solo las 6 rutas + tests existentes | Solo |
| 0b | test-architect | Characterization §4.2 + gate §4.1; sin product fixes | Tras 0 |
| 1–3 | generalPurpose (1 por bug) | Prompt base + un objetivo + tests del cambio | Tras 0b, en paralelo |
| tests por bug | test-architect | Fail-before/pass-after + no romper baseline | Con cada fix |
| 4 | shell / generalPurpose | Correr matriz §4.4 y reportar | Tras 1–3 |
| 5a | generalPurpose | Layout cards + quitar TTS select + badge idioma + Ready/Ajustar | Tras 4 |
| 5b | generalPurpose + test-architect | Editor fragmento + STT rango + tests | Tras 5a |
| 6 | generalPurpose + test-architect | Multi-engine + migración + packs/Persona verdes | Tras 5b |

No mandar el plan entero a un solo subagente.

---

## 7. Definition of Done

**Baseline (Fase 0b):**

- [x] Suites §4.1 verdes (o huecos explicitados con plan de cobertura).
- [x] Characterization §4.2 añadida o justificada si ya existía.
- [x] Informe de contratos congelados (narrativa Fase 6 / tests persona+profiles).

**Bugs (Fases 1–4):**

- [x] STT Faster-Whisper no devuelve 500 opaco; selector STT usable.
- [x] Audio ~1 min / ~2.42 MB no bloquea creación de forma absurda; avisos claros.
- [x] Modal abierto ⇒ sin segundo “+ Nuevo Perfil” usable.
- [x] `Personalizada` en la fila de Cancelar / STT / Transcribir.
- [x] Test automático por cada bug + gate de regresión §4.4 verde.
- [x] Soft `assets[]` / `ready_for` + create-without-engine (migración Speakers).

**Cards / identidad UI (Fase 5a):**

- [x] Lista como Persona: `grid-cols-1 md:grid-cols-2` (mismo tamaño relativo; no shrink a ancho fijo).
- [x] Sin `<select>` de motor en card / editor; badge solo idioma (motor legacy en datos).
- [x] **Usar** no cambia el TTS activo en Synthesize (`selectedProfileId` + tab only).
- [x] Ready verde vs amarillo + **Ajustar**; sin auto-trim ni CTA “Recortar” en lista.
- [x] Restaurar solo en editor.

**Synthesize identidad (anticipo Fase 6 UI):**

- [x] Select de perfiles **sin** filtrar por `p.engine` (cualquier perfil con `ref_audio_path`).
- [x] Idioma de síntesis independiente del perfil + opción **Auto** (omit en API).
- [x] Fila superior nowrap: TTS | perfil | Personalizada | idioma; **Crear perfil** solo en banner amarillo.
- [x] Adaptación lazy de audio al sintetizar con motor ≠ legacy del perfil (Fase 6 operativa).

**Fragmento (Fase 5b):**

- [x] Selección + Play + texto manual + STT sobre selección (+ auto-ajuste STT del rango).
- [x] Original intacto; texto completo y de fragmento separados.
- [x] **Ajustar** abre este editor; sin `trim_profile_audio` a ciegas.
- [x] Tests fragmento + baseline restore/Persona verdes.

**Barra flotante lista (subtarea 5c):**

- [x] Sin fila superior de **Personalizada** / **+ Nuevo Perfil** en el listado.
- [x] Barra inferior flotante: Personalizada a la izquierda, Nuevo Perfil a la derecha; visible al scrollear.
- [x] Se oculta con el editor abierto (`!editingId`).
- [x] Acciones de la última card no quedan tapadas (`pb-20`).
- [x] Sin rediseño de cards; Fase 6 sin cambios.

**Multi-engine (Fase 6):**

- [x] Un perfil usable en todos los TTS con clonación (adaptación lazy on-demand + cache `adapted/`).
- [x] Builtin voices marcados sin clonación (chip en Synthesize).
- [x] Test multi-motor sin recrear perfil (`resolve_ref_audio_for_engine`).
- [x] Soft migration: `assets[]` / `ready_for` backfill from `adapted/` on read (backward-compatible). Full rename/API SpeakerProfile still evolutive.
- [x] Create-without-engine (identity profile) + Persona/packs tests green; full `SpeakerProfile` rename deferred.

---

## 8. Fuera de alcance (ahora)

- Packaging / installer salvo que un bug lo exija.
- Persona remoto / publicación k3s.
- VAD / “mejor tramo” automático (Opción E completa).
- Refactor cosmético amplio fuera del modal/perfiles/STT.
- Borrar tests baseline “porque molestan” sin reemplazar el contrato.

---

## 9. Siguiente paso operativo

1. ~~Fases 0–4~~ (hechas / parcial UI modal-STT ya en árbol).
2. ~~Fase 5a~~ (layout cards + quitar TTS de card + Ready/Ajustar).
3. ~~Fase 5b~~ (editor de fragmento + STT del rango).
4. ~~Subtarea 5c~~ (Personalizada / Nuevo Perfil flotantes al fondo del listado).
5. ~~Fase 5b-B + Fase 6 operativa (lazy adapt / chips / cards)~~; queda migración **SpeakerProfile** + tests de migración.

---

## 10. Referencias en repo

- `backend/orchestrator/audio_adaptation.py` — `ENGINE_AUDIO_SPECS`, `adapt_audio_for_engine`
- `backend/orchestrator/profiles.py` — `VoiceProfile`, `ref_original_*`, create/update/trim/switch
- `backend/orchestrator/persona_routes.py` — `switch-engine`, `restore-original`
- `src/utils/personaCompatibility.ts` — requisitos UI por motor
- `src/components/TtsStudioView.tsx` — filtro de perfiles por engine / clone
- `tests/test_persona_and_profiles.py` — baseline perfiles / adapt / trim / restore
- `tests/test_stt_flow.py` — baseline STT API
- `tests/test_persona_e2e_integration.py` — Persona + switch-engine HTTP
- `tests/test_xyz_ioquendo_e2e.py` — packs sin profiles.json
- `docs/app/persona.md` — tabla de conversiones por motor
- `docs/app/tts.md` — clone profiles vs builtin
- `docs/app/stt.md` — STT / Faster-Whisper
