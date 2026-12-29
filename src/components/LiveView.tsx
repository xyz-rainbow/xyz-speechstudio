import { appendSessionCaption } from "../lib/liveSessionCaption";
import { blankMemory, haruContext, presetTemplate, readMemory, type HaruMemory } from "../lib/haruContext";
import { liveFit, liveQuantOptions } from "../utils/liveQuants";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Camera,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Plus,
  Captions,
  Cpu,
  Brain,
  Download,
  History,
  Loader2,
  MessageCircle,
  Mic,
  MicOff,
  Phone,
  PhoneOff,
  Radio,
  Save,
  Send,
  SlidersHorizontal,
  Smile,
  Volume2,
  VolumeX,
} from "lucide-react";
import { clsx } from "clsx";
import { useI18n } from "../i18n";
import {LocalHistoryPanel,RecordsPanel,useCallRecording} from "../lib/liveHistoryIntegration";
import {liveHistoryParameters} from "../lib/liveHistoryStore";
import { LiveCallController } from "../lib/liveCallController";
import { LiveDialogueClient } from "../lib/liveDialogueClient";
import { MicrophoneMonitor } from "./MicrophoneMonitor";
import { playInterfaceSound, startConnectingSound, stopConnectingSound } from "../lib/interfaceSounds";
import {
  createLivePreset,
  deleteLivePreset,
  emitCaptionOverlayText,
  fetchLivePresets,
  fetchLiveSchema,
  fetchLlmModels,
  fetchModelsCatalog,
  fetchRuntimesStatus,
  fetchSessionSetup,
  getLivePresetAvatarUrl,
  hideOverlayWindow,
  installManagedRuntime,
  LiveCaptionsConflictError,
  loadBuiltinLlm,
  planLiveVram,
  showOverlayWindow,
  startLiveSession,
  startModelDownload,
  stopLiveSession,
  updateLivePreset,
  uploadLivePresetAvatar,
  type LivePresetRecord,
  type VramPlanResponse,
} from "../services/api";
import type {
  AppSettings,
  CatalogModelEntry,
  DownloadJob,
  LlmModelItem,
  LlmSourceMode,
  ModelKind,
  ParameterSpec,
  RuntimesStatusResponse,
  VoiceProfile,
  VramStatus,
} from "../types";
import { buildLocalSttOptions } from "../utils/sttOptions";
import { BorderBeamButton } from "./BorderBeamButton";
import type { CallIslandState } from "./FloatingCallIsland";
import { GlassCard } from "./GlassCard";
import { LiveSettingsDrawer } from "./LiveSettingsDrawer";
import { ModelQuantSplitPill } from "./ModelQuantSplitPill";
import { SchemaConfigModal } from "./SchemaConfigModal";
import { StudioSelect, type StudioSelectOption } from "./StudioSelect";

interface LiveViewProps {
  baseUrl: string;
  catalog: CatalogModelEntry[];
  settings: AppSettings;
  profiles: VoiceProfile[];
  vram: VramStatus | null;
  onSaveSettings: (next: AppSettings) => Promise<void>;
  onAfterGpuAction: () => void;
  onCallStateChange: (state: CallIslandState) => void;
  onOpenModels?: (kind: ModelKind) => void;
  onCatalogChange?: (models: CatalogModelEntry[]) => void;
  hangUpRef: React.MutableRefObject<(() => Promise<void>) | null>;
  muteToggleRef: React.MutableRefObject<(() => void) | null>;
}

const QUICK_EMOJIS = ["👍", "😂", "❤️", "😮", "🤔", "👏", "🔥"];
const EXTRA_EMOJIS = ["😊", "🎉", "😢", "🙏", "😎", "🤩", "👀", "💯", "✨", "🫡", "😴", "🤯"];

const LIVE_PRESET_STORAGE_KEY = "live.lastPresetId";
function localQuantKey(profile: string, kind: "live" | "stt", model: string) {
  return "live.localQuant." + JSON.stringify([profile || "_draft", kind, model]);
}
function readLocalQuant(profile: string, kind: "live" | "stt", model: string): string {
  if (!model) return "";
  try { return localStorage.getItem(localQuantKey(profile, kind, model)) || ""; }
  catch { return ""; }
}
function rememberLocalQuant(profile: string, kind: "live" | "stt", model: string, quant: string) {
  if (!model || !quant) return;
  try { localStorage.setItem(localQuantKey(profile, kind, model), quant); }
  catch { /* Unavailable in this session. */ }
}
const LIVE_PRESET_COLORS = ["#7c3aed", "#2563eb", "#0e7490", "#047857", "#a16207", "#be185d", "#b45309", "#4338ca"];

function randomLivePresetColor() {
  return LIVE_PRESET_COLORS[Math.floor(Math.random() * LIVE_PRESET_COLORS.length)];
}

function livePresetColor(id: string) {
  try {
    const stored = localStorage.getItem("live.profileColor." + id);
    if (stored && LIVE_PRESET_COLORS.includes(stored)) return stored;
  } catch { /* Storage unavailable. */ }
  const hash = Array.from(id).reduce((value, ch) => Math.imul(value, 31) + ch.charCodeAt(0) | 0, 0);
  return LIVE_PRESET_COLORS[(hash >>> 0) % LIVE_PRESET_COLORS.length];
}

function ensureLivePresetColors(presets: LivePresetRecord[]) {
  try {
    const used = new Set<string>();
    const missing: LivePresetRecord[] = [];
    for (const preset of presets) {
      const color = localStorage.getItem("live.profileColor." + preset.id);
      if (color && LIVE_PRESET_COLORS.includes(color)) used.add(color);
      else missing.push(preset);
    }
    for (const preset of missing) {
      const available = LIVE_PRESET_COLORS.filter(color => !used.has(color));
      const color = available.length ? available[Math.floor(Math.random() * available.length)] : randomLivePresetColor();
      localStorage.setItem("live.profileColor." + preset.id, color);
      used.add(color);
    }
  } catch { /* Stable color by ID is still available if storage is unavailable. */ }
}

function livePresetNeighbors(count: number, index: number): [number, number] {
  if (count === 0) return [-1, -1];
  if (index < 0) return [-1, 0];
  if (count === 1) return [-1, -1];
  return [(index + count - 1) % count, (index + 1) % count];
}

function rememberLivePreset(id: string) {
  try {
    if (id) localStorage.setItem(LIVE_PRESET_STORAGE_KEY, id);
    else localStorage.removeItem(LIVE_PRESET_STORAGE_KEY);
  } catch { /* Storage unavailable. */ }
}

function useLivePanel(key: string, fallback: boolean) {
  const [open, setOpen] = useState(() => {
    try {
      const value = localStorage.getItem(key);
      return value === null ? fallback : value === "true";
    } catch { return fallback; }
  });
  const update = (value: boolean) => {
    setOpen(value);
    try { localStorage.setItem(key, String(value)); } catch { /* Session only */ }
  };
  return [open, update] as const;
}

function dialogueParams(values: Record<string, unknown>) {
  const result = { ...values };
  delete result.voice; // Resolved from profile_id by the server.
  delete result.type;
  for (const key of ["temperature", "top_p", "top_k", "guidance_scale", "eop_bias", "seed", "max_seconds"]) {
    const value = result[key];
    if (typeof value !== "string") continue;
    if (!value.trim()) delete result[key];
    else if (Number.isFinite(Number(value))) result[key] = Number(value);
  }
  return result;
}

function formatTimer(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export const LiveView: React.FC<LiveViewProps> = ({
  baseUrl,
  catalog,
  settings,
  profiles,
  vram,
  onSaveSettings,
  onAfterGpuAction,
  onCallStateChange,
  onOpenModels,
  onCatalogChange,
  hangUpRef,
  muteToggleRef,
}) => {
  const { t } = useI18n();
  const [mode, setMode] = useState<"live_call" | "session">("session");
  const [library, setLibrary] = useState<"history" | "records" | null>(null);
  const historyOpen = library === "history";
  const capture = useCallRecording();
  const [presets, setPresets] = useState<LivePresetRecord[]>([]);
  const [selectedPresetId, setSelectedPresetId] = useState("");
  const [draftProfileColor, setDraftProfileColor] = useState(randomLivePresetColor);
  const [presetsLoaded, setPresetsLoaded] = useState(false);
  const [presetSaving, setPresetSaving] = useState(false);
  const restoredPreset = useRef(false);
  const draftAvatar = useRef<File | null>(null);
  const carouselTrackRef = useRef<HTMLDivElement | null>(null);
  const carouselDirection = useRef<"previous" | "next" | null>(null);
  const memoryKey = "live.haru.memory." + (selectedPresetId || "_default");
  const [memoryState, setMemoryState] = useState(() => ({ key: memoryKey, value: readMemory(memoryKey) }));
  const memory = memoryState.key === memoryKey ? memoryState.value : readMemory(memoryKey);
  const saveMemory = (value: HaruMemory, key = memoryKey) => {
    setMemoryState({ key, value });
    try { localStorage.setItem(key, JSON.stringify(value)); }
    catch { setError(t("live.memoryFailed")); }
  };
  const [contactName, setContactName] = useState("Haru");
  const [avatarUrl, setAvatarUrl] = useState<string>("");
  const [avatarBust, setAvatarBust] = useState(0);
  const avatarInputRef = useRef<HTMLInputElement | null>(null);
  const contactNameRef = useRef<HTMLInputElement | null>(null);

  // Selected pipeline models
  const liveModels = useMemo(() => catalog.filter((m) => m.kind === "live"), [catalog]);
  const sttOptions = useMemo(() => buildLocalSttOptions(catalog), [catalog]);
  const ttsModels = useMemo(() => catalog.filter((m) => m.kind === "tts"), [catalog]);
  const llmCatalogModels = useMemo(() => catalog.filter((m) => m.kind === "llm"), [catalog]);

  const [selectedLiveModelId, setSelectedLiveModelId] = useState("");
  const [selectedLiveQuant, setSelectedLiveQuant] = useState("");
  const [selectedSttId, setSelectedSttId] = useState("");
  const [selectedSttQuant, setSelectedSttQuant] = useState("");
  const [selectedLlmSource, setSelectedLlmSource] = useState<LlmSourceMode>(settings.llm_source || "local");
  const [selectedLlmModel, setSelectedLlmModel] = useState(settings.active_llm_model || "");
  const [providerLlmList, setProviderLlmList] = useState<LlmModelItem[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);
  const profileId = selectedProfileId ?? profiles[0]?.id ?? "";
  const [selectedLanguage, setSelectedLanguage] = useState("es");
  const [device, setDevice] = useState<"gpu" | "cpu">("gpu");
  const [speakFirst, setSpeakFirst] = useState(false);

  // Schema & parameters
  const [schema, setSchema] = useState<ParameterSpec[]>([]);
  const [params, setParams] = useState<Record<string, unknown>>({
    name: "Haru",
    language: "es",
    backchannel: "mid",
    max_seconds: 120,
    temperature: 0.7,
    top_k: 25,
    top_p: 1,
    guidance_scale: 1.5,
    eop_bias: 0,
  });
  const [customOpen, setCustomOpen] = useState(false);
  const [vramPlan, setVramPlan] = useState<VramPlanResponse | null>(null);
  const [downloads, setDownloads] = useState<DownloadJob[]>([]);
  const [runtimesStatus, setRuntimesStatus] = useState<Partial<RuntimesStatusResponse> | null>(null);
  const [setupBusy, setSetupBusy] = useState(false);

  // Active call state
  const [callActive, setCallActive] = useState(false);
  const [callStatus, setCallStatus] = useState<"connecting" | "listening" | "thinking" | "speaking" | "closed">("closed");
  const [elapsedSec, setElapsedSec] = useState(0);
  const [muted, setMuted] = useState(false);
  const [speakerMuted, setSpeakerMuted] = useState(false);
  const [outputVolume, setOutputVolume] = useState(1);
  const [inlineCaptions, setInlineCaptions] = useState(true);
  const [desktopOverlay, setDesktopOverlay] = useState(false);
  const overlayEnabled = useRef(false);
  overlayEnabled.current = desktopOverlay;
  const [vadSensitivity, setVadSensitivity] = useState(0.035);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [micPanelOpen, setMicPanelOpen] = useLivePanel("live.panel.microphone", false);
  const [modelOpen, setModelOpen] = useLivePanel("live.panel.model", true);
  const [memoryOpen, setMemoryOpen] = useLivePanel("live.panel.profile-memory", false);
  const [continuous, setContinuous] = useState(false);
  const [limitedContext, setLimitedContext] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const continuousActive = useRef(false);
  const [micDeviceId, setMicDeviceId] = useState("");
  const [micOptions, setMicOptions] = useState<Array<{ value: string; label: string }>>([]);
  const [micUnavailable, setMicUnavailable] = useState(false);
  const rememberMicrophone = (id: string) => {
    setMicDeviceId(id);
    setMicUnavailable(false);
    try { localStorage.setItem("speechstudio.live.mic", id); } catch { /* Session only */ }
  };
  useEffect(() => {
    const media = navigator.mediaDevices;
    if (!media?.enumerateDevices) return;
    let disposed = false;
    let request = 0;
    const refresh = async () => {
      const current = ++request;
      const devices = await media.enumerateDevices().catch(() => []);
      if (disposed || current !== request) return;
      const choices = devices.filter(d => d.kind === "audioinput" && d.deviceId && d.deviceId !== "default")
        .map((d, i) => ({ value: d.deviceId, label: d.label || `Mic ${i + 1}` }));
      setMicOptions(choices);
      if (callActive) return;
      try {
        const saved = localStorage.getItem("speechstudio.live.mic");
        const available = choices.find(d => d.value === saved);
        setMicUnavailable(Boolean(saved && !available));
        setMicDeviceId(available?.value ?? "");
      } catch { /* Keep current selection */ }
    };
    void refresh();
    media.addEventListener("devicechange", refresh);
    return () => {
      disposed = true;
      media.removeEventListener("devicechange", refresh);
    };
  }, [callActive, settingsOpen]);
  const microphoneChoices = [{ value: "", label: t("live.systemMic") }, ...micOptions];
  const [reactionOpen, setReactionOpen] = useState(false);
  const [showExtraEmojis, setShowExtraEmojis] = useState(false);
  const [messageDraft, setMessageDraft] = useState("");
  const [floatingBubble, setFloatingBubble] = useState<{ text: string; key: number } | null>(null);
  const [userCaption, setUserCaption] = useState("");
  const [modelCaption, setModelCaption] = useState("");
  const [inLevel, setInLevel] = useState(0);
  const [audioNotice, setAudioNotice] = useState("");
  const [outLevel, setOutLevel] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmCaptions, setConfirmCaptions] = useState(false);

  const sessionClientRef = useRef<LiveDialogueClient | null>(null);
  const callCtrlRef = useRef<LiveCallController | null>(null);
  const timerRef = useRef<number | null>(null);
  const bubbleTimerRef = useRef<number | null>(null);

  const refreshReadiness = useCallback(async () => {
    if (!baseUrl) return;
    try {
      const [catRes, rtRes] = await Promise.all([
        fetchModelsCatalog(baseUrl),
        mode === "session" ? fetchSessionSetup(baseUrl) : fetchRuntimesStatus(baseUrl),
      ]);
      setDownloads(catRes.downloads || []);
      onCatalogChange?.(catRes.models);
      if (rtRes) setRuntimesStatus(rtRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [baseUrl, mode, onCatalogChange]);

  useEffect(() => {
    void refreshReadiness();
  }, [refreshReadiness]);

  const hasActiveSetupJob = useMemo(() => {
    const dlActive = downloads.some((d) => d.status === "queued" || d.status === "downloading");
    const rtActive = Boolean(
      runtimesStatus?.installs?.some((j) =>
        ["queued", "downloading", "verifying", "extracting"].includes(j.status)
      )
    );
    return dlActive || rtActive;
  }, [downloads, runtimesStatus]);

  useEffect(() => {
    if (!hasActiveSetupJob) return;
    const timer = window.setInterval(() => {
      void refreshReadiness();
    }, 1000);
    return () => window.clearInterval(timer);
  }, [hasActiveSetupJob, refreshReadiness]);

  // Sync defaults from catalog & settings (prefer installed models when catalog updates)
  useEffect(() => {
    if (liveModels.length === 0) return;
    const current = liveModels.find((m) => m.id === selectedLiveModelId);
    if (!current) {
      const preferred =
        liveModels.find((m) => m.id === settings.active_live_model && m.installed) ||
        liveModels.find((m) => m.installed) ||
        liveModels[0];
      setSelectedLiveModelId(preferred.id);
      setSelectedLiveQuant(
        readLocalQuant(selectedPresetId, "live", preferred.id) ||
        (preferred.id === settings.active_live_model && settings.active_live_quant &&
          preferred.installed_quants.includes(settings.active_live_quant) && settings.active_live_quant) ||
        preferred.installed_quant ||
          preferred.quants.find((q) => q.recommended)?.id ||
          preferred.quants[0]?.id ||
          ""
      );
    } else if (!current.quants.some(q => q.id === selectedLiveQuant)) {
      const saved = readLocalQuant(selectedPresetId, "live", current.id);
      const fallback = current.id === settings.active_live_model ? settings.active_live_quant : "";
      const choices = [saved, fallback, current.installed_quant, current.quants.find(q => q.recommended)?.id, current.quants[0]?.id];
      setSelectedLiveQuant(choices.find(q => current.quants.some(option => option.id === q)) ?? "");
    }
  }, [liveModels, selectedLiveModelId, selectedLiveQuant, selectedPresetId, settings.active_live_model, settings.active_live_quant]);

  useEffect(() => {
    if (!selectedSttId && sttOptions.length > 0) {
      const first = sttOptions[0];
      setSelectedSttId(first.baseId);
      setSelectedSttQuant(readLocalQuant(selectedPresetId, "stt", first.baseId) || first.id.replace(`${first.baseId}-`, ""));
    }
  }, [sttOptions, selectedSttId, selectedPresetId]);

  useEffect(() => {
    setSelectedLlmSource(settings.llm_source || "local");
    if (settings.active_llm_model) setSelectedLlmModel(settings.active_llm_model);
  }, [settings.llm_source, settings.active_llm_model]);

  // Load presets
  const refreshPresets = useCallback(async () => {
    if (!baseUrl) return;
    try {
      const list = await fetchLivePresets(baseUrl);
      ensureLivePresetColors(list);
      setPresets(list);
      setPresetsLoaded(true);
    } catch {
      // ignore
    }
  }, [baseUrl]);

  useEffect(() => {
    void refreshPresets();
    window.addEventListener("focus", refreshPresets);
    return () => window.removeEventListener("focus", refreshPresets);
  }, [refreshPresets]);

  // Published Ollama Cloud aliases may not be registered in the local provider list.
  const isOllamaCloudAlias = (id: string) => /^[a-z0-9][a-z0-9._-]*:(?:cloud|[a-z0-9][a-z0-9._-]*-cloud)$/i.test(id);

  // Load LLM provider models for Live Call selector
  useEffect(() => {
    if (!baseUrl || mode !== "live_call") return;
    let ignore = false;
    fetchLlmModels(baseUrl, selectedLlmSource)
      .then((list) => {
        if (ignore) return;
        setProviderLlmList(list);
        if (list.length > 0) {
          setSelectedLlmModel((prev) =>
            prev && (list.some((m) => m.id === prev) || (selectedLlmSource === "ollama" && isOllamaCloudAlias(prev))) ? prev : list[0].id
          );
        }
      })
      .catch(() => { if (!ignore) setProviderLlmList([]); });
    return () => { ignore = true; };
  }, [baseUrl, mode, selectedLlmSource]);

  // Load declarative ParameterSchema from backend
  const schemaTargetId =
    mode === "session"
      ? selectedLiveModelId
      : llmCatalogModels[0]?.id || "";
  useEffect(() => {
    if (!baseUrl) return;
    if (!schemaTargetId) {
      setSchema([]);
      return;
    }
    fetchLiveSchema(baseUrl, schemaTargetId)
      .then((res) => setSchema(res.parameter_schema || []))
      .catch(() => setSchema([]));
  }, [baseUrl, schemaTargetId]);

  const activeLiveEntry = liveModels.find((m) => m.id === selectedLiveModelId) || liveModels[0];
  const isHaru = mode === "session" && activeLiveEntry?.id === "haru-4b";
  const formValues = mode === "session"
    ? { ...params, ...(isHaru ? { other_name: memory.name } : {}), name: contactName, language: selectedLanguage, speak_first: speakFirst, voice: profileId }
    : params;
  const updateForm = (next: Record<string, unknown>) => {
    if (mode === "session") {
      if (typeof next.name === "string") setContactName(next.name);
      if (typeof next.language === "string") setSelectedLanguage(next.language);
      if (typeof next.speak_first === "boolean") setSpeakFirst(next.speak_first);
      if (typeof next.voice === "string") setSelectedProfileId(next.voice);
    }
    if (isHaru && typeof next.other_name === "string" && next.other_name !== memory.name) {
      saveMemory({ ...memory, name: next.other_name.slice(0, 48) });
    }
    setParams(next);
  };

  // Compute VRAM placement preview
  const liveVramEst =
    activeLiveEntry?.quants.find((x) => x.id === selectedLiveQuant)?.vram_mib ??
    activeLiveEntry?.vram_mib ??
    4800;
  const llmVramEst =
    selectedLlmSource === "local"
      ? llmCatalogModels.find((m) => m.id === selectedLlmModel)?.vram_mib ?? 2900
      : 0;
  const ttsVramEst =
    ttsModels.find((m) => settings.active_tts_model.startsWith(m.id))?.vram_mib ?? 1400;
  useEffect(() => {
    if (!baseUrl) return;
    planLiveVram(baseUrl, {
      mode,
      live_vram_mib: liveVramEst,
      stt_vram_mib: 650,
      llm_vram_mib: llmVramEst,
      tts_vram_mib: ttsVramEst,
    })
      .then(setVramPlan)
      .catch(() => setVramPlan(null));
  }, [baseUrl, mode, liveVramEst, llmVramEst, ttsVramEst]);

  // Clean up timers, sounds, and active call handles on unmount
  useEffect(() => {
    return () => {
      if (timerRef.current) {
        window.clearInterval(timerRef.current);
        timerRef.current = null;
      }
      if (bubbleTimerRef.current) {
        window.clearTimeout(bubbleTimerRef.current);
        bubbleTimerRef.current = null;
      }
      stopConnectingSound();
      void sessionClientRef.current?.hangUp();
      void callCtrlRef.current?.stop();
    };
  }, []);

  // Timer & FloatingCallIsland synchronization
  useEffect(() => {
    if (!callActive) {
      if (timerRef.current) {
        window.clearInterval(timerRef.current);
        timerRef.current = null;
      }
      setElapsedSec(0);
      return;
    }
    timerRef.current = window.setInterval(() => setElapsedSec((s) => s + 1), 1000);
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
    };
  }, [callActive]);

  useEffect(() => {
    onCallStateChange({
      active: callActive,
      contactName: contactName || (activeLiveEntry?.name ?? "Live"),
      timerLabel: formatTimer(elapsedSec),
      muted,
      status: callStatus,
      avatarUrl: avatarUrl || undefined,
    });
  }, [callActive, contactName, elapsedSec, muted, callStatus, avatarUrl, activeLiveEntry?.name, onCallStateChange]);

  // Keyboard shortcut: M to toggle mute when not typing
  useEffect(() => {
    if (!callActive) return;
    const onKey = (ev: KeyboardEvent) => {
      const tag = (ev.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (ev.key.toLowerCase() === "m") {
        setMuted((prev) => {
          const next = !prev;
          sessionClientRef.current?.setMuted(next);
          callCtrlRef.current?.setMuted(next);
          return next;
        });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [callActive]);

  const canInjectText =
    mode === "live_call"
      ? true
      : Boolean(activeLiveEntry?.capabilities?.live_text_injection);

  const toggleMute = useCallback(() => {
    setMuted((prev) => {
      const next = !prev;
      sessionClientRef.current?.setMuted(next);
      callCtrlRef.current?.setMuted(next);
      return next;
    });
  }, []);

  const toggleSpeaker = () => {
    setSpeakerMuted((prev) => {
      const next = !prev;
      const vol = next ? 0 : outputVolume;
      sessionClientRef.current?.setOutputVolume(vol);
      callCtrlRef.current?.setOutputVolume(vol);
      return next;
    });
  };

  const handleVolumeChange = (vol: number) => {
    setOutputVolume(vol);
    if (!speakerMuted) {
      sessionClientRef.current?.setOutputVolume(vol);
      callCtrlRef.current?.setOutputVolume(vol);
    }
  };

  const handleToggleDesktopOverlay = async () => {
    const next = !desktopOverlay;
    setDesktopOverlay(next);
    if (next) {
      await showOverlayWindow(null).catch(() => {});
    } else {
      await hideOverlayWindow().catch(() => {});
    }
  };

  const showBubble = (text: string) => {
    if (bubbleTimerRef.current) window.clearTimeout(bubbleTimerRef.current);
    setFloatingBubble({ text, key: Date.now() });
    bubbleTimerRef.current = window.setTimeout(() => setFloatingBubble(null), 2800);
  };

  const handleSendReaction = async (text: string, isEmoji: boolean) => {
    const clean = text.trim();
    if (!clean || !canInjectText) return;
    showBubble(clean);
    setMessageDraft("");
    setShowExtraEmojis(false);
    if (isEmoji) setReactionOpen(false);
    if (callCtrlRef.current) {
      await callCtrlRef.current.sendReactionOrMessage(clean, isEmoji);
    }
  };

  const sessionGeneration = useRef(0);
  const callSoundActive = useRef(false);
  useEffect(() => () => stopConnectingSound(), []);
  const hangUp = useCallback(async () => {
    sessionGeneration.current++;
    const closing = continuousActive.current ? sessionClientRef.current?.hangUp() : undefined;
    continuousActive.current = false;
    setReconnecting(false);
    setLimitedContext(false);
    await capture.stop();
    if (callSoundActive.current) {
      callSoundActive.current = false;
      playInterfaceSound("hangup");
    } else {
      stopConnectingSound();
    }
    await (closing ?? sessionClientRef.current?.hangUp())?.catch(() => {});
    sessionClientRef.current = null;
    await callCtrlRef.current?.stop().catch(() => {});
    callCtrlRef.current = null;
    if (mode === "session" && baseUrl) {
      await stopLiveSession(baseUrl).catch(() => {});
    }
    if (desktopOverlay) {
      await hideOverlayWindow().catch(() => {});
      setDesktopOverlay(false);
    }
    setCallActive(false);
    setCallStatus("closed");
    setSettingsOpen(false);
    setReactionOpen(false);
    setInLevel(0);
    setAudioNotice("");
    setOutLevel(0);
    onAfterGpuAction();
  }, [baseUrl, desktopOverlay, mode, onAfterGpuAction, capture.stop]);

  useEffect(() => {
    hangUpRef.current = hangUp;
    muteToggleRef.current = toggleMute;
  }, [hangUp, toggleMute, hangUpRef, muteToggleRef]);

  const startCall = async (forceStopCaptions = false) => {
    if (!baseUrl || presetDeleteLock.current) return;
    const generation = ++sessionGeneration.current;
    setError(null);
    setConfirmCaptions(false);
    setUserCaption("");
    setModelCaption("");
    setCallActive(true);
    setCallStatus("connecting");
    callSoundActive.current = true;
    if (mode === "session") startConnectingSound();

    try {
      if (mode === "session") {
        if (!activeLiveEntry || !activeLiveEntry.installed) {
          throw new Error(t("live.noLiveModel"));
        }
        const mergedParams: Record<string, unknown> = {
          ...dialogueParams(params),
          name: contactName || String(params.name || "Haru"),
          language: selectedLanguage,
          speak_first: speakFirst,
        };
        const initial = isHaru ? haruContext(mergedParams, memory) : mergedParams;
        await startLiveSession(baseUrl, {
          model_id: activeLiveEntry.id,
          quant_id: selectedLiveQuant || undefined,
          device: device === "cpu" || vram?.available === false ||
            liveFit(selectedQuant?.vram_mib ?? activeLiveEntry.vram_mib, vram) === "exceeds"
            ? "cpu" : device,
          profile_id: profileId || undefined,
          // Use the socket for the initial greeting so the CLI default stays off on resume.
          params: continuous && activeLiveEntry.id === "haru-4b"
            ? { ...initial, speak_first: false } : initial,
          force_stop_captions: forceStopCaptions,
        });

        if (generation !== sessionGeneration.current) {
          if (!sessionClientRef.current) await stopLiveSession(baseUrl);
          return;
        }
        const client = new LiveDialogueClient(baseUrl, {
          onStateChange: (st) => {
            if (generation !== sessionGeneration.current) return;
            if (st === "closed") void hangUp();
            else setCallStatus(st);
          },
          onMemory: next => {
            if (generation === sessionGeneration.current) saveMemory(next);
          },
          onTranscriptUnavailable: () => {
            if (generation === sessionGeneration.current) setLimitedContext(true);
          },
          onModelText: (txt) => {
            if (generation !== sessionGeneration.current) return;
            setModelCaption(prev => appendSessionCaption(prev, txt));
            if (overlayEnabled.current) void emitCaptionOverlayText("final", txt);
          },
          onLevels: (i, o) => {
            if (i !== null) setInLevel(i);
            if (o !== null) setOutLevel(o);
          },
          onProgress: (silence, waiting) => {
            if (generation !== sessionGeneration.current) return;
            if (silence >= 6) setModelCaption("");
            setAudioNotice(waiting >= 12 && silence >= 12 ? t("live.modelSilent") : "");
          },
          onContinuityFailure: (reason) => {
            if (generation !== sessionGeneration.current) return;
            setError(t(reason === "retries" ? "live.reconnectFailed" :
              reason === "shortSegments" ? "live.continuityShortSegments" : "live.continuityUnsafe"));
          },
          onError: (msg) => setError(continuousActive.current ? t("live.reconnectFailed") : msg),
        });
        client.setMuted(muted);
        client.setOutputVolume(speakerMuted ? 0 : outputVolume);
        sessionClientRef.current = client;
        if (continuous && activeLiveEntry.id === "haru-4b") {
          continuousActive.current = true;
          let connected = false;
          await client.connectContinuous(mergedParams, micDeviceId || undefined, waiting => {
            if (generation !== sessionGeneration.current) return;
            setReconnecting(waiting);
            if (!waiting) {
              setCallStatus("listening");
              if (!connected) {
                connected = true;
                playInterfaceSound("connected");
                onAfterGpuAction();
              }
            }
          }, memory);
          return;
        }
        await client.connect(initial, micDeviceId || undefined);
        if (generation !== sessionGeneration.current) {
          await client.hangUp();
          return;
        }
        playInterfaceSound("connected");
        onAfterGpuAction();
      } else {
        if (selectedLlmSource === "local" && selectedLlmModel) {
          await loadBuiltinLlm(baseUrl, {
            model_id: selectedLlmModel,
            device: vramPlan?.placements?.llm || "gpu",
            force_stop_captions: forceStopCaptions,
          });
          if (generation !== sessionGeneration.current) return;
        }
        const sttModelId = selectedSttId && selectedSttQuant
          ? `${selectedSttId}-${selectedSttQuant}`
          : settings.active_stt_model;
        const ctrl = new LiveCallController(
          {
            baseUrl,
            language: selectedLanguage,
            sttModelId,
            llmProvider: selectedLlmSource,
            llmModel: selectedLlmModel,
            ttsProfileId: profileId || "builtin",
            systemPrompt: String(params.system_prompt || params.persona || ""),
            temperature: Number(params.temperature ?? 0.7),
            topP: Number(params.top_p ?? 0.9),
            maxTokens: Number(params.max_tokens ?? 220),
            speakFirst,
            vadThreshold: vadSensitivity,
            micDeviceId: micDeviceId || undefined,
          },
          {
            onStateChange: (st) => setCallStatus(st),
            onUserTranscript: (txt) => setUserCaption(txt),
            onModelText: (txt) => {
              setModelCaption(txt);
              if (overlayEnabled.current) void emitCaptionOverlayText("final", txt);
            },
            onLevels: (i, o) => {
              setInLevel(i);
              setOutLevel(o);
            },
            onError: (msg) => setError(msg),
          }
        );
        ctrl.setMuted(muted);
        ctrl.setOutputVolume(speakerMuted ? 0 : outputVolume);
        callCtrlRef.current = ctrl;
        await ctrl.start();
        if (generation !== sessionGeneration.current) {
          await ctrl.stop();
          return;
        }
        playInterfaceSound("connected");
        onAfterGpuAction();
      }
    } catch (err) {
      if (generation !== sessionGeneration.current) return;
      callSoundActive.current = false;
      stopConnectingSound();
      await hangUp();
      if (err instanceof LiveCaptionsConflictError) {
        setConfirmCaptions(true);
      } else {
        playInterfaceSound("error");
        setError(err instanceof Error ? err.message : String(err));
      }
    }
  };

  const handleApplyReconnect = async () => {
    const client = sessionClientRef.current;
    if (!client || callStatus === "connecting") return;
    const generation = ++sessionGeneration.current;
    sessionClientRef.current = null;
    setSettingsOpen(false);
    setCallStatus("connecting");
    setError(null);
    try {
      // speech.cpp owns a single dialogue and retains CLI defaults until stopped.
      await client.hangUp();
      await stopLiveSession(baseUrl);
      if (generation === sessionGeneration.current) await startCall();
    } catch (err) {
      await hangUp();
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleAvatarUpload = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = "";
    if (!file) return;
    if (selectedPresetId && baseUrl) {
      try {
        await uploadLivePresetAvatar(baseUrl, selectedPresetId, file);
        const bust = Date.now();
        setAvatarBust(bust);
        setAvatarUrl(getLivePresetAvatarUrl(baseUrl, selectedPresetId, bust));
        await refreshPresets();
        return;
      } catch {
        // fall through to local data URL preview
      }
    }
    if (!selectedPresetId) draftAvatar.current = file;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") setAvatarUrl(reader.result);
    };
    reader.readAsDataURL(file);
  };

  const [presetDeleting, setPresetDeleting] = useState(false);
  const presetDeleteLock = useRef(false);
  const profilePayload = {
    name: contactName.trim() || "Preset",
    mode,
    model_id: mode === "session" ? selectedLiveModelId : selectedLlmModel,
    quant_id: presets.find(p => p.id === selectedPresetId)?.quant_id || "",
    profile_id: profileId,
    params: {
      ...(isHaru ? presetTemplate(formValues) : formValues),
      language: selectedLanguage,
      speak_first: speakFirst,
      _studio_live: {
        infinity: mode === "session" && continuous,
        device,
        sttModel: mode === "live_call" ? selectedSttId : "",
        llmSource: mode === "live_call" ? selectedLlmSource : "local",
      },
    },
  };
  const profileSignature = JSON.stringify(profilePayload, (_key, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
      : value);
  const [savedProfileSignature, setSavedProfileSignature] = useState<string | null>(null);
  const captureLoadedProfile = useRef(false);
  useLayoutEffect(() => {
    if (captureLoadedProfile.current) {
      captureLoadedProfile.current = false;
      setSavedProfileSignature(profileSignature);
    }
  });
  const profileDirty = Boolean(contactName.trim()) && (selectedPresetId
    ? savedProfileSignature !== null && savedProfileSignature !== profileSignature
    : presetsLoaded);
  const handleSavePreset = async () => {
    if (!baseUrl || presetSaving || presetDeleteLock.current || !contactName.trim()) return;
    setPresetSaving(true);
    restoredPreset.current = true;
    setError(null);
    try {
      const saved = selectedPresetId
        ? await updateLivePreset(baseUrl, selectedPresetId, profilePayload)
        : await createLivePreset(baseUrl, profilePayload);
      setSavedProfileSignature(profileSignature);
      if (!selectedPresetId) {
        rememberLocalQuant(saved.id, "live", selectedLiveModelId, selectedLiveQuant);
        rememberLocalQuant(saved.id, "stt", selectedSttId, selectedSttQuant);
        try { localStorage.setItem("live.profileColor." + saved.id, draftProfileColor); }
        catch { /* Storage unavailable. */ }
      }
      if (isHaru) saveMemory(memory, "live.haru.memory." + saved.id);
      setSelectedPresetId(saved.id);
      rememberLivePreset(saved.id);
      setPresets(list => list.some(p => p.id === saved.id) ? list.map(p => p.id === saved.id ? saved : p) : [...list, saved]);
      if (!selectedPresetId && draftAvatar.current) {
        const savedWithAvatar = await uploadLivePresetAvatar(baseUrl, saved.id, draftAvatar.current);
        draftAvatar.current = null;
        const bust = Date.now();
        setAvatarBust(bust);
        setAvatarUrl(getLivePresetAvatarUrl(baseUrl, savedWithAvatar.id, bust));
      }
      await refreshPresets();
      setNotice(t("live.presetSaved"));
      window.setTimeout(() => setNotice(null), 1800);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPresetSaving(false);
    }
  };

  const applyPreset = useCallback((pid: string) => {
    const p = presets.find((x) => x.id === pid);
    if (!p || callActive || presetSaving) return;
    restoredPreset.current = true;
    draftAvatar.current = null;
    captureLoadedProfile.current = true;
    setSelectedPresetId(pid);
    rememberLivePreset(pid);
    setMode(p.mode);
    setContactName(p.name);
    if (p.mode === "session" && p.model_id) {
      setSelectedLiveModelId(p.model_id);
      setSelectedLiveQuant(readLocalQuant(pid, "live", p.model_id) || p.quant_id || "");
    } else if (p.model_id) {
      setSelectedLlmModel(p.model_id);
    }
    setSelectedProfileId(p.profile_id || "");
    // Profile UI settings are stored with the preset, never sent to the model.
    const { _studio_live, ...engineParams } = p.params ?? {};
    const ui = _studio_live && typeof _studio_live === "object"
      ? _studio_live as Record<string, unknown> : {};
    setParams(p.model_id === "haru-4b" ? presetTemplate(engineParams) : engineParams);
    setContinuous(p.mode === "session" && ui.infinity === true);
    setDevice(ui.device === "cpu" ? "cpu" : "gpu");
    const sttModel = typeof ui.sttModel === "string" ? ui.sttModel : "";
    setSelectedSttId(sttModel);
    setSelectedSttQuant(p.mode === "live_call" ? (readLocalQuant(pid, "stt", sttModel) || p.quant_id || "") : "");
    setSelectedLlmSource(ui.llmSource === "ollama" || ui.llmSource === "lmstudio" || ui.llmSource === "endpoint" || ui.llmSource === "local"
      ? ui.llmSource : settings.llm_source || "local");
    setSelectedLanguage(typeof p.params?.language === "string" ? p.params.language : "es");
    setSpeakFirst(p.params?.speak_first === true);
    if (p.avatar_ext) {
      setAvatarUrl(getLivePresetAvatarUrl(baseUrl, p.id, avatarBust || Date.now()));
    } else {
      setAvatarUrl("");
    }
  }, [presets, baseUrl, avatarBust, callActive, presetSaving, settings.llm_source]);

  useEffect(() => {
    if (!presetsLoaded || restoredPreset.current || callActive || presetSaving) return;
    restoredPreset.current = true;
    let savedId: string | null = null;
    try { savedId = localStorage.getItem(LIVE_PRESET_STORAGE_KEY); } catch { /* Storage unavailable. */ }
    const saved = presets.find(p => p.id === savedId) ?? presets[0];
    if (saved) applyPreset(saved.id);
    else if (savedId) rememberLivePreset("");
  }, [presetsLoaded, presets, applyPreset, callActive, presetSaving]);

  useLayoutEffect(() => {
    const direction = carouselDirection.current;
    carouselDirection.current = null;
    const track = carouselTrackRef.current;
    if (!direction || !track || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const slots = Array.from(track.querySelectorAll<HTMLElement>("[data-live-profile-slot]"));
    const center = slots.find(slot => slot.dataset.liveProfileSlot === "center");
    if (!center?.animate) return;
    const midpoint = (node: HTMLElement) => {
      const rect = node.getBoundingClientRect();
      return rect.left + rect.width / 2;
    };
    const centerX = midpoint(center);
    const incomingSide = direction === "next" ? "right" : "left";
    const side = slots.find(slot => slot.dataset.liveProfileSlot === incomingSide);
    const travel = side ? midpoint(side) - centerX : direction === "next" ? 32 : -32;
    const animations = slots.map(slot => {
      const pos = slot.dataset.liveProfileSlot;
      const main = pos === "center";
      const entering = pos === incomingSide;
      const offset = main ? travel : entering ? travel * 0.38 : centerX - midpoint(slot);
      return slot.animate([
        { transform: `translateX(${offset}px) scale(${main ? 0.78 : entering ? 0.86 : 1.1})`, opacity: entering ? 0 : main ? 0.5 : 0.42 },
        { transform: "translateX(0) scale(1)", opacity: 1 },
      ], { duration: 250, easing: "cubic-bezier(0.22, 1, 0.36, 1)" });
    });
    return () => animations.forEach(animation => animation.cancel());
  }, [selectedPresetId]);

  const createPresetDraft = () => {
    restoredPreset.current = true;
    draftAvatar.current = null;
    setSavedProfileSignature(null);
    setSelectedPresetId("");
    setDraftProfileColor(randomLivePresetColor());
    setContinuous(false);
    setAvatarUrl("");
    setContactName("");
    requestAnimationFrame(() => contactNameRef.current?.focus());
  };

  // Build dropdown options
  const sttBaseGroups = useMemo(() => {
    const map = new Map<string, { label: string; quants: StudioSelectOption[] }>();
    for (const opt of sttOptions) {
      const q = opt.id.startsWith(`${opt.baseId}-`) ? opt.id.slice(opt.baseId.length + 1) : opt.id;
      const cur = map.get(opt.baseId) || { label: opt.name.split(" · ")[0], quants: [] };
      cur.quants.push({ value: q, label: q, subtitle: opt.subtitle });
      map.set(opt.baseId, cur);
    }
    return map;
  }, [sttOptions]);

  const sttModelChoices: StudioSelectOption[] = Array.from(sttBaseGroups.entries()).map(([id, g]) => ({
    value: id,
    label: g.label,
  }));
  const sttQuantChoices: StudioSelectOption[] = sttBaseGroups.get(selectedSttId)?.quants || [];

  const liveModelChoices: StudioSelectOption[] = liveModels.map((m) => ({
    value: m.id,
    label: m.name,
    subtitle: m.installed ? m.installed_quant || "Ready" : "Not installed",
    statusColor: m.installed ? "emerald" : "muted",
  }));
  const liveQuantChoices = liveQuantOptions(activeLiveEntry, vram, t);

  const llmChoices: StudioSelectOption[] = providerLlmList.map((m) => ({
    value: m.id,
    label: m.name,
    subtitle: m.provider === "ollama" && isOllamaCloudAlias(m.id)
      ? t("live.ollamaCloudOption")
      : [m.provider, m.quant].filter(Boolean).join(" · "),
    statusColor: m.state === "loaded" ? "emerald" : "cyan",
  }));

  if (selectedLlmSource === "ollama" && isOllamaCloudAlias(selectedLlmModel) && !llmChoices.some(option => option.value === selectedLlmModel)) {
    llmChoices.unshift({ value: selectedLlmModel, label: selectedLlmModel, subtitle: t("live.ollamaCloudOption"), statusColor: "muted" });
  }

  const profileChoices: StudioSelectOption[] = [
    { value: "", label: t("live.defaultVoice") },
    ...profiles.map((p) => ({
      value: p.id,
      label: p.name,
      subtitle: p.language,
      statusColor: p.ready ? ("emerald" as const) : ("muted" as const),
    })),
  ];

  const languages = mode === "session" ? schema.find(p => p.key === "language")?.choices : undefined;
  const langChoices: StudioSelectOption[] = (languages?.length ? languages : ["es", "en", "ja", "fr", "de", "pt", "ko", "zh", "ru", "auto"]).map(
    (code) => ({ value: code, label: code.toUpperCase() })
  );

  const initials = (contactName || "H").trim().slice(0, 2).toUpperCase();
  const profileAccent = selectedPresetId ? livePresetColor(selectedPresetId) : draftProfileColor;
  const presetIndex = presets.findIndex(p => p.id === selectedPresetId);
  const [previousPresetIndex, nextPresetIndex] = livePresetNeighbors(presets.length, presetIndex);
  const previousPreset = presets[previousPresetIndex];
  const nextPreset = presets[nextPresetIndex];
  const presetLocked = callActive || presetSaving || presetDeleting;
  const handleDeletePreset = async () => {
    const selected = presets[presetIndex];
    if (!baseUrl || !selected || presetIndex <= 0 || presets.length < 2 || presetLocked || presetDeleteLock.current) return;
    if (!window.confirm(t("live.confirmDeleteProfile").replace("{{name}}", () => selected.name))) return;
    const remaining = presets.filter(preset => preset.id !== selected.id);
    const nearest = remaining[Math.min(presetIndex, remaining.length - 1)];
    presetDeleteLock.current = true;
    setPresetDeleting(true);
    setError(null);
    try {
      await deleteLivePreset(baseUrl, selected.id);
      setPresets(remaining);
      applyPreset(nearest.id);
    } catch (err) {
      setError(t("live.deleteProfileFailed") + (err instanceof Error ? " " + err.message : ""));
    } finally {
      presetDeleteLock.current = false;
      setPresetDeleting(false);
    }
  };
  const activeModelLabel = mode === "session"
    ? activeLiveEntry?.name
    : providerLlmList.find(model => model.id === selectedLlmModel)?.name || selectedLlmModel;
  const activeVoiceLabel = profiles.find(profile => profile.id === profileId)?.name || t("live.defaultVoice");

  const browseToPreset = (preset: LivePresetRecord, direction: "previous" | "next") => {
    carouselDirection.current = direction;
    applyPreset(preset.id);
  };

  const renderPresetNeighbor = (preset: LivePresetRecord | undefined, direction: "previous" | "next") => {
    if (!preset) return <span aria-hidden="true" />;
    const accent = livePresetColor(preset.id);
    return (
      <div className="flex h-[clamp(3.5rem,22cqw,6rem)] min-w-0 items-center justify-center">
        <button type="button" disabled={presetLocked} onClick={() => browseToPreset(preset, direction)}
          aria-label={preset.name} title={preset.name} data-live-profile-slot={direction === "previous" ? "left" : "right"}
          className="flex size-[clamp(1.75rem,9cqw,3rem)] shrink-0 items-center justify-center overflow-hidden rounded-full border text-[10px] font-semibold text-white shadow-sm hover:ring-2 hover:ring-white/30 disabled:opacity-40"
          style={{ backgroundColor: accent, borderColor: accent }}>
          {preset.avatar_ext ? <img alt="" className="h-full w-full object-cover"
            src={getLivePresetAvatarUrl(baseUrl, preset.id, preset.updated_at)} />
            : preset.name.trim().slice(0, 2).toUpperCase()}
        </button>
      </div>
    );
  };

  const renderPresetArrow = (preset: LivePresetRecord | undefined, direction: "previous" | "next") => {
    if (!preset || presets.length < 2) return null;
    const Arrow = direction === "previous" ? ChevronLeft : ChevronRight;
    const label = t(direction === "previous" ? "live.previousProfile" : "live.nextProfile");
    return (
      <div className={clsx("absolute top-0 z-10 flex h-[clamp(3.5rem,22cqw,6rem)] items-center",
        direction === "previous" ? "left-0" : "right-0")}>
        <button type="button" disabled={presetLocked} onClick={() => browseToPreset(preset, direction)}
          aria-label={label + ": " + preset.name}
          className="flex size-9 items-center justify-center rounded-full border border-white/15 bg-white/5 text-[var(--text-secondary)] hover:border-cyan-400/50 hover:text-cyan-300 disabled:opacity-40">
          <Arrow aria-hidden="true" className="h-[18px] w-[18px]" />
        </button>
      </div>
    );
  };

  const activeRingLevel = callStatus === "speaking" ? outLevel : inLevel;
  const inputDb = inLevel > 0 ? Math.max(-60, Math.min(0, 20 * Math.log10(inLevel))) : -60;
  const inputPercent = Math.max(0, Math.min(100, (inputDb + 60) / 60 * 100));
  const ringScale = 1 + Math.min(0.24, activeRingLevel * 0.28 * (mode === "session" ? 3.5 : 1));

  const isLiveQuantInstalled = Boolean(
    activeLiveEntry &&
      (activeLiveEntry.custom
        ? activeLiveEntry.installed
        : activeLiveEntry.installed_quants.includes(selectedLiveQuant) ||
          (activeLiveEntry.installed && !selectedLiveQuant))
  );
  const activeLiveDownload = downloads.find(
    (d) =>
      d.model_id === activeLiveEntry?.id &&
      (d.status === "queued" || d.status === "downloading")
  );
  const speechInstallJob =
    runtimesStatus?.speech_cpp?.install_job &&
    ["queued", "downloading", "verifying", "extracting"].includes(
      runtimesStatus.speech_cpp.install_job.status
    )
      ? runtimesStatus.speech_cpp.install_job
      : null;
  const speechCppReady = Boolean(runtimesStatus?.speech_cpp?.binary_ready);
  const selectedQuant = activeLiveEntry?.quants.find(q => q.id === selectedLiveQuant);
  const modelJob = downloads.filter(d => d.model_id === activeLiveEntry?.id && d.quant === selectedLiveQuant)
    .sort((a, b) => b.started_at - a.started_at)[0];
  const engineJob = runtimesStatus?.installs?.filter(j => j.engine === "speech.cpp")
    .sort((a, b) => b.started_at - a.started_at)[0];
  const canStartSession =
    isLiveQuantInstalled && speechCppReady && !activeLiveDownload && !speechInstallJob;

  const hasSttReady = settings.stt_source === "endpoint" || Boolean(selectedSttId);
  const llamaInstallJob =
    runtimesStatus?.llama_cpp?.install_job &&
    ["queued", "downloading", "verifying", "extracting"].includes(
      runtimesStatus.llama_cpp.install_job.status
    )
      ? runtimesStatus.llama_cpp.install_job
      : null;
  const llamaReady =
    selectedLlmSource !== "local" || Boolean(runtimesStatus?.llama_cpp?.binary_ready);
  const canStartLiveCall =
    hasSttReady && Boolean(selectedLlmModel) && llamaReady && !llamaInstallJob;
  const canStartActiveMode = mode === "session" ? canStartSession : canStartLiveCall;
  const handleQuickDownloadLive = async () => {
    if (!baseUrl || !activeLiveEntry) return;
    setSetupBusy(true);
    setError(null);
    try {
      await startModelDownload(
        baseUrl,
        activeLiveEntry.id,
        selectedLiveQuant || activeLiveEntry.quants[0]?.id || undefined
      );
      await refreshReadiness();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSetupBusy(false);
    }
  };

  const handleQuickInstallRuntime = async (engine: "speech.cpp" | "llama.cpp") => {
    if (!baseUrl) return;
    setSetupBusy(true);
    setError(null);
    try {
      await installManagedRuntime(baseUrl, engine);
      await refreshReadiness();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSetupBusy(false);
    }
  };

  const statusText = reconnecting ? t("live.reconnecting") :
    callStatus === "connecting"
      ? t("live.connecting")
      : callStatus === "thinking"
        ? t("live.thinking")
        : callStatus === "speaking"
          ? t("live.speaking")
          : muted
            ? t("live.muted")
            : t("live.listening");

  // ───────────────────────────────────────────────────────────────────────────
  // ACTIVE CALL STAGE (FaceTime-inspired centered canvas, ZERO tooltips)
  // ───────────────────────────────────────────────────────────────────────────
  const historyLabel = t("liveHistory.title");
  const toggleHistoryRecording = (mixed: boolean) => {
    if (capture.recording) { void capture.stop(); return; }
    const client = mode === "session" ? sessionClientRef.current : callCtrlRef.current;
    if (!client) return;
    const model = mode === "session" ? activeLiveEntry?.id : selectedLlmModel;
    const configured = mode === "session"
      ? {...formValues,language:selectedLanguage,device,speak_first:speakFirst,model,quant:selectedLiveQuant}
      : {temperature:Number(params.temperature ?? 0.7),top_p:Number(params.top_p ?? 0.9),
         max_tokens:Number(params.max_tokens ?? 220),language:selectedLanguage,speak_first:speakFirst,
         vad_threshold:vadSensitivity,stt_model:selectedSttId,model};
    const settingsSnapshot = liveHistoryParameters(configured);
    void capture.start(() => client.startRecording(),{
      title:contactName,mode,model,parameters:settingsSnapshot,
      backchannel:typeof settingsSnapshot.backchannel === "string" ? settingsSnapshot.backchannel : undefined,
      eop:typeof settingsSnapshot.eop_bias === "number" ? settingsSnapshot.eop_bias : undefined,
    }, mixed);
  };
  if (callActive) {
    return (
      <div className="relative flex-1 min-h-0 flex flex-col justify-between gap-3 p-3 sm:p-4 overflow-y-auto">
        <input ref={avatarInputRef} type="file" accept="image/*" className="hidden" onChange={handleAvatarUpload} />

        {/* Ambient radial glow */}
        <div
          className="pointer-events-none absolute inset-0 transition-opacity duration-700"
          style={{
            background:
              callStatus === "speaking"
                ? "radial-gradient(circle at 50% 42%, rgba(168,85,247,0.22), transparent 58%)"
                : callStatus === "thinking"
                  ? "radial-gradient(circle at 50% 42%, rgba(245,158,11,0.16), transparent 58%)"
                  : "radial-gradient(circle at 50% 42%, rgba(6,182,212,0.18), transparent 58%)",
          }}
        />

        {/* Top bar: status + timer left, Settings button right */}
        <div className="relative z-10 flex items-center justify-between gap-2">
          <div
            className="inline-flex items-center gap-2 rounded-full border px-3 py-1.5 backdrop-blur-xl"
            style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-surface)" }}
          >
            <span
              className={clsx(
                "w-2 h-2 rounded-full",
                callStatus === "speaking" && "bg-purple-400 animate-pulse",
                callStatus === "thinking" && "bg-amber-400 animate-pulse",
                callStatus === "listening" && (muted ? "bg-rose-400" : "bg-cyan-400 animate-pulse"),
                callStatus === "connecting" && "bg-white/60 animate-pulse"
              )}
            />
            <span className="text-xs font-medium">{statusText}</span>
            <span className="text-[11px] font-mono opacity-70">{formatTimer(elapsedSec)}</span>
          </div>

          <button
            type="button"
            onClick={() => setSettingsOpen((v) => !v)}
            aria-label={t("live.settingsTitle")}
            aria-expanded={settingsOpen}
            className={clsx(
              "w-10 h-10 rounded-full border backdrop-blur-xl flex items-center justify-center transition-colors",
              settingsOpen ? "border-cyan-400/60 bg-cyan-500/20 text-cyan-200" : "hover:bg-white/10"
            )}
            style={{ borderColor: settingsOpen ? undefined : "var(--border-glass)", backgroundColor: settingsOpen ? undefined : "var(--bg-surface)" }}
          >
            <SlidersHorizontal className="w-4 h-4" />
          </button>
        </div>

        {/* Center hero: Avatar + Reactive halo + Floating reaction bubble + Inline captions */}
        <div className="relative z-10 flex-1 min-h-[260px] flex flex-col items-center justify-center gap-4 py-4">
          <div className="relative flex items-center justify-center">
            <div
              className={clsx(
                "absolute w-[184px] h-[184px] rounded-full border transition-transform duration-100",
                callStatus === "thinking" && "border-amber-400/50 animate-spin",
                callStatus === "speaking" && "border-purple-400/60",
                callStatus === "listening" && "border-cyan-400/45"
              )}
              style={{
                transform: `scale(${ringScale})`,
                boxShadow:
                  callStatus === "speaking"
                    ? "0 0 48px rgba(168,85,247,0.35)"
                    : "0 0 36px rgba(6,182,212,0.22)",
              }}
            />
            <button
              type="button"
              onClick={() => avatarInputRef.current?.click()}
              className="relative w-[148px] h-[148px] rounded-full overflow-hidden border-2 border-white/20 shadow-2xl flex items-center justify-center bg-gradient-to-br from-purple-600/50 to-cyan-600/50"
            >
              {avatarUrl ? (
                <img src={avatarUrl} alt="" className="w-full h-full object-cover" />
              ) : (
                <span className="text-4xl font-semibold tracking-tight text-white/95">
                  {initials}
                </span>
              )}
            </button>

            {/* Ephemeral floating reaction/message bubble */}
            {floatingBubble && (
              <div
                key={floatingBubble.key}
                className="absolute -top-4 -right-6 max-w-[190px] rounded-2xl border border-[var(--border-glass)] bg-[var(--bg-elevated)] backdrop-blur-xl px-3.5 py-2 text-sm text-[var(--text-primary)] shadow-xl animate-bounce"
              >
                <span className="break-words">{floatingBubble.text}</span>
              </div>
            )}
          </div>

          <div className="flex flex-col items-center gap-1 text-center">
            <h2 className="text-xl font-semibold tracking-tight">{contactName || "Haru"}</h2>
            <span className="text-[11px] font-mono" style={{ color: "var(--text-muted)" }}>
              {mode === "session" ? t("live.modeSessionHint") : t("live.modeLiveCallHint")}
            </span>
          </div>

          {mode === "session" && callStatus !== "connecting" && (
            <div className="flex flex-col items-center gap-2 text-xs w-full max-w-[260px]">
              <div className="w-full rounded-xl border border-[var(--border-glass)] bg-[var(--bg-input)] px-3 py-2">
                <div className="flex items-center justify-between gap-3 text-[11px]">
                  <span className="flex items-center gap-1.5 text-[var(--text-secondary)]">
                    {muted ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
                    {t("live.inputLevel")}
                  </span>
                  <span className="font-mono tabular-nums text-[var(--text-secondary)]">
                    {muted ? t("live.muted") : inLevel > 0 ? `${Math.round(inputDb)} dBFS` : "−∞ dBFS"}
                  </span>
                </div>
                <div className="mt-2 h-2 overflow-hidden rounded-full bg-[var(--border-glass)]" role="meter"
                  aria-label={t("live.inputLevel")} aria-valuemin={-60} aria-valuemax={0}
                  aria-valuenow={muted ? -60 : Math.round(inputDb)}
                  aria-valuetext={muted ? t("live.muted") : inLevel > 0 ? `${Math.round(inputDb)} dBFS` : "−∞ dBFS"}>
                  <div className="h-full rounded-full transition-[width] duration-100 ease-out"
                    style={{ width: `${muted ? 0 : inputPercent}%`, background: "linear-gradient(90deg, #22d3ee, #34d399 70%, #fbbf24)" }} />
                </div>
              </div>
              {audioNotice && <span role="status" className="text-amber-300 text-center">{audioNotice}</span>}
            </div>
          )}
          {inlineCaptions && (userCaption || modelCaption) && (
            <div className="max-w-lg w-full text-center flex flex-col gap-1 px-4">
              {userCaption && (
                <p className="text-xs truncate" style={{ color: "var(--text-muted)" }}>
                  {userCaption}
                </p>
              )}
              {modelCaption && (
                mode === "session" ? (
                  <div className="mx-auto flex h-[3.35rem] w-full max-w-md items-center rounded-xl border border-[var(--border-glass)] bg-[var(--bg-surface)] px-3 backdrop-blur-xl">
                    <div className="flex max-h-10 w-full min-w-0 flex-col justify-end overflow-hidden">
                      <p className="shrink-0 whitespace-pre-wrap break-words text-sm font-medium leading-5 text-[var(--text-primary)] [overflow-wrap:anywhere]">{modelCaption.trimEnd()}</p>
                    </div>
                  </div>
                ) : (
                  <p className="text-sm font-medium leading-snug line-clamp-2 text-[var(--text-primary)]">
                    {modelCaption}
                  </p>
                )
              )}
            </div>
          )}

          {error && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs text-rose-300 max-w-md text-center">
              {error}
            </div>
          )}
        </div>

        {/* Floating Reaction / Message Popover + FaceTime 5-button Bottom Dock */}
        <div className="sticky bottom-0 z-20 flex shrink-0 flex-col items-center gap-3 pb-2 pt-3">
          {reactionOpen && canInjectText && (
            <GlassCard className="p-2.5 flex flex-col gap-2 w-full max-w-sm">
              <div className="flex items-center justify-between gap-1">
                {QUICK_EMOJIS.map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    onClick={() => void handleSendReaction(emoji, true)}
                    className="w-9 h-9 rounded-full hover:bg-white/15 flex items-center justify-center text-lg transition-transform active:scale-90"
                  >
                    {emoji}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setShowExtraEmojis((v) => !v)}
                  className={clsx(
                    "w-9 h-9 rounded-full flex items-center justify-center border transition-colors",
                    showExtraEmojis ? "border-cyan-400/50 bg-cyan-500/15" : "border-white/10 hover:bg-white/10"
                  )}
                >
                  <Smile className="w-4 h-4" />
                </button>
              </div>
              {showExtraEmojis && (
                <div className="grid grid-cols-6 gap-1 pt-1 border-t border-white/10">
                  {EXTRA_EMOJIS.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      onClick={() => void handleSendReaction(emoji, true)}
                      className="h-8 rounded-lg hover:bg-white/15 flex items-center justify-center text-base"
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
              )}
              <div className="flex items-center gap-1.5">
                <input
                  value={messageDraft}
                  onChange={(e) => setMessageDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && messageDraft.trim()) {
                      void handleSendReaction(messageDraft, false);
                    } else if (e.key === "Escape") {
                      setReactionOpen(false);
                    }
                  }}
                  placeholder={t("live.messagePlaceholder")}
                  className="flex-1 h-9 rounded-full border px-3 text-xs outline-none"
                  style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-input)" }}
                />
                <button
                  type="button"
                  disabled={!messageDraft.trim()}
                  onClick={() => void handleSendReaction(messageDraft, false)}
                  className="w-9 h-9 rounded-full border border-cyan-400/50 bg-cyan-500/20 flex items-center justify-center text-cyan-200 disabled:opacity-35"
                >
                  <Send className="w-3.5 h-3.5" />
                </button>
              </div>
            </GlassCard>
          )}

          <div className="flex flex-wrap justify-center gap-x-3 text-xs text-[var(--text-secondary)]">
            {continuousActive.current && !memory.name.trim() && <span>{t("live.namePrompt")}</span>}
            {limitedContext && <span role="status">{t("live.limitedContext")}</span>}
            {(continuousActive.current || capture.recording) && <span>{t("live.recordLimit")}</span>}
            {capture.recordingNotice && <span role="status">{capture.recordingNotice}</span>}
          </div>
          <div
            className="flex max-w-full flex-wrap justify-center items-center gap-2 sm:gap-3 rounded-3xl sm:rounded-full border backdrop-blur-2xl px-3 sm:px-4 py-2.5 shadow-2xl"
            style={{
              backgroundColor: "var(--bg-surface-strong)",
              borderColor: "var(--border-glass)",
              boxShadow: "var(--glow-card)",
            }}
          >
            <button
              type="button"
              onClick={toggleMute}
              aria-label={t("live.microphone")}
              aria-pressed={muted}
              className={clsx(
                "w-12 h-12 rounded-full border flex items-center justify-center transition-colors",
                muted
                  ? "bg-white text-slate-900 border-white"
                  : "bg-[var(--bg-input)] border-[var(--border-glass)] hover:bg-[var(--bg-elevated)] text-[var(--text-primary)]"
              )}
            >
              {muted ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
            </button>

            <button
              type="button"
              onClick={toggleSpeaker}
              aria-label={t("live.speaker")}
              aria-pressed={speakerMuted}
              className={clsx(
                "w-12 h-12 rounded-full border flex items-center justify-center transition-colors",
                speakerMuted
                  ? "bg-white text-slate-900 border-white"
                  : "bg-[var(--bg-input)] border-[var(--border-glass)] hover:bg-[var(--bg-elevated)] text-[var(--text-primary)]"
              )}
            >
              {speakerMuted ? <VolumeX className="w-5 h-5" /> : <Volume2 className="w-5 h-5" />}
            </button>

            <button
              type="button"
              onClick={() => setInlineCaptions((v) => !v)}
              aria-label={t("live.inlineCaptions")}
              aria-pressed={inlineCaptions}
              className={clsx(
                "w-12 h-12 rounded-full border flex items-center justify-center transition-colors",
                inlineCaptions
                  ? "bg-cyan-500/25 border-cyan-400/60 text-cyan-200"
                  : "bg-[var(--bg-input)] border-[var(--border-glass)] hover:bg-[var(--bg-elevated)] text-[var(--text-primary)]"
              )}
            >
              <Captions className="w-5 h-5" />
            </button>

            {/* Silently disabled when model lacks live_text_injection — FaceTime style, zero tooltip */}
            <button
              type="button"
              disabled={!canInjectText}
              aria-label={t("live.messagePlaceholder")}
              aria-pressed={reactionOpen}
              onClick={() => canInjectText && setReactionOpen((v) => !v)}
              className={clsx(
                "w-12 h-12 rounded-full border flex items-center justify-center transition-colors",
                !canInjectText && "opacity-30 pointer-events-none border-[var(--border-glass)] bg-[var(--bg-input)]",
                canInjectText &&
                  (reactionOpen
                    ? "bg-purple-500/30 border-purple-400/60 text-purple-100"
                    : "bg-[var(--bg-input)] border-[var(--border-glass)] hover:bg-[var(--bg-elevated)] text-[var(--text-primary)]")
              )}
              style={!canInjectText ? { color: "var(--text-muted)" } : undefined}
            >
              <MessageCircle className="w-5 h-5" />
            </button>

            <button type="button" onClick={() => toggleHistoryRecording(true)}
              disabled={capture.busy || callStatus === "connecting"}
              aria-pressed={capture.recording} className="min-h-10 rounded-full border border-[var(--border-glass)] bg-[var(--bg-input)] text-[var(--text-primary)] px-3 text-xs">
              {capture.recording ? t("liveHistory.stopRecording") : t("liveHistory.record")}
            </button>
            {!capture.recording && <button type="button" onClick={() => toggleHistoryRecording(false)}
              disabled={capture.busy || callStatus === "connecting"} className="w-12 h-12 rounded-full border flex items-center justify-center transition-colors border-[var(--border-glass)] bg-[var(--bg-input)] text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] disabled:opacity-40"
              aria-label={t("live.historyCapture")} title={t("live.historyCapture")}>
              <History className="h-4 w-4" />
            </button>}

            <button
              type="button"
              key="live-hang-up"
              onClick={() => void hangUp()}
              aria-label={t("live.hangUp")}
              className="w-12 h-12 rounded-full border border-rose-400/55 bg-rose-500 hover:bg-rose-600 flex items-center justify-center text-white shadow-lg transition-transform active:scale-95"
            >
              <PhoneOff className="w-5 h-5" />
            </button>
          </div>
        </div>

        <LiveSettingsDrawer
          open={settingsOpen}
          mode={mode}
          schema={schema}
          values={formValues}
          micDeviceId={micDeviceId}
          micOptions={microphoneChoices}
          outputVolume={outputVolume}
          inlineCaptions={inlineCaptions}
          desktopOverlay={desktopOverlay}
          vadSensitivity={vadSensitivity}
          onMicChange={async id => {
            try {
              const client = sessionClientRef.current ?? callCtrlRef.current;
              if (client && await client.switchMicrophone(id)) rememberMicrophone(id);
            } catch (err) {
              setError(err instanceof Error ? err.message : String(err));
            }
          }}
          onOutputVolumeChange={handleVolumeChange}
          onToggleInlineCaptions={() => setInlineCaptions((v) => !v)}
          onToggleDesktopOverlay={() => void handleToggleDesktopOverlay()}
          onVadChange={(v) => {
            setVadSensitivity(v);
            callCtrlRef.current?.updateConfig({ vadThreshold: v });
          }}
          onValuesChange={(next) => {
            updateForm(next);
            callCtrlRef.current?.updateConfig({
              systemPrompt: String(next.system_prompt ?? next.persona ?? ""),
              temperature: Number(next.temperature ?? 0.7),
              topP: Number(next.top_p ?? 0.9),
              maxTokens: Number(next.max_tokens ?? 220),
            });
          }}
          onApplyReconnect={mode === "session" && !continuousActive.current ? () => void handleApplyReconnect() : undefined}
          onClose={() => setSettingsOpen(false)}
        />
      </div>
    );
  }

  // ───────────────────────────────────────────────────────────────────────────
  // PRE-CALL LOBBY (Uncluttered FaceTime contact card)
  // ───────────────────────────────────────────────────────────────────────────
  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-3 sm:p-4">
      <input ref={avatarInputRef} type="file" accept="image/*" className="hidden" onChange={handleAvatarUpload} />

      <div className="min-h-full w-full flex flex-col items-center justify-center gap-3 sm:gap-4">
      {capture.recordingNotice && <span role="status" className="text-xs">{capture.recordingNotice}</span>}
      {/* Contact Card */}
      <GlassCard translucent className="w-full max-w-2xl shrink-0 p-4 sm:p-6 flex flex-col items-center gap-4 sm:gap-5 [&_button:not(:disabled)]:drop-shadow-[0_1px_2px_rgba(0,0,0,0.18)]">
        <div className="@container w-full">
          <div className="grid w-full grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-1">
            <span aria-hidden="true" />
        <div
          className="inline-flex items-center p-0.5 rounded-full border"
          style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-surface)" }}
        >
          <button
            type="button"
            aria-pressed={mode === "live_call"} onClick={() => { setMode("live_call"); setLibrary(null); }}
            className={clsx(
              "inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1.5 sm:px-4 text-xs font-semibold transition-all",
              mode === "live_call"
                ? "bg-gradient-to-r from-purple-500/30 to-cyan-500/25 text-[var(--text-primary)] border border-purple-400/50"
                : "border border-transparent opacity-65 hover:opacity-100"
            )}
          >
            <Phone className="w-3.5 h-3.5" />
            {t("live.modeLiveCall")}
          </button>

          <button
            type="button"
            aria-pressed={mode === "session"} onClick={() => { setMode("session"); setLibrary(null); }}
            className={clsx(
              "inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1.5 sm:px-4 text-xs font-semibold transition-all",
              mode === "session"
                ? "bg-gradient-to-r from-cyan-500/30 to-purple-500/25 text-[var(--text-primary)] border border-cyan-400/50"
                : "border border-transparent opacity-65 hover:opacity-100"
            )}
          >
            <Radio className="w-3.5 h-3.5" />
            {t("live.modeSession")}
          </button>
        </div>
          <button type="button" disabled={presetLocked} onClick={createPresetDraft} aria-label={t("live.createProfile")} title={t("live.createProfile")}
            className="inline-flex min-w-0 shrink-0 items-center gap-1.5 rounded-full border border-[var(--border-glass)] px-2 py-1 @[23rem]:px-2.5 justify-self-end text-xs hover:border-cyan-400/50 disabled:opacity-40">
            <Plus aria-hidden="true" className="h-3.5 w-3.5" />
            <span className="hidden whitespace-nowrap @[23rem]:inline">{t("live.createProfile")}</span>
          </button>
          </div>
        </div>

        <div role="group" aria-label={t("live.callProfiles")} className="relative w-full [container-type:inline-size]">
          {renderPresetArrow(previousPreset, "previous")}
          {renderPresetArrow(nextPreset, "next")}
          <div ref={carouselTrackRef} className="mx-auto grid w-[calc(100%_-_5rem)] max-w-[21rem] grid-cols-[minmax(0,1fr)_minmax(0,2fr)_minmax(0,1fr)] items-start gap-0.5">
          {renderPresetNeighbor(previousPreset, "previous")}
          <div data-live-profile-slot="center" className="flex min-w-0 flex-col items-center gap-2">
          <button
            type="button"
            disabled={presetLocked}
            aria-label={t("live.changeProfilePhoto")}
            onClick={() => avatarInputRef.current?.click()}
            style={{ backgroundColor: profileAccent, borderColor: profileAccent }}
            className="group relative size-[clamp(3.5rem,22cqw,6rem)] rounded-full overflow-hidden border-2 shadow-xl flex items-center justify-center"
          >
            {avatarUrl ? (
              <img src={avatarUrl} alt="" className="w-full h-full object-cover" />
            ) : (
              <span className="text-2xl font-semibold text-white">{initials}</span>
            )}
            <span className="absolute inset-0 bg-black/45 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
              <Camera className="w-5 h-5 text-white" />
            </span>
          </button>

          <input
            ref={contactNameRef}
            disabled={presetLocked}
            aria-label={t("live.profileName")}
            value={contactName}
            onChange={(e) => setContactName(e.target.value)}
            placeholder={t("live.contactNamePlaceholder")}
            className="text-center text-lg font-semibold bg-transparent outline-none border-b border-transparent focus:border-purple-400/50 w-full min-w-0 px-2 py-0.5 [text-shadow:0_1px_2px_rgba(0,0,0,0.18)]"
          />
          <p className="w-full truncate text-center text-xs text-[var(--text-secondary)]" title={[activeModelLabel, activeVoiceLabel].filter(Boolean).join(" · ")}>
            {[activeModelLabel, activeVoiceLabel].filter(Boolean).join(" · ")}
          </p>
          </div>
          {renderPresetNeighbor(nextPreset, "next")}
          </div>
        </div>

        <div className="grid w-full grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-1 sm:gap-2">
        <button type="button" onClick={() => setLibrary(historyOpen ? null : "history")}
          aria-pressed={historyOpen} className={clsx(
            "inline-flex min-w-0 max-w-full items-center gap-1.5 justify-self-start rounded-full border px-2 sm:px-3.5 py-1.5 text-xs font-semibold transition-colors",
            historyOpen ? "border-violet-400/55 bg-violet-500/15 text-[var(--text-primary)]" : "border-[var(--border-glass)] bg-[var(--bg-input)] text-[var(--text-secondary)] hover:border-violet-400/40 hover:bg-violet-500/10"
          )}>
          <History className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="truncate">{historyLabel}</span>
        </button>
          <BorderBeamButton
            variant="emerald"
            onClick={() => void startCall(false)}
            disabled={!canStartActiveMode}
          >
            <Phone className="w-4 h-4" />
            {t("live.startCall")}
          </BorderBeamButton>
        <button type="button" aria-pressed={library === "records"}
          className="min-w-0 max-w-full justify-self-end truncate rounded-full border border-[var(--border-glass)] px-2 sm:px-3.5 py-1.5 text-xs font-semibold aria-pressed:bg-violet-500/20"
          onClick={() => setLibrary(library === "records" ? null : "records")}>
          {t("live.records")}
        </button>
        </div>

      </GlassCard>

      {library && (
        <GlassCard className="w-full max-w-2xl shrink-0 p-3 sm:p-5">
          {historyOpen ? <LocalHistoryPanel baseUrl={baseUrl} /> : <RecordsPanel />}
        </GlassCard>
      )}
      <GlassCard className="w-full max-w-2xl shrink-0 p-4 sm:p-6 flex flex-col items-center gap-4 sm:gap-5">
        <div className="flex w-full flex-wrap items-center gap-2.5">
          <div className="inline-flex shrink-0 items-center gap-2">
            {mode === "session" && activeLiveEntry?.id === "haru-4b" && (
              <button type="button" role="switch" aria-checked={continuous}
                onClick={() => setContinuous(value => !value)}
                className={clsx("inline-flex items-center gap-2 h-8 px-3 rounded-full border text-xs font-medium",
                  continuous ? "border-cyan-400/50 bg-cyan-500/15" : "border-white/15 bg-white/5")}>
                <span aria-hidden="true" className={clsx("rounded-full w-7 p-0.5", continuous ? "bg-cyan-500" : "bg-slate-500")}>
                  <span className={clsx("block rounded-full bg-white w-3 h-3 transition-transform", continuous && "translate-x-3")} />
                </span>
                {t("live.continuous")}
              </button>
            )}
            <button
              type="button"
              aria-pressed={speakFirst}
              onClick={() => setSpeakFirst((v) => !v)}
              className={clsx(
                "inline-flex items-center gap-2 h-8 px-3 rounded-full border text-xs font-medium transition-colors",
                speakFirst
                  ? "border-emerald-400/50 bg-emerald-500/15 text-emerald-200"
                  : "border-white/15 bg-white/5 opacity-75 hover:opacity-100"
              )}
            >
              <span
                className={clsx(
                  "w-2 h-2 rounded-full",
                  speakFirst ? "bg-emerald-400" : "bg-white/30"
                )}
              />
              {t("live.speakFirst")}
            </button>
          </div>
          <div className="flex min-w-fit flex-1 justify-center">
            <button
              type="button"
              onClick={() => setCustomOpen(true)}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-full border text-xs font-medium hover:border-cyan-400/50 transition-colors"
              style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-input)" }}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              {t("live.custom")}
            </button>
          </div>
          <div className="inline-flex shrink-0 items-center gap-2">
          <button type="button" disabled={presetLocked || !baseUrl || !contactName.trim()}
            onClick={() => void handleSavePreset()}
            aria-busy={presetSaving}
            aria-label={profileDirty ? t("live.saveProfile") + " · " + t("live.profileUnsaved") : t("live.saveProfile")}
            title={profileDirty ? t("live.profileUnsaved") : undefined}
            className={clsx("inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-xs font-medium transition-colors disabled:opacity-40",
              profileDirty && !presetLocked
                ? "border-cyan-300/65 bg-cyan-400/15 text-cyan-100 shadow-[0_0_12px_rgba(34,211,238,0.22)]"
                : "border-[var(--border-glass)] hover:border-cyan-400/50")}>
            <Save aria-hidden="true" className="h-3.5 w-3.5" />
            {t("live.saveProfile")}
            {profileDirty && !presetLocked && <span className="size-1.5 rounded-full bg-cyan-300" aria-hidden="true" />}
          </button>
          <span className="inline-flex shrink-0" title={presetIndex < 0 ? t("live.deleteProfileDraft") : presetIndex === 0 ? t("live.deleteProfileProtected") : undefined}>
            <button type="button" disabled={presetLocked || !baseUrl || presetIndex <= 0 || presets.length < 2} aria-busy={presetDeleting}
              aria-label={presetIndex < 0 ? t("live.deleteProfileDraft") : presetIndex === 0 ? t("live.deleteProfileProtected") : t("live.deleteProfile")}
              onClick={() => void handleDeletePreset()}
              className="inline-flex h-8 shrink-0 items-center rounded-full border border-rose-500/35 px-3 text-xs hover:border-rose-400/70 disabled:opacity-35">
              {t("live.deleteProfile")}
            </button>
          </span>
          </div>
        </div>
        {/* Model and language options */}
        <details open={modelOpen} onToggle={event => setModelOpen(event.currentTarget.open)} className="w-full rounded-2xl border border-white/10 bg-white/[0.025] text-xs">
          <summary aria-expanded={modelOpen} className="cursor-pointer list-none flex items-center justify-between gap-3 px-4 py-3 text-[var(--text-primary)] font-medium">
            <span className="inline-flex items-center gap-2"><Radio className="w-4 h-4 text-cyan-300" />{t("live.modelOptions")}</span>
            <ChevronDown aria-hidden="true" className={clsx("w-5 h-5 transition-transform", !modelOpen && "-rotate-90")} />
          </summary>
          <div className="border-t border-white/10 p-3 sm:p-4">
        {mode === "session" ? (
          <div className="w-full grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 240px), 1fr))" }}>
            <div className="flex flex-col gap-1">
              <span className="text-[11px] font-medium px-1" style={{ color: "var(--text-secondary)" }}>
                {t("live.s2sSlot")}
              </span>
              <ModelQuantSplitPill
                modelValue={selectedLiveModelId}
                modelOptions={liveModelChoices}
                onModelChange={(id) => {
                  setSelectedLiveModelId(id);
                  const m = liveModels.find((x) => x.id === id);
                  if (m) {
                    setSelectedLiveQuant(
                      readLocalQuant(selectedPresetId, "live", m.id) || m.installed_quant || m.quants.find((q) => q.recommended)?.id || m.quants[0]?.id || ""
                    );
                  }
                }}
                quantValue={selectedLiveQuant}
                quantMenuWidth={310}
                quantOptions={liveQuantChoices}
                onQuantChange={(quant) => {
                  setSelectedLiveQuant(quant);
                  rememberLocalQuant(selectedPresetId, "live", selectedLiveModelId, quant);
                }}
                leadingIcon={<Radio className="w-3.5 h-3.5 text-cyan-400" />}
                modelPlaceholder={t("live.noLiveModel")}
              />
            </div>

            <div className="flex flex-col gap-1">
              <span className="text-[11px] font-medium px-1" style={{ color: "var(--text-secondary)" }}>
                {t("live.voiceRefSlot")}
              </span>
              <StudioSelect
                value={profileId}
                options={profileChoices}
                onChange={setSelectedProfileId}
              />
            </div>

            <div className="flex flex-col gap-1">
              <span className="text-[11px] font-medium px-1" style={{ color: "var(--text-secondary)" }}>
                {t("live.languageSlot")}
              </span>
              <StudioSelect
                value={selectedLanguage}
                options={langChoices}
                onChange={setSelectedLanguage}
              />
            </div>

            <div className="flex flex-col gap-1">
              <span className="text-[11px] font-medium px-1" style={{ color: "var(--text-secondary)" }}>
                Device
              </span>
              <div
                className="flex items-center h-9 p-0.5 rounded-full border"
                style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-input)" }}
              >
                {(["gpu", "cpu"] as const).map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setDevice(d)}
                    className={clsx(
                      "flex-1 h-full rounded-full text-xs font-mono font-semibold uppercase transition-colors",
                      device === d
                        ? "bg-cyan-500/25 text-cyan-200 border border-cyan-400/50"
                        : "border border-transparent opacity-60 hover:opacity-100"
                    )}
                  >
                    {d}
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div className="w-full grid grid-cols-1 gap-3">
            <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 240px), 1fr))" }}>
              <div className="flex flex-col gap-1">
                <span className="text-[11px] font-medium px-1" style={{ color: "var(--text-secondary)" }}>
                  {t("live.sttSlot")}
                </span>
                <ModelQuantSplitPill
                  modelValue={selectedSttId}
                  modelOptions={sttModelChoices}
                  onModelChange={(id) => {
                    setSelectedSttId(id);
                    const firstQ = sttBaseGroups.get(id)?.quants[0]?.value || "";
                    setSelectedSttQuant(readLocalQuant(selectedPresetId, "stt", id) || firstQ);
                  }}
                  quantValue={selectedSttQuant}
                  quantOptions={sttQuantChoices}
                  onQuantChange={(quant) => {
                    setSelectedSttQuant(quant);
                    rememberLocalQuant(selectedPresetId, "stt", selectedSttId, quant);
                  }}
                  leadingIcon={<Mic className="w-3.5 h-3.5 text-cyan-400" />}
                />
              </div>

              <div className="flex flex-col gap-1">
                <span className="text-[11px] font-medium px-1" style={{ color: "var(--text-secondary)" }}>
                  {t("live.ttsSlot")}
                </span>
                <StudioSelect
                  value={profileId}
                  options={profileChoices}
                  onChange={setSelectedProfileId}
                  leadingIcon={<Volume2 className="w-3.5 h-3.5 text-purple-400" />}
                />
              </div>
            </div>

            <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 240px), 1fr))" }}>
              <div className="flex flex-col gap-1">
                <span className="text-[11px] font-medium px-1" style={{ color: "var(--text-secondary)" }}>
                  {t("live.llmSlot")}
                </span>
                <ModelQuantSplitPill
                  modelValue={selectedLlmSource}
                  modelOptions={[
                    { value: "local", label: t("models.sourceBuiltin") },
                    { value: "ollama", label: t("models.sourceOllama") },
                    { value: "lmstudio", label: t("models.sourceLmStudio") },
                    { value: "endpoint", label: t("models.sourceExternal") },
                  ]}
                  onModelChange={(src) => {
                    setSelectedLlmSource(src as LlmSourceMode);
                    setSelectedLlmModel("");
                    const leavingCloud = src !== "ollama" && isOllamaCloudAlias(settings.active_llm_model || "");
                    void onSaveSettings({ ...settings, llm_source: src as LlmSourceMode, ...(leavingCloud ? { active_llm_model: "" } : {}) });
                  }}
                  quantValue={selectedLlmModel}
                  quantOptions={llmChoices}
                  onQuantChange={(m) => {
                    setSelectedLlmModel(m);
                    void onSaveSettings({ ...settings, active_llm_model: m });
                  }}
                  leadingIcon={<Cpu className="w-3.5 h-3.5 text-purple-400" />}
                  quantPlaceholder={t("live.noLlmModel")}
                />
              </div>

              <div className="flex flex-col gap-1">
                <span className="text-[11px] font-medium px-1" style={{ color: "var(--text-secondary)" }}>
                  {t("live.languageSlot")}
                </span>
                <StudioSelect
                  value={selectedLanguage}
                  options={langChoices}
                  onChange={setSelectedLanguage}
                />
              </div>
            </div>
          </div>
        )}

          </div>
        </details>
        {isHaru && (
          <details open={memoryOpen} onToggle={event => setMemoryOpen(event.currentTarget.open)} className="w-full rounded-2xl border border-white/10 bg-white/[0.025] text-xs">
            <summary aria-expanded={memoryOpen} className="cursor-pointer list-none flex items-center justify-between gap-3 px-4 py-3 text-[var(--text-primary)] font-medium">
              <span className="inline-flex items-center gap-2"><Brain aria-hidden="true" className="w-4 h-4 text-cyan-300" />{t("live.memoryTitle")}</span>
              <ChevronDown aria-hidden="true" className={clsx("w-5 h-5 transition-transform", !memoryOpen && "-rotate-90")} />
            </summary>
            <div className="space-y-3 border-t border-white/10 p-3 sm:p-4">
            <label className="block space-y-1.5 text-[var(--text-primary)]">
              <span className="block font-medium">{t("live.callerName")}</span>
              <input className="w-full min-w-0 rounded-lg border border-white/15 bg-transparent px-3 py-2 text-[var(--text-primary)] outline-none focus-visible:ring-2 focus-visible:ring-cyan-500/60"
                value={memory.name} maxLength={48} placeholder={t("live.askName")}
                onChange={e => saveMemory({ ...memory, name: e.target.value })} />
            </label>
            <p className="text-xs leading-relaxed text-[var(--text-secondary)]">{t("live.memoryHint")}</p>
            <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-white/10 px-3 py-2 text-[var(--text-primary)]">
              <span>{t("live.learnFacts")}</span>
              <span className="relative inline-flex shrink-0 items-center">
                <input type="checkbox" role="switch" checked={memory.learn} className="peer sr-only"
                  onChange={e => saveMemory({ ...memory, learn: e.target.checked })} />
                <span aria-hidden="true" className="h-5 w-9 rounded-full border border-slate-500 bg-slate-700 transition-colors peer-checked:border-cyan-500 peer-checked:bg-cyan-600 peer-focus-visible:ring-2 peer-focus-visible:ring-cyan-500 peer-focus-visible:ring-offset-2 motion-reduce:transition-none" />
                <span aria-hidden="true" className="pointer-events-none absolute left-[3px] h-3.5 w-3.5 rounded-full bg-white transition-transform peer-checked:translate-x-4 motion-reduce:transition-none" />
              </span>
            </label>
            <label className="block space-y-1.5 text-[var(--text-primary)]">
              <span className="block font-medium">{t("live.memoryNotes")}</span>
              <textarea rows={3} maxLength={320}
                className="w-full resize-y rounded-lg border border-white/15 bg-transparent px-3 py-2 text-[var(--text-primary)] outline-none focus-visible:ring-2 focus-visible:ring-cyan-500/60"
                value={memory.notes} onChange={e => saveMemory({ ...memory, notes: e.target.value })} />
            </label>
            <div className="flex justify-end border-t border-white/10 pt-2">
              <button type="button" className="rounded-md px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-rose-500/10 hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-rose-500"
                onClick={() => saveMemory({ ...blankMemory })}>{t("live.forget")}</button>
            </div>
            </div>
          </details>
        )}
        <details open={micPanelOpen} onToggle={event => setMicPanelOpen(event.currentTarget.open)} className="w-full rounded-2xl border border-white/10 bg-white/[0.025] text-xs">
          <summary aria-expanded={micPanelOpen} className="cursor-pointer list-none flex items-center justify-between gap-3 px-4 py-3 text-[var(--text-primary)] font-medium">
            <span className="inline-flex items-center gap-2"><Mic className="w-4 h-4 text-cyan-300" />{t("live.microphone")}</span>
            <ChevronDown aria-hidden="true" className={clsx("w-5 h-5 transition-transform", !micPanelOpen && "-rotate-90")} />
          </summary>
          <div className="flex flex-col gap-2 border-t border-white/10 px-3 sm:px-4 py-3">
          <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3">
            <span className="inline-flex shrink-0 items-center gap-1.5 text-[var(--text-secondary)]">
              <Mic className="w-4 h-4" /> {t("live.microphone")}
            </span>
            <StudioSelect className="w-full min-w-0 sm:flex-1" value={micDeviceId}
              options={microphoneChoices}
              onChange={rememberMicrophone} />
          </div>
          {micUnavailable && <span className="text-amber-300">{t("live.micUnavailable")}</span>}
          {micPanelOpen && <MicrophoneMonitor deviceId={micDeviceId} />}
          </div>
        </details>
        {mode === "session" && activeLiveEntry?.id === "haru-4b" && Number(params.eop_bias) < 0 && (
          <div className="text-xs text-amber-300 flex flex-wrap gap-2">
            {t("live.negativeEop")}
            <button type="button" className="underline" onClick={() => setParams(prev => ({ ...prev, eop_bias: 0 }))}>
              {t("live.resetEop")}
            </button>
          </div>
        )}

        {mode === "session" && selectedQuant?.speech_quality_warning && (
          <p role="status" className="text-xs text-center text-amber-400">
            {t("live.quality." + selectedQuant.speech_quality_warning)}
          </p>
        )}
        {notice && (
          <div className="text-xs text-emerald-300 font-medium">{notice}</div>
        )}
        {error && (
          <div className="w-full rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300 text-center">
            {error}
          </div>
        )}

        {!canStartActiveMode && (
          <div
            className="w-full rounded-2xl border px-3.5 py-2.5 flex flex-col gap-2"
            style={{
              borderColor: "var(--border-glass)",
              backgroundColor: "var(--bg-input)",
            }}
          >
            {mode === "session" && (
              <div className="text-xs break-words" role="status">
                {!isLiveQuantInstalled && activeLiveEntry && !activeLiveEntry.custom && selectedQuant && (
                  <div>{t("live.downloadDetails").replace("{{repo}}", activeLiveEntry.repo_id)
                    .replace("{{size}}", (selectedQuant.disk_mb / 1024).toFixed(1))}</div>
                )}
                {!isLiveQuantInstalled && modelJob?.status === "failed" && <div className="text-rose-300">{modelJob.error}</div>}
                {!speechCppReady && engineJob?.status === "failed" && <div className="text-rose-300">speech.cpp · {engineJob.error}</div>}
                {activeLiveDownload && speechInstallJob && <div>speech.cpp · {speechInstallJob.progress}%</div>}
              </div>
            )}
            {mode === "session" ? (
              activeLiveDownload ? (
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="inline-flex items-center gap-1.5 text-cyan-200 font-medium">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      {t("live.downloadingModelProgress").replace("{{model}}", activeLiveEntry?.name || activeLiveDownload.name).replace("{{pct}}", String(activeLiveDownload.progress))}
                    </span>
                    <span className="font-mono text-[11px] opacity-70">
                      {activeLiveDownload.progress}%
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-purple-500 to-cyan-400 transition-all duration-200"
                      style={{ width: `${activeLiveDownload.progress}%` }}
                    />
                  </div>
                </div>
              ) : speechInstallJob ? (
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="inline-flex items-center gap-1.5 text-cyan-200 font-medium">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      {t("live.installingRuntimeProgress").replace("{{engine}}", "speech.cpp").replace("{{pct}}", String(speechInstallJob.progress))}
                    </span>
                    <span className="font-mono text-[11px] opacity-70">
                      {speechInstallJob.progress}%
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-purple-500 to-cyan-400 transition-all duration-200"
                      style={{ width: `${speechInstallJob.progress}%` }}
                    />
                  </div>
                </div>
              ) : !isLiveQuantInstalled ? (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs" style={{ color: "var(--text-secondary)" }}>
                    {activeLiveEntry
                      ? t("live.needModelInstall").replace("{{model}}", activeLiveEntry.name).replace("{{quant}}", selectedLiveQuant || activeLiveEntry.quants[0]?.id || "GGUF")
                      : t("live.noLiveModel")}
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    {activeLiveEntry && !activeLiveEntry.custom && (
                      <button
                        type="button"
                        disabled={setupBusy}
                        onClick={() => void handleQuickDownloadLive()}
                        className="inline-flex items-center gap-1.5 h-7 px-3 rounded-full border border-cyan-400/55 bg-cyan-500/15 text-[11px] font-semibold text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-45"
                      >
                        {setupBusy ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Download className="w-3 h-3" />
                        )}
                        {t("live.installModelNow").replace("{{quant}}", selectedLiveQuant || activeLiveEntry.quants[0]?.id || "GGUF")}
                      </button>
                    )}
                    {onOpenModels && (
                      <button
                        type="button"
                        onClick={() => onOpenModels("live")}
                        className="inline-flex items-center gap-1.5 h-7 px-3 rounded-full border border-white/15 bg-white/5 text-[11px] font-medium hover:border-purple-400/50 transition-colors"
                      >
                        {t("live.openLiveModels")}
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs" style={{ color: "var(--text-secondary)" }}>
                    {t("live.needSpeechRuntime")}
                  </span>
                  <button
                    type="button"
                    disabled={setupBusy}
                    onClick={() => void handleQuickInstallRuntime("speech.cpp")}
                    className="inline-flex items-center gap-1.5 h-7 px-3 rounded-full border border-cyan-400/55 bg-cyan-500/15 text-[11px] font-semibold text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-45"
                  >
                    {setupBusy ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Download className="w-3 h-3" />
                    )}
                    {t("live.installSpeechRuntime")}
                  </button>
                </div>
              )
            ) : llamaInstallJob ? (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="inline-flex items-center gap-1.5 text-cyan-200 font-medium">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    {t("live.installingRuntimeProgress").replace("{{engine}}", "llama.cpp").replace("{{pct}}", String(llamaInstallJob.progress))}
                  </span>
                  <span className="font-mono text-[11px] opacity-70">
                    {llamaInstallJob.progress}%
                  </span>
                </div>
                <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
                  <div
                    className="h-full bg-gradient-to-r from-purple-500 to-cyan-400 transition-all duration-200"
                    style={{ width: `${llamaInstallJob.progress}%` }}
                  />
                </div>
              </div>
            ) : !hasSttReady ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs" style={{ color: "var(--text-secondary)" }}>
                  {t("live.needSttModel")}
                </span>
                {onOpenModels && (
                  <button
                    type="button"
                    onClick={() => onOpenModels("stt")}
                    className="inline-flex items-center gap-1.5 h-7 px-3 rounded-full border border-white/15 bg-white/5 text-[11px] font-medium hover:border-cyan-400/50 transition-colors"
                  >
                    {t("live.openSttModels")}
                  </button>
                )}
              </div>
            ) : !selectedLlmModel ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs" style={{ color: "var(--text-secondary)" }}>
                  {t("live.noLlmModel")}
                </span>
                {onOpenModels && (
                  <button
                    type="button"
                    onClick={() => onOpenModels("llm")}
                    className="inline-flex items-center gap-1.5 h-7 px-3 rounded-full border border-white/15 bg-white/5 text-[11px] font-medium hover:border-purple-400/50 transition-colors"
                  >
                    {t("live.openLlmModels")}
                  </button>
                )}
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs" style={{ color: "var(--text-secondary)" }}>
                  {t("live.needLlamaRuntime")}
                </span>
                <button
                  type="button"
                  disabled={setupBusy}
                  onClick={() => void handleQuickInstallRuntime("llama.cpp")}
                  className="inline-flex items-center gap-1.5 h-7 px-3 rounded-full border border-cyan-400/55 bg-cyan-500/15 text-[11px] font-semibold text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-45"
                >
                  {setupBusy ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <Download className="w-3 h-3" />
                  )}
                  {t("live.installLlamaRuntime")}
                </button>
              </div>
            )}
          </div>
        )}

      </GlassCard>

      </div>

      <SchemaConfigModal
        open={customOpen}
        schema={schema}
        values={formValues}
        profiles={profiles}
        onChange={updateForm}
        onClose={() => setCustomOpen(false)}
      />

      {confirmCaptions && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
          role="dialog"
          aria-modal="true"
        >
          <GlassCard className="w-full max-w-sm p-4 flex flex-col gap-3">
            <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
              {t("live.confirmCaptions")}
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmCaptions(false)}
                className="h-8 px-3 rounded-full border text-xs"
                style={{ borderColor: "var(--border-glass)" }}
              >
                {t("live.cancel")}
              </button>
              <button
                type="button"
                onClick={() => void startCall(true)}
                className="h-8 px-3.5 rounded-full border border-emerald-400/60 bg-emerald-500/20 text-xs font-semibold text-emerald-200"
              >
                {t("live.stopCaptionsAndStart")}
              </button>
            </div>
          </GlassCard>
        </div>
      )}
    </div>
  );
};
