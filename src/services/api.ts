import { invoke } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import type {
  AppSettings,
  BackendInfo,
  CatalogModelEntry,
  DeviceMode,
  DownloadJob,
  EndpointTestResponse,
  EngineKind,
  GenerationRecord,
  HfInspectResponse,
  HubSearchResponse,
  LlmModelItem,
  LlmSourceMode,
  ModelKind,
  ModelsCatalogResponse,
  OllamaPullJob,
  ParameterSpec,
  RuntimesStatusResponse,
  RuntimeInstallJob,
  SettingsResponse,
  SynthesizeResponse,
  TranscribeResponse,
  VoiceProfile,
  VramStatus,
  WorkersSnapshot,
} from "../types";

export const isTauri = () =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export async function installLoquendo(baseUrl: string, sourcePath: string): Promise<void> {
  const response = await fetch(`${baseUrl}/api/tts/loquendo/install`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ source_path: sourcePath, license_confirmed: true }),
  });
  await parseErrorOrJson(response);
}

export async function refreshLoquendo(baseUrl: string): Promise<void> {
  const response = await fetch(`${baseUrl}/api/tts/loquendo/refresh`, { method: "POST" });
  await parseErrorOrJson(response);
}

export class LiveCaptionsConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LiveCaptionsConflictError";
  }
}

async function parseErrorOrJson<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    if (res.status === 409 && body?.requires_confirmation) {
      throw new LiveCaptionsConflictError(body.detail || "Live Captions is active.");
    }
    const detail = body?.detail;
    const message = Array.isArray(detail)
      ? detail.map(item => item?.msg ?? JSON.stringify(item)).join(" · ")
      : typeof detail === "string" ? detail : detail?.message ?? JSON.stringify(detail);
    throw new Error(message || `HTTP ${res.status}`);
  }
  return res.json();
}

export async function getVramStatus(): Promise<VramStatus> {
  if (!isTauri()) {
    try {
      const res = await fetch("http://127.0.0.1:8765/api/vram");
      if (res.ok) {
        return (await res.json()) as VramStatus;
      }
    } catch {
      // fall back to offline placeholder when dev backend is not reachable
    }
    return {
      available: false,
      gpu: "Backend offline",
      total_mib: 0,
      used_mib: 0,
      free_mib: 0,
    };
  }
  return invoke<VramStatus>("get_vram_status");
}

export async function getBackendInfo(): Promise<BackendInfo> {
  if (!isTauri()) {
    return {
      running: true,
      starting: false,
      error: null,
      port: 8765,
      pid: 0,
      base_url: "http://127.0.0.1:8765",
      live_captions_supported: false,
      read_selection_supported: false,
    };
  }
  return invoke<BackendInfo>("get_backend_info");
}

export async function showOverlayWindow(hwnd?: number | null): Promise<void> {
  if (!isTauri()) return;
  await invoke("show_overlay", { hwnd: hwnd ?? null });
}

export async function hideOverlayWindow(): Promise<void> {
  if (!isTauri()) return;
  await invoke("hide_overlay");
}

export async function positionOverlayWindow(hwnd?: number | null): Promise<void> {
  if (!isTauri()) return;
  await invoke("position_overlay", { hwnd: hwnd ?? null });
}

export interface AudioAppRow {
  pid: number;
  name: string;
  app_name?: string;
  stream_index?: number;
  /** Windows HWND for overlay anchoring. */
  hwnd?: number;
  thumbnail?: string;
  icon?: string;
  has_audio?: boolean;
}

export async function getAutostartEnabled(): Promise<boolean> {
  if (!isTauri()) return false;
  return invoke<boolean>("get_autostart_enabled");
}

export async function setAutostartEnabled(enabled: boolean): Promise<boolean> {
  if (!isTauri()) return false;
  return invoke<boolean>("set_autostart_enabled", { enabled });
}

export async function hideMainWindow(): Promise<void> {
  if (!isTauri()) return;
  await invoke("hide_main_window");
}

export async function quitApp(): Promise<void> {
  if (!isTauri()) return;
  await invoke("quit_app");
}

export async function listAudioApps(): Promise<AudioAppRow[]> {
  if (!isTauri()) return [];
  return invoke("list_audio_apps");
}

export async function startLiveCaptions(
  pid: number,
  wsUrl: string,
  language: string,
  streamIndex?: number,
): Promise<void> {
  if (!isTauri()) return;
  const args: { pid: number; wsUrl: string; language: string; streamIndex?: number } = {
    pid,
    wsUrl,
    language,
  };
  if (streamIndex != null) args.streamIndex = streamIndex;
  await invoke("start_live_captions", args);
}

export async function stopLiveCaptions(): Promise<void> {
  if (!isTauri()) return;
  await invoke("stop_live_captions");
}

export async function setCaptionsLock(baseUrl: string, active: boolean): Promise<void> {
  await fetch(`${baseUrl}/api/captions/lock`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ active }),
  });
}

export async function toggleOverlayWindow(hwnd?: number | null): Promise<boolean> {
  if (!isTauri()) return false;
  return invoke<boolean>("toggle_overlay", { hwnd: hwnd ?? null });
}

export async function setOverlayPinned(pinned: boolean): Promise<void> {
  if (!isTauri()) return;
  await invoke("set_overlay_pinned", { pinned });
}

export async function sendWindowsToast(
  title: string,
  message: string,
  progress?: number
): Promise<void> {
  if (!isTauri()) return;
  await invoke("send_toast", { title, message, progress: progress ?? null });
}

export async function notify(enabled: boolean, title: string, message: string): Promise<void> {
  if (!enabled) return;
  try {
    await sendWindowsToast(title, message);
  } catch {
    /* A missing toast must not block the action. */
  }
}

export async function revealInExplorer(path: string): Promise<void> {
  if (!isTauri()) return;
  await invoke("reveal_in_explorer", { path });
}

export interface UpdateAssetInfo {
  name: string;
  size: number;
}

export interface UpdateCheck {
  current: string;
  latest: string;
  tag: string;
  published_at: string | null;
  notes: string;
  html_url: string;
  update_available: boolean;
  platform: string;
  asset: UpdateAssetInfo | null;
}

export async function checkForUpdate(
  baseUrl: string,
  current: string,
  force = false,
): Promise<UpdateCheck> {
  const query = new URLSearchParams({ current, force: force ? "true" : "false" });
  const res = await fetch(`${baseUrl}/api/updates/latest?${query}`);
  return parseErrorOrJson<UpdateCheck>(res);
}

export async function openUpdateRelease(baseUrl: string, current: string): Promise<void> {
  const res = await fetch(`${baseUrl}/api/updates/open`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ current }),
  });
  await parseErrorOrJson(res);
}

export async function installUpdate(
  baseUrl: string,
  current: string,
): Promise<{
  launched: boolean;
  completed?: boolean;
  quits_app: boolean;
  platform: string;
  asset_name: string;
  installer_path?: string;
}> {
  const res = await fetch(`${baseUrl}/api/updates/install`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ current }),
  });
  return parseErrorOrJson(res);
}

export interface UpdateProgress {
  phase: string;
  downloaded: number;
  total: number;
}

export async function fetchUpdateProgress(baseUrl: string): Promise<UpdateProgress> {
  const res = await fetch(`${baseUrl}/api/updates/progress`);
  return parseErrorOrJson(res);
}

export async function cancelUpdate(baseUrl: string): Promise<void> {
  const res = await fetch(`${baseUrl}/api/updates/cancel`, { method: "POST" });
  await parseErrorOrJson(res);
}

export interface TrayLabelsPayload {
  open: string;
  show_hide: string;
  subtitles: string;
  stop_subtitles: string;
  eject: string;
  exit: string;
  subtitles_active: boolean;
}

export async function updateTrayMenu(labels: TrayLabelsPayload): Promise<void> {
  if (!isTauri()) return;
  await invoke("update_tray", { labels });
}

export async function setReadHotkey(accelerator: string): Promise<void> {
  if (!isTauri()) return;
  await invoke("set_read_hotkey", { accelerator });
}

export async function fetchSettings(baseUrl: string): Promise<SettingsResponse> {
  const res = await fetch(`${baseUrl}/api/settings`);
  return parseErrorOrJson<SettingsResponse>(res);
}

export async function saveSettings(
  baseUrl: string,
  settings: AppSettings
): Promise<SettingsResponse> {
  const res = await fetch(`${baseUrl}/api/settings`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(settings),
  });
  return parseErrorOrJson<SettingsResponse>(res);
}

export async function fetchWorkers(baseUrl: string): Promise<WorkersSnapshot> {
  const res = await fetch(`${baseUrl}/api/workers`);
  return parseErrorOrJson<WorkersSnapshot>(res);
}

export async function loadQwenWorker(
  baseUrl: string,
  device?: DeviceMode,
  forceStopCaptions = false,
  modelId?: string
): Promise<WorkersSnapshot> {
  const res = await fetch(`${baseUrl}/api/workers/qwen/load`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model_id: modelId ?? null,
      device: device ?? null,
      force_stop_captions: forceStopCaptions,
    }),
  });
  return parseErrorOrJson<WorkersSnapshot>(res);
}

export async function loadXttsWorker(
  baseUrl: string,
  device?: DeviceMode,
  forceStopCaptions = false,
  modelId?: string
): Promise<WorkersSnapshot> {
  const res = await fetch(`${baseUrl}/api/workers/xtts/load`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model_id: modelId ?? null,
      device: device ?? null,
      force_stop_captions: forceStopCaptions,
    }),
  });
  return parseErrorOrJson<WorkersSnapshot>(res);
}

export async function loadSttWorker(
  baseUrl: string,
  modelId?: string,
  device?: DeviceMode,
  forceStopCaptions = false
): Promise<WorkersSnapshot> {
  const res = await fetch(`${baseUrl}/api/workers/stt/load`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model_id: modelId ?? null,
      device: device ?? null,
      force_stop_captions: forceStopCaptions,
    }),
  });
  return parseErrorOrJson<WorkersSnapshot>(res);
}

export async function ejectWorker(
  baseUrl: string,
  family: string
): Promise<WorkersSnapshot> {
  const res = await fetch(`${baseUrl}/api/workers/${family}/eject`, {
    method: "POST",
  });
  return parseErrorOrJson<WorkersSnapshot>(res);
}

export async function ejectWorkerGroup(
  baseUrl: string,
  group: "tts" | "stt"
): Promise<WorkersSnapshot> {
  const res = await fetch(`${baseUrl}/api/workers/eject_group/${group}`, {
    method: "POST",
  });
  return parseErrorOrJson<WorkersSnapshot>(res);
}

export async function testExternalEndpoint(
  baseUrl: string,
  endpointId: string
): Promise<EndpointTestResponse> {
  const res = await fetch(`${baseUrl}/api/endpoints/${endpointId}/test`, {
    method: "POST",
  });
  return parseErrorOrJson<EndpointTestResponse>(res);
}

export async function fetchProfiles(baseUrl: string): Promise<VoiceProfile[]> {
  const res = await fetch(`${baseUrl}/api/profiles`);
  const data = await parseErrorOrJson<{ profiles: VoiceProfile[] }>(res);
  return data.profiles;
}

export async function createProfile(
  baseUrl: string,
  payload: {
    name: string;
    language: string;
    engine: EngineKind;
    ref_audio_path: string;
    ref_text: string;
    build_voice?: boolean;
  }
): Promise<VoiceProfile> {
  const res = await fetch(`${baseUrl}/api/profiles`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...payload, build_voice: payload.build_voice ?? true }),
  });
  const data = await parseErrorOrJson<{ profile: VoiceProfile }>(res);
  return data.profile;
}

export async function updateProfile(
  baseUrl: string,
  profileId: string,
  payload: {
    name?: string;
    language?: string;
    engine?: EngineKind;
    ref_audio_path?: string;
    ref_text?: string;
    rebuild_voice?: boolean;
  }
): Promise<VoiceProfile> {
  const res = await fetch(`${baseUrl}/api/profiles/${profileId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await parseErrorOrJson<{ profile: VoiceProfile }>(res);
  return data.profile;
}

export async function buildProfileVoice(
  baseUrl: string,
  profileId: string
): Promise<VoiceProfile> {
  const res = await fetch(`${baseUrl}/api/profiles/${profileId}/build`, {
    method: "POST",
  });
  const data = await parseErrorOrJson<{ profile: VoiceProfile }>(res);
  return data.profile;
}

export async function deleteProfile(baseUrl: string, profileId: string): Promise<void> {
  const res = await fetch(`${baseUrl}/api/profiles/${profileId}`, {
    method: "DELETE",
  });
  await parseErrorOrJson(res);
}

export async function trimProfileAudio(
  baseUrl: string,
  profileId: string,
  maxSeconds = 12
): Promise<VoiceProfile> {
  const res = await fetch(`${baseUrl}/api/profiles/${profileId}/trim`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ max_seconds: maxSeconds }),
  });
  const data = await parseErrorOrJson<{ profile: VoiceProfile }>(res);
  return data.profile;
}

export async function applyProfileFragment(
  baseUrl: string,
  profileId: string,
  payload: { start_s: number; end_s: number; ref_text?: string }
): Promise<VoiceProfile> {
  const res = await fetch(`${baseUrl}/api/profiles/${profileId}/fragment`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await parseErrorOrJson<{ profile: VoiceProfile }>(res);
  return data.profile;
}

export async function sliceAudio(
  baseUrl: string,
  payload: { audio_path: string; start_s: number; end_s: number }
): Promise<{ path: string; duration_s: number; start_s?: number; end_s?: number }> {
  const res = await fetch(`${baseUrl}/api/audio/slice`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return parseErrorOrJson(res);
}

export function getProfileAudioUrl(baseUrl: string, profileId: string, cacheBust?: number): string {
  return `${baseUrl}/api/profiles/${profileId}/audio${cacheBust ? `?v=${cacheBust}` : ""}`;
}

export function getPreviewAudioUrl(baseUrl: string, path: string): string {
  return `${baseUrl}/api/audio/preview?path=${encodeURIComponent(path)}`;
}

export async function setModelRuntime(
  baseUrl: string,
  modelId: string,
  runtime: "crispasr" | "python"
): Promise<{ settings: AppSettings }> {
  const res = await fetch(`${baseUrl}/api/models/${encodeURIComponent(modelId)}/runtime`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ runtime }),
  });
  return parseErrorOrJson<{ settings: AppSettings }>(res);
}

export async function refreshSapi5Voices(
  baseUrl: string
): Promise<{ voices: { id: string; label: string }[]; languages: string[] }> {
  const res = await fetch(`${baseUrl}/api/tts/sapi5/refresh`, {
    method: "POST",
  });
  return parseErrorOrJson<{ voices: { id: string; label: string }[]; languages: string[] }>(res);
}

export async function fetchBuiltinVoices(
  baseUrl: string,
  modelId?: string,
  language?: string
): Promise<{ id: string; label: string }[]> {
  const params = new URLSearchParams();
  if (modelId) params.set("model_id", modelId);
  if (language) params.set("language", language);
  const qs = params.toString();
  const res = await fetch(`${baseUrl}/api/tts/voices${qs ? `?${qs}` : ""}`);
  if (!res.ok) return [];
  const data = (await res.json()) as { voices?: { id: string; label: string }[] };
  return data.voices || [];
}

export interface PlaySessionStartResponse {
  session_id: string;
  chunks: string[];
}

export interface ChunkSynthResponse {
  index: number;
  audio_url: string;
  duration_s: number;
  sr: number;
  elapsed_s: number;
  rtf: number;
}

export interface SessionSaveResponse {
  mode: "wav";
  record: GenerationRecord;
  saved_path: string;
  audio_url: string;
}

export async function startPlaySession(
  baseUrl: string,
  payload: {
    profile_id: string;
    text: string;
    language?: string;
    voice?: string;
    seed?: number;
    force_stop_captions?: boolean;
  }
): Promise<PlaySessionStartResponse> {
  const res = await fetch(`${baseUrl}/api/tts/session/start`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...payload, mode: "play" }),
  });
  return parseErrorOrJson<PlaySessionStartResponse>(res);
}

export async function synthesizeSessionChunk(
  baseUrl: string,
  sessionId: string,
  index: number,
  forceStopCaptions = false,
  signal?: AbortSignal
): Promise<ChunkSynthResponse> {
  const q = forceStopCaptions ? "?force_stop_captions=true" : "";
  const res = await fetch(`${baseUrl}/api/tts/session/${sessionId}/chunk/${index}${q}`, {
    method: "POST",
    signal,
  });
  return parseErrorOrJson<ChunkSynthResponse>(res);
}

export async function savePlaySession(
  baseUrl: string,
  sessionId: string,
  forceStopCaptions = false
): Promise<SessionSaveResponse> {
  const q = forceStopCaptions ? "?force_stop_captions=true" : "";
  const res = await fetch(`${baseUrl}/api/tts/session/${sessionId}/save${q}`, {
    method: "POST",
  });
  return parseErrorOrJson<SessionSaveResponse>(res);
}

export async function clearPlaySession(baseUrl: string): Promise<void> {
  await fetch(`${baseUrl}/api/tts/session/clear`, { method: "POST" }).catch(() => {});
}

export async function cancelTtsSynthesis(baseUrl: string): Promise<void> {
  await fetch(`${baseUrl}/api/tts/cancel`, { method: "POST" }).catch(() => {});
}

export async function synthesizeTts(
  baseUrl: string,
  payload: {
    profile_id: string;
    text: string;
    language?: string;
    voice?: string;
    mode: "play" | "wav";
    seed?: number;
    force_stop_captions?: boolean;
  }
): Promise<SynthesizeResponse> {
  const res = await fetch(`${baseUrl}/api/tts/synthesize`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return parseErrorOrJson<SynthesizeResponse>(res);
}

export async function transcribeAudioFile(
  baseUrl: string,
  payload: {
    audio_path: string;
    language?: string;
    model_id?: string;
  },
  signal?: AbortSignal
): Promise<TranscribeResponse> {
  const res = await fetch(`${baseUrl}/api/stt/transcribe`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  });
  return parseErrorOrJson<TranscribeResponse>(res);
}

export async function cancelSttTranscription(baseUrl: string): Promise<void> {
  try {
    await fetch(`${baseUrl}/api/stt/cancel`, { method: "POST" });
  } catch {
    /* ignore cancel race if backend already stopped */
  }
}

export async function fetchHistory(baseUrl: string): Promise<GenerationRecord[]> {
  const res = await fetch(`${baseUrl}/api/tts/history`);
  const data = await parseErrorOrJson<{ history: GenerationRecord[] }>(res);
  return data.history;
}

export async function saveHistoryAs(
  baseUrl: string,
  recId: string,
  destPath: string
): Promise<GenerationRecord> {
  const res = await fetch(`${baseUrl}/api/tts/history/${recId}/save_as`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ dest_path: destPath }),
  });
  const data = await parseErrorOrJson<{ record: GenerationRecord }>(res);
  return data.record;
}

export async function deleteHistoryRecord(baseUrl: string, recId: string): Promise<void> {
  const res = await fetch(`${baseUrl}/api/tts/history/${recId}`, {
    method: "DELETE",
  });
  await parseErrorOrJson(res);
}

export async function fetchModelsCatalog(baseUrl: string): Promise<ModelsCatalogResponse> {
  const res = await fetch(`${baseUrl}/api/models/catalog`);
  return parseErrorOrJson<ModelsCatalogResponse>(res);
}

export interface PendingToast {
  title: string;
  message: string;
  progress: number | null;
}

export async function fetchPendingToasts(baseUrl: string): Promise<PendingToast[]> {
  const res = await fetch(`${baseUrl}/api/toasts/pending`);
  const data = await parseErrorOrJson<{ toasts: PendingToast[] }>(res);
  return data.toasts ?? [];
}

export async function startModelDownload(
  baseUrl: string,
  modelId: string,
  quantId?: string
): Promise<DownloadJob> {
  const res = await fetch(`${baseUrl}/api/models/download`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model_id: modelId, quant_id: quantId ?? null }),
  });
  const data = await parseErrorOrJson<{ job: DownloadJob }>(res);
  return data.job;
}

export async function cancelModelDownload(baseUrl: string, jobId: string): Promise<void> {
  const res = await fetch(`${baseUrl}/api/models/downloads/${jobId}/cancel`, {
    method: "POST",
  });
  await parseErrorOrJson(res);
}

export async function removeInstalledModel(
  baseUrl: string,
  modelId: string,
  quantId?: string,
): Promise<{ remaining?: string[] }> {
  const query = quantId ? `?quant_id=${encodeURIComponent(quantId)}` : "";
  const res = await fetch(`${baseUrl}/api/models/${encodeURIComponent(modelId)}${query}`, {
    method: "DELETE",
  });
  return parseErrorOrJson<{ remaining?: string[] }>(res);
}

export async function uninstallLanguagePack(
  baseUrl: string,
  familyId: string,
  language: string,
  installMode: "per_language_checkpoint" | "voices_pack",
): Promise<{ ok: boolean; deleted: string[]; installed_languages: Record<string, string[]> }> {
  const res = await fetch(`${baseUrl}/api/models/uninstall-language`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      family_id: familyId,
      language,
      install_mode: installMode,
    }),
  });
  return parseErrorOrJson(res);
}

export async function inspectHfRepo(baseUrl: string, url: string): Promise<HfInspectResponse> {
  const res = await fetch(`${baseUrl}/api/models/hf/inspect`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url }),
  });
  return parseErrorOrJson<HfInspectResponse>(res);
}

export async function installHfModel(
  baseUrl: string,
  payload: {
    repo_id: string;
    name: string;
    kind: ModelKind;
    files: string[];
  }
): Promise<DownloadJob> {
  const res = await fetch(`${baseUrl}/api/models/hf/install`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await parseErrorOrJson<{ job: DownloadJob }>(res);
  return data.job;
}

export type HubSearchFilters = Partial<Record<"format" | "library" | "language" | "license" | "sort" | "gpu_order", string>>;

export async function searchModelHub(
  baseUrl: string,
  kind: ModelKind,
  query = "",
  page = 1,
  pageSize = 6,
  readyOnly = true,
  filters: HubSearchFilters = {}
): Promise<HubSearchResponse> {
  const params = new URLSearchParams({
    kind,
    q: query,
    page: String(page),
    page_size: String(pageSize),
    ready_only: readyOnly ? "true" : "false",
  });
  for (const [key, value] of Object.entries(filters)) {
    if (value?.trim()) params.set(key, value.trim());
  }
    const res = await fetch(`${baseUrl}/api/models/hub/search?${params.toString()}`);
  return parseErrorOrJson<HubSearchResponse>(res);
}

export async function inspectModelUrl(baseUrl: string, url: string): Promise<HfInspectResponse> {
  const res = await fetch(`${baseUrl}/api/models/url/inspect`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url }),
  });
  return parseErrorOrJson<HfInspectResponse>(res);
}

export async function installModelFromUrl(
  baseUrl: string,
  payload: {
    source: "huggingface" | "modelscope" | "direct";
    repo_id: string;
    name: string;
    kind: ModelKind;
    files: string[];
    direct_urls: Record<string, string>;
    crispasr_ready?: boolean;
    crispasr_backend?: string | null;
    convert_to_gguf?: boolean;
    convert_script?: string | null;
  }
): Promise<DownloadJob> {
  const res = await fetch(`${baseUrl}/api/models/url/install`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await parseErrorOrJson<{ job: DownloadJob }>(res);
  return data.job;
}

export async function importLocalModel(
  baseUrl: string,
  payload: {
    source_path: string;
    name: string;
    kind: ModelKind;
  }
): Promise<CatalogModelEntry> {
  const res = await fetch(`${baseUrl}/api/models/local/import`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await parseErrorOrJson<{ model: CatalogModelEntry }>(res);
  return data.model;
}

export async function fetchSessionSetup(baseUrl: string) {
  const [session, jobs] = await Promise.all([
    fetch(`${baseUrl}/api/live/session/status`).then(res => parseErrorOrJson<RuntimesStatusResponse["speech_cpp"]>(res)),
    fetch(`${baseUrl}/api/runtimes/installs`).then(res => parseErrorOrJson<{ jobs: RuntimeInstallJob[] }>(res)),
  ]);
  return { speech_cpp: session, installs: jobs.jobs };
}

export async function fetchRuntimesStatus(baseUrl: string): Promise<RuntimesStatusResponse> {
  const res = await fetch(`${baseUrl}/api/runtimes/status`);
  return parseErrorOrJson<RuntimesStatusResponse>(res);
}

export async function uninstallSpeechCpp(baseUrl: string): Promise<void> {
  const res = await fetch(baseUrl + "/api/runtimes/speech.cpp", { method: "DELETE" });
  await parseErrorOrJson<{ removed: boolean }>(res);
}

export async function installManagedRuntime(
  baseUrl: string,
  engine: "speech.cpp" | "llama.cpp" | "ptts"
): Promise<RuntimeInstallJob> {
  const res = await fetch(`${baseUrl}/api/runtimes/${encodeURIComponent(engine)}/install`, {
    method: "POST",
  });
  const data = await parseErrorOrJson<{ job: RuntimeInstallJob }>(res);
  return data.job;
}

export type LMStudioDownloadJob = {
  job_id?: string;
  status: "downloading" | "paused" | "completed" | "failed" | "already_downloaded";
  downloaded_bytes?: number;
  total_size_bytes?: number;
};

export async function startLMStudioDownload(baseUrl: string, model: string, quantization?: string) {
  const res = await fetch(baseUrl + "/api/llm/lmstudio/download", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model, quantization }),
  });
  return parseErrorOrJson<LMStudioDownloadJob>(res);
}

export async function fetchLMStudioDownload(baseUrl: string, jobId: string) {
  const res = await fetch(baseUrl + "/api/llm/lmstudio/download/" + encodeURIComponent(jobId));
  return parseErrorOrJson<LMStudioDownloadJob>(res);
}

export type OllamaCloudModel = { id: string; can_chat: boolean; capabilities: string[] };

export async function fetchOllamaCloudCatalog(baseUrl: string, signal?: AbortSignal): Promise<OllamaCloudModel[]> {
  const response = await fetch(baseUrl + "/api/llm/ollama/cloud/catalog", { signal });
  return (await parseErrorOrJson<{ models: OllamaCloudModel[] }>(response)).models;
}

export async function checkOllamaCloudModel(baseUrl: string, model: string): Promise<{ status: string; model?: string }> {
  const response = await fetch(baseUrl + "/api/llm/ollama/cloud/check?model=" + encodeURIComponent(model));
  return parseErrorOrJson(response);
}

export async function fetchLlmModels(
  baseUrl: string,
  provider?: LlmSourceMode
): Promise<LlmModelItem[]> {
  const qs = provider ? `?provider=${encodeURIComponent(provider)}` : "";
  const res = await fetch(`${baseUrl}/api/llm/models${qs}`);
  const data = await parseErrorOrJson<{ models: LlmModelItem[] }>(res);
  return data.models;
}

export async function loadBuiltinLlm(
  baseUrl: string,
  payload: { model_id: string; quant_id?: string; device?: "gpu" | "cpu"; force_stop_captions?: boolean }
): Promise<void> {
  const res = await fetch(`${baseUrl}/api/llm/load`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  await parseErrorOrJson(res);
}

export async function unloadLlm(
  baseUrl: string,
  payload: { provider?: LlmSourceMode; model?: string } = {}
): Promise<string[]> {
  const res = await fetch(`${baseUrl}/api/llm/unload`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await parseErrorOrJson<{ unloaded: string[] }>(res);
  return data.unloaded;
}

export async function startOllamaPull(baseUrl: string, model: string): Promise<OllamaPullJob> {
  const res = await fetch(`${baseUrl}/api/llm/ollama/pull`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model }),
  });
  const data = await parseErrorOrJson<{ job: OllamaPullJob }>(res);
  return data.job;
}

export async function fetchOllamaPulls(baseUrl: string): Promise<OllamaPullJob[]> {
  const res = await fetch(`${baseUrl}/api/llm/ollama/pulls`);
  const data = await parseErrorOrJson<{ jobs: OllamaPullJob[] }>(res);
  return data.jobs;
}

export async function deleteOllamaModel(baseUrl: string, name: string): Promise<void> {
  const res = await fetch(`${baseUrl}/api/llm/ollama/models/${encodeURIComponent(name)}`, {
    method: "DELETE",
  });
  await parseErrorOrJson(res);
}

export async function registerGgufInOllama(
  baseUrl: string,
  payload: { name: string; model_id: string; quant_id?: string }
): Promise<{ ok: boolean; name: string }> {
  const res = await fetch(`${baseUrl}/api/llm/ollama/register-gguf`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return parseErrorOrJson<{ ok: boolean; name: string }>(res);
}

export interface LiveSchemaResponse {
  model_id: string;
  kind: ModelKind;
  engine: string;
  capabilities: CatalogModelEntry["capabilities"];
  parameter_schema: ParameterSpec[];
  metadata: Record<string, unknown>;
}

export interface LivePresetRecord {
  id: string;
  name: string;
  mode: "session" | "live_call";
  model_id: string;
  quant_id: string;
  profile_id: string;
  params: Record<string, unknown>;
  avatar_ext?: string;
  created_at?: number;
  updated_at?: number;
}

export interface VramPlanResponse {
  fit: "optimal" | "tight" | "cpu_only";
  estimated_gpu_mib: number;
  budget_mib: number;
  placements: Record<string, "gpu" | "cpu">;
  note: string;
}

export async function fetchLiveSchema(baseUrl: string, modelId: string): Promise<LiveSchemaResponse> {
  const res = await fetch(`${baseUrl}/api/live/schema/${encodeURIComponent(modelId)}`);
  return parseErrorOrJson<LiveSchemaResponse>(res);
}

export async function fetchLivePresets(baseUrl: string): Promise<LivePresetRecord[]> {
  const res = await fetch(`${baseUrl}/api/live/presets`);
  const data = await parseErrorOrJson<{ presets: LivePresetRecord[] }>(res);
  return data.presets;
}

export async function createLivePreset(
  baseUrl: string,
  payload: Omit<LivePresetRecord, "id" | "avatar_ext" | "created_at" | "updated_at"> & { id?: string }
): Promise<LivePresetRecord> {
  const res = await fetch(`${baseUrl}/api/live/presets`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await parseErrorOrJson<{ preset: LivePresetRecord }>(res);
  return data.preset;
}

export async function updateLivePreset(
  baseUrl: string,
  presetId: string,
  payload: Omit<LivePresetRecord, "id" | "avatar_ext" | "created_at" | "updated_at">
): Promise<LivePresetRecord> {
  const res = await fetch(`${baseUrl}/api/live/presets/${encodeURIComponent(presetId)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await parseErrorOrJson<{ preset: LivePresetRecord }>(res);
  return data.preset;
}

export async function deleteLivePreset(baseUrl: string, presetId: string): Promise<void> {
  const res = await fetch(`${baseUrl}/api/live/presets/${encodeURIComponent(presetId)}`, {
    method: "DELETE",
  });
  await parseErrorOrJson(res);
}

export async function uploadLivePresetAvatar(
  baseUrl: string,
  presetId: string,
  file: File
): Promise<LivePresetRecord> {
  const form = new FormData();
  form.append("file", file);
  const res = await fetch(`${baseUrl}/api/live/presets/${encodeURIComponent(presetId)}/avatar`, {
    method: "POST",
    body: form,
  });
  const data = await parseErrorOrJson<{ preset: LivePresetRecord }>(res);
  return data.preset;
}

export function getLivePresetAvatarUrl(baseUrl: string, presetId: string, cacheBust?: number): string {
  const suffix = cacheBust ? `?v=${cacheBust}` : "";
  return `${baseUrl}/api/live/presets/${encodeURIComponent(presetId)}/avatar${suffix}`;
}

export async function planLiveVram(
  baseUrl: string,
  payload: {
    mode: "session" | "live_call";
    live_vram_mib?: number;
    stt_vram_mib?: number;
    llm_vram_mib?: number;
    tts_vram_mib?: number;
  }
): Promise<VramPlanResponse> {
  const res = await fetch(`${baseUrl}/api/live/vram-plan`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return parseErrorOrJson<VramPlanResponse>(res);
}

export async function startLiveSession(
  baseUrl: string,
  payload: {
    model_id: string;
    quant_id?: string;
    device: "gpu" | "cpu";
    profile_id?: string;
    params: Record<string, unknown>;
    force_stop_captions?: boolean;
  }
): Promise<{ status: Record<string, unknown>; evicted: string[] }> {
  const res = await fetch(`${baseUrl}/api/live/session/start`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return parseErrorOrJson<{ status: Record<string, unknown>; evicted: string[] }>(res);
}

export async function stopLiveSession(baseUrl: string): Promise<void> {
  const res = await fetch(`${baseUrl}/api/live/session/stop`, { method: "POST" });
  await parseErrorOrJson(res);
}

export async function transcribeLiveCallAudio(
  baseUrl: string,
  wavBlob: Blob,
  language = "auto",
  modelId = ""
): Promise<{ text: string; language: string }> {
  const form = new FormData();
  form.append("file", wavBlob, "utterance.wav");
  form.append("language", language);
  form.append("model_id", modelId);
  const res = await fetch(`${baseUrl}/api/live/call/transcribe`, {
    method: "POST",
    body: form,
  });
  return parseErrorOrJson<{ text: string; language: string }>(res);
}

export type LiveChatStreamEvent =
  | { type: "token"; text: string }
  | { type: "sentence"; index: number; text: string }
  | { type: "silent" }
  | { type: "done"; full_text: string }
  | { type: "error"; detail: string };

export async function streamLiveCallChat(
  baseUrl: string,
  payload: {
    messages: Array<{ role: string; content: string }>;
    system_prompt?: string;
    language?: string;
    reaction?: string;
    speak_first?: boolean;
    provider?: LlmSourceMode;
    model?: string;
    temperature?: number;
    top_p?: number;
    max_tokens?: number;
  },
  signal: AbortSignal,
  onEvent: (ev: LiveChatStreamEvent) => void
): Promise<void> {
  const res = await fetch(`${baseUrl}/api/live/call/chat-stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  });
  if (!res.ok || !res.body) {
    throw new Error(`Chat stream failed (HTTP ${res.status})`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buf = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const parts = buf.split("\n\n");
    buf = parts.pop() || "";
    for (const part of parts) {
      const line = part.trim();
      if (!line.startsWith("data:")) continue;
      try {
        onEvent(JSON.parse(line.slice(5).trim()) as LiveChatStreamEvent);
      } catch {
        // ignore malformed chunk
      }
    }
  }
}

export async function emitCaptionOverlayText(
  type: "partial" | "final" | "error",
  text: string
): Promise<void> {
  if (!isTauri()) return;
  await emit("caption", JSON.stringify({ type, text })).catch(() => {});
}
