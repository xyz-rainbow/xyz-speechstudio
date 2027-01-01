import React, { useEffect, useRef, useState } from "react";
import {
  Edit3,
  FileAudio,
  Loader2,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Users,
  Share2,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { clsx } from "clsx";
import { useI18n } from "../i18n";
import {
  applyProfileFragment,
  buildProfileVoice,
  createProfile,
  deleteProfile,
  getPreviewAudioUrl,
  getProfileAudioUrl,
  notify,
  sliceAudio,
  transcribeAudioFile,
  updateProfile,
} from "../services/api";
import { pickFile } from "../services/fileDialog";
import { restoreProfileOriginalAudio } from "../services/personaClient";
import type { AppSettings, CatalogModelEntry, EngineKind, VoiceProfile } from "../types";
import {
  formatEngineRefHint,
  getEngineAudioRequirement,
} from "../utils/personaCompatibility";
import { buildLocalSttOptions } from "../utils/sttOptions";
import { DEFAULT_PERSONA_FILTERS, activePersonaFilterCount, type PersonaFilters } from "../utils/personaFilters";
import {
  filterVoiceProfiles,
  profileToFilterRecord,
  profileSource,
  profileReferenceIndicator,
  type ProfileSource,
} from "../utils/profileFilters";
import { PersonaFilterPanel } from "./PersonaFilterPanel";
import { AudioFragmentWaveform } from "./AudioFragmentWaveform";
import { BorderBeamButton } from "./BorderBeamButton";
import { GlassCard } from "./GlassCard";
import { SttModelSelector } from "./SttModelSelector";
import { VoiceDesignModal } from "./VoiceDesignModal";
import "./profilesStudio.css";

const PROFILE_LANGUAGES = [
  "Auto",
  "Spanish",
  "English",
  "French",
  "German",
  "Italian",
  "Portuguese",
  "Japanese",
  "Korean",
  "Chinese",
  "Russian",
];

const STT_CODE_TO_LABEL: Record<string, string> = {
  es: "Spanish",
  en: "English",
  fr: "French",
  de: "German",
  it: "Italian",
  pt: "Portuguese",
  ja: "Japanese",
  ko: "Korean",
  zh: "Chinese",
  ru: "Russian",
};

const STT_LABEL_TO_CODE: Record<string, string> = Object.fromEntries(
  Object.entries(STT_CODE_TO_LABEL).map(([code, label]) => [label.toLowerCase(), code])
);

/** Map profile UI language labels (Spanish) to Faster-Whisper ISO codes (es). */
function profileLanguageToSttCode(lang: string): string | undefined {
  const raw = lang.trim();
  if (!raw || raw.toLowerCase() === "auto") return undefined;
  if (/^[a-z]{2,3}$/i.test(raw)) return raw.toLowerCase();
  return STT_LABEL_TO_CODE[raw.toLowerCase()];
}

const CLONE_ENGINE_KINDS: EngineKind[] = [
  "qwen",
  "xtts",
  "f5",
  "fish",
  "chatterbox",
  "chatterbox-turbo",
  "cosyvoice3-tts",
  "orpheus",
  "indextts",
];

function normalizeEngineKind(raw: string | undefined | null): EngineKind | "" {
  const key = (raw || "").trim().toLowerCase();
  if (!key) return "";
  if (key === "f5-tts" || key === "f5") return "f5";
  if (key === "fish-audio" || key === "fish") return "fish";
  if (key === "chatterbox-turbo") return "chatterbox-turbo";
  if ((CLONE_ENGINE_KINDS as string[]).includes(key)) return key as EngineKind;
  return "";
}

function formatProfileActionError(err: unknown, outdatedMsg: string): string {
  const raw = err instanceof Error ? err.message : String(err);
  const normalized = raw.trim().toLowerCase();
  if (
    normalized === "not found" ||
    normalized === "http 404" ||
    normalized.includes("404")
  ) {
    return outdatedMsg;
  }
  return raw;
}

interface ProfilesViewProps {
  baseUrl: string;
  catalog: CatalogModelEntry[];
  settings: AppSettings;
  profiles: VoiceProfile[];
  selectedProfileId: string;
  onProfilesChange: (next: VoiceProfile[]) => void;
  onSaveSettings: (next: AppSettings) => Promise<void>;
  onUseProfile: (id: string) => void;
  onShareToPersona?: (profile: VoiceProfile) => void;
  onOpenModels?: () => void;
  onAfterGpuAction: () => void;
  notificationsEnabled: boolean;
}

export const ProfilesView: React.FC<ProfilesViewProps> = ({
  baseUrl,
  catalog,
  settings,
  profiles,
  selectedProfileId,
  onProfilesChange,
  onSaveSettings,
  onUseProfile,
  onShareToPersona,
  onOpenModels,
  onAfterGpuAction,
  notificationsEnabled,
}) => {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [sources, setSources] = useState<ProfileSource[]>(["local", "downloaded"]);
  const [filters, setFilters] = useState<PersonaFilters>(DEFAULT_PERSONA_FILTERS);
  const [draftFilters, setDraftFilters] = useState<PersonaFilters>(DEFAULT_PERSONA_FILTERS);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const activeFilters = activePersonaFilterCount(filters);
  const filterItems = React.useMemo(
    () => profiles.filter(p => sources.includes(profileSource(p))).map(profileToFilterRecord),
    [profiles, sources]
  );
  const matching = React.useMemo(
    () => filterVoiceProfiles(profiles, sources, query, filters),
    [profiles, sources, query, filters]
  );
  const [editingId, setEditingId] = useState<string | "new" | null>(null);
  const [voiceDesignOpen, setVoiceDesignOpen] = useState(false);
  const [name, setName] = useState("");
  const [language, setLanguage] = useState("Spanish");
  const [engine, setEngine] = useState<EngineKind | "">("");
  const [refAudioPath, setRefAudioPath] = useState("");
  const [editingOriginalPath, setEditingOriginalPath] = useState("");
  const [refText, setRefText] = useState("");
  const [busy, setBusy] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [transcribing, setTranscribing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewKey, setPreviewKey] = useState<string | null>(null);
  const [playheadS, setPlayheadS] = useState<number | null>(null);
  const [sourceDurationS, setSourceDurationS] = useState(0);
  const [fragStartS, setFragStartS] = useState(0);
  const [fragEndS, setFragEndS] = useState(12);
  const [lastAppliedRangeKey, setLastAppliedRangeKey] = useState<string | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const editorRef = useRef<HTMLDivElement | null>(null);
  const fragStopTimerRef = useRef<number | null>(null);
  const playheadRafRef = useRef<number | null>(null);
  const fragTouchedRef = useRef(false);
  const previewRangeRef = useRef<{ start: number; end: number } | null>(null);
  const previewUrlRef = useRef<string | null>(null);
  const editorBaselineRef = useRef<{
    name: string;
    language: string;
    refText: string;
    refAudioPath: string;
  } | null>(null);
  const toggleSelectionPlaybackRef = useRef<() => void>(() => undefined);
  const handleCloseEditorRef = useRef<() => void>(() => undefined);

  const fragmentRangeKey = (start: number, end: number) =>
    `${start.toFixed(2)}:${end.toFixed(2)}`;

  const stopPreview = () => {
    if (fragStopTimerRef.current != null) {
      window.clearInterval(fragStopTimerRef.current);
      fragStopTimerRef.current = null;
    }
    if (playheadRafRef.current != null) {
      window.cancelAnimationFrame(playheadRafRef.current);
      playheadRafRef.current = null;
    }
    previewAudioRef.current?.pause();
    previewAudioRef.current = null;
    previewRangeRef.current = null;
    previewUrlRef.current = null;
    setPreviewKey(null);
    setPlayheadS(null);
  };

  const seekPreviewToRange = (start: number, end: number) => {
    const audio = previewAudioRef.current;
    if (!audio) return;
    const s = Math.max(0, start);
    const e = Math.max(s + 0.2, end);
    previewRangeRef.current = { start: s, end: e };
    try {
      const max =
        Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : e;
      audio.currentTime = Math.min(s, Math.max(0, max - 0.01));
    } catch {
      /* ignore seek race */
    }
    setPlayheadS(s);
    if (audio.paused) {
      void audio.play().catch(() => stopPreview());
    }
  };

  const seekPreviewToTime = (timeS: number) => {
    const s = fragStartS;
    const e = fragEndS;
    const t = Math.max(s, Math.min(e, timeS));
    setPlayheadS(t);
    const url = fragmentSourcePath && baseUrl ? getPreviewAudioUrl(baseUrl, fragmentSourcePath) : null;
    const audio = previewAudioRef.current;
    if (audio && (previewKey === "editor" || previewKey === "selection")) {
      previewRangeRef.current = { start: s, end: e };
      try {
        audio.currentTime = t;
      } catch {
        /* ignore */
      }
      if (audio.paused) void audio.play().catch(() => stopPreview());
      return;
    }
    if (url) {
      togglePreview("selection", url, { start: t, end: e });
    }
  };

  const togglePreview = (key: string, url: string, range?: { start: number; end: number }) => {
    if (previewKey === key && previewAudioRef.current) {
      stopPreview();
      return;
    }
    stopPreview();
    const audio = new Audio(url);
    previewAudioRef.current = audio;
    previewUrlRef.current = url;
    setPreviewKey(key);
    const clearOnEnd = () => {
      if (previewAudioRef.current === audio) stopPreview();
    };
    audio.onended = clearOnEnd;
    audio.onerror = clearOnEnd;
    const start = Math.max(0, range?.start ?? 0);
    const end = range?.end != null && range.end > start ? range.end : start + 12;
    previewRangeRef.current = range ? { start, end } : null;
    const playFrom = () => {
      try {
        if (range) {
          const max =
            Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : end;
          audio.currentTime = Math.min(start, Math.max(0, max - 0.01));
        }
      } catch {
        /* ignore seek race */
      }
      setPlayheadS(start);
      let started = false;
      audio.onplaying = () => {
        started = true;
      };
      const tickPlayhead = () => {
        if (previewAudioRef.current !== audio) return;
        setPlayheadS(audio.currentTime);
        playheadRafRef.current = window.requestAnimationFrame(tickPlayhead);
      };
      playheadRafRef.current = window.requestAnimationFrame(tickPlayhead);
      if (range) {
        fragStopTimerRef.current = window.setInterval(() => {
          if (!started) return;
          const stopAt = previewRangeRef.current?.end;
          if (stopAt == null) return;
          if (audio.ended || audio.currentTime >= stopAt - 0.02) stopPreview();
        }, 40);
      }
      void audio.play().catch(() => stopPreview());
    };
    if (audio.readyState >= 1) playFrom();
    else audio.onloadedmetadata = playFrom;
  };

  /** Space with editor open: play / stop the current fragment selection. */
  const toggleSelectionPlayback = () => {
    const path = (editingOriginalPath || refAudioPath || "").trim();
    if (!baseUrl || !path) return;
    const audio = previewAudioRef.current;
    if (audio && (previewKey === "selection" || previewKey === "editor") && !audio.paused) {
      stopPreview();
      return;
    }
    if (audio && (previewKey === "selection" || previewKey === "editor")) {
      stopPreview();
    }
    const url = getPreviewAudioUrl(baseUrl, path);
    togglePreview("selection", url, { start: fragStartS, end: fragEndS });
  };

  const resetFragmentRange = (duration: number) => {
    const dur = Math.max(0, duration || 0);
    setFragStartS(0);
    setFragEndS(dur > 0 ? Math.min(dur, 12) : 12);
  };

  useEffect(() => {
    return () => {
      stopPreview();
    };
  }, []);

  useEffect(() => {
    if (!editingId) return;
    const scroll = window.setTimeout(() => {
      const node = editorRef.current;
      if (!node) return;
      node.scrollIntoView({ behavior: "smooth", block: "start" });
      const scroller =
        node.closest<HTMLElement>("main") ||
        node.closest<HTMLElement>("[class*='overflow-y-auto']");
      scroller?.scrollTo({ top: 0, behavior: "smooth" });
    }, 30);
    return () => window.clearTimeout(scroll);
  }, [editingId]);

  const closeEditor = () => {
    stopPreview();
    setEditingId(null);
    setError(null);
    setLastAppliedRangeKey(null);
    fragTouchedRef.current = false;
    editorBaselineRef.current = null;
  };

  const sttLocalOptions = React.useMemo(() => buildLocalSttOptions(catalog), [catalog]);
  const isSttEndpoint =
    settings.stt_source === "endpoint" && Boolean(settings.active_stt_endpoint_id);
  const hasSttReady =
    isSttEndpoint ||
    sttLocalOptions.length > 0 ||
    Boolean(settings.active_stt_model?.trim());

  const availableEngines = React.useMemo(() => {
    const list: { value: EngineKind; label: string }[] = [];
    if (catalog.some((m) => m.kind === "tts" && m.engine === "qwen" && m.installed && m.runtime_supported)) {
      list.push({ value: "qwen", label: "Qwen3-TTS" });
    }
    if (catalog.some((m) => m.kind === "tts" && m.engine === "chatterbox" && m.installed && m.runtime_supported)) {
      const hasMulti = catalog.some(
        (m) => m.id === "chatterbox-multilingual-gguf" && m.installed
      );
      list.push({
        value: "chatterbox",
        label: hasMulti ? "Chatterbox Multilingual" : "Chatterbox",
      });
    }
    if (catalog.some((m) => m.kind === "tts" && m.engine === "cosyvoice3-tts" && m.installed && m.runtime_supported)) {
      list.push({ value: "cosyvoice3-tts", label: "CosyVoice3" });
    }
    if (catalog.some((m) => m.kind === "tts" && m.engine === "indextts" && m.installed && m.runtime_supported)) {
      list.push({ value: "indextts", label: "IndexTTS 1.5" });
    }
    if (catalog.some((m) => m.kind === "tts" && m.engine === "omnivoice" && m.installed && m.runtime_supported)) {
      list.push({ value: "omnivoice", label: "OmniVoice" });
    }
    if (catalog.some((m) => m.kind === "tts" && m.engine === "voxcpm2-tts" && m.installed && m.runtime_supported)) {
      list.push({ value: "voxcpm2-tts", label: "VoxCPM2" });
    }
    if (catalog.some((m) => m.kind === "tts" && (m.engine === "f5-tts" || m.engine === "f5") && m.installed && m.runtime_supported)) {
      list.push({ value: "f5", label: "F5-TTS" });
    }
    if (catalog.some((m) => m.kind === "tts" && m.engine === "xtts" && m.installed && m.runtime_supported)) {
      list.push({ value: "xtts", label: "XTTS v2" });
    }
    if (catalog.some((m) => m.kind === "tts" && (m.engine === "fish-audio" || m.engine === "fish") && m.installed && m.runtime_supported)) {
      list.push({ value: "fish", label: "Fish Speech 1.5" });
    }
    return list;
  }, [catalog]);

  const resolveCreateEngine = React.useCallback((): EngineKind | "" => {
    if (availableEngines.length === 0) return "";
    const activeId = (settings.active_tts_model || "").trim();
    if (activeId) {
      const entry = catalog.find((m) => m.kind === "tts" && m.id === activeId && m.installed);
      const fromActive = normalizeEngineKind(entry?.engine);
      if (fromActive && availableEngines.some((e) => e.value === fromActive)) {
        return fromActive;
      }
    }
    return availableEngines[0]?.value || "";
  }, [availableEngines, catalog, settings.active_tts_model]);

  useEffect(() => {
    if (editingId !== "new") return;
    const next = resolveCreateEngine();
    setEngine((prev) => (prev && availableEngines.some((e) => e.value === prev) ? prev : next));
  }, [editingId, availableEngines, resolveCreateEngine]);

  const openNew = () => {
    setEditingId("new");
    setName("");
    setLanguage("Spanish");
    setEngine(resolveCreateEngine());
    setRefAudioPath("");
    setEditingOriginalPath("");
    setRefText("");
    setError(null);
    fragTouchedRef.current = false;
    setLastAppliedRangeKey(null);
    setSourceDurationS(0);
    resetFragmentRange(0);
    editorBaselineRef.current = {
      name: "",
      language: "Spanish",
      refText: "",
      refAudioPath: "",
    };
  };

  const openEdit = (p: VoiceProfile) => {
    setEditingId(p.id);
    setName(p.name);
    setLanguage(p.language);
    setEngine(p.engine);
    setRefAudioPath(p.ref_audio_path);
    setEditingOriginalPath(p.ref_original_path || p.ref_audio_path);
    setRefText(p.ref_text);
    setError(null);
    fragTouchedRef.current = false;
    setLastAppliedRangeKey(null);
    // Waveform always edits against the preserved original when available.
    const dur = p.ref_duration_s || 0;
    setSourceDurationS(0); // refreshed from original preview metadata
    resetFragmentRange(dur);
    editorBaselineRef.current = {
      name: p.name,
      language: p.language,
      refText: p.ref_text,
      refAudioPath: p.ref_audio_path,
    };
  };

  const engineCatalogEntry = React.useMemo(() => {
    if (!engine) return undefined;
    const key = engine.toLowerCase();
    return catalog.find(
      (m) =>
        m.kind === "tts" &&
        m.installed &&
        (m.engine === engine ||
          m.engine === key ||
          (key === "f5" && (m.engine === "f5-tts" || m.engine === "f5")) ||
          (key === "fish" && (m.engine === "fish-audio" || m.engine === "fish")))
    );
  }, [catalog, engine]);

  const engineRequirement = React.useMemo(
    () =>
      engine
        ? getEngineAudioRequirement(engine, engineCatalogEntry?.capabilities)
        : null,
    [engine, engineCatalogEntry]
  );

  const engineRefHint = React.useMemo(() => {
    if (!engine) return null;
    return formatEngineRefHint(engine, {
      capabilities: engineCatalogEntry?.capabilities,
      label: engineCatalogEntry?.family_name || engineCatalogEntry?.name || engineRequirement?.label,
    });
  }, [engine, engineCatalogEntry, engineRequirement]);

  const editingDurationS = React.useMemo(() => {
    if (!editingId || editingId === "new") return 0;
    return profiles.find((p) => p.id === editingId)?.ref_duration_s || 0;
  }, [editingId, profiles]);

  const displayDurationS = sourceDurationS > 0 ? sourceDurationS : editingDurationS;
  const fragmentLenS = Math.max(0, fragEndS - fragStartS);
  const fragmentSourcePath = (editingOriginalPath || refAudioPath || "").trim();
  const currentFragmentKey = fragmentRangeKey(fragStartS, fragEndS);
  const canApplyFragment =
    fragmentLenS >= 0.2 &&
    (lastAppliedRangeKey == null || currentFragmentKey !== lastAppliedRangeKey);

  useEffect(() => {
    if (!editingId) {
      setSourceDurationS(0);
      return;
    }
    const path = fragmentSourcePath;
    if (!path || !baseUrl) return;
    let cancelled = false;
    const audio = new Audio(getPreviewAudioUrl(baseUrl, path));
    const onMeta = () => {
      if (cancelled) return;
      const dur = audio.duration;
      if (!Number.isFinite(dur) || dur <= 0) return;
      setSourceDurationS(dur);
      if (!fragTouchedRef.current) {
        resetFragmentRange(dur);
      } else {
        setFragEndS((end) => Math.min(Math.max(end, 0.2), dur));
        setFragStartS((start) => Math.min(start, Math.max(0, dur - 0.2)));
      }
    };
    audio.addEventListener("loadedmetadata", onMeta);
    return () => {
      cancelled = true;
      audio.removeEventListener("loadedmetadata", onMeta);
      audio.src = "";
    };
  }, [editingId, fragmentSourcePath, baseUrl]);

  const pickAudio = async () => {
    setError(null);
    try {
      const selected = await pickFile({
        filters: [{ name: "Audio", extensions: ["wav", "mp3", "m4a", "flac", "ogg"] }],
      });
      if (selected) {
        setRefAudioPath(selected);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const selectionIsPartial = (duration: number) =>
    duration > 0.4 && (fragStartS > 0.05 || fragEndS < duration - 0.05);

  const handleSave = async () => {
    if (!baseUrl || !name.trim()) return;
    const resolvedEngine =
      editingId === "new" ? engine || resolveCreateEngine() : engine;
    if (!resolvedEngine) {
      setError(t("profiles.noCloneTtsHint"));
      return;
    }
    if (editingId === "new" && resolvedEngine !== engine) {
      setEngine(resolvedEngine);
    }
    setBusy(true);
    setError(null);
    try {
      if (editingId === "new") {
        let created = await createProfile(baseUrl, {
          name,
          language,
          engine: resolvedEngine,
          ref_audio_path: refAudioPath,
          ref_text: refText,
          build_voice: resolvedEngine === "qwen" && !!refAudioPath,
        });
        const dur = sourceDurationS || created.ref_duration_s || 0;
        if (refAudioPath && selectionIsPartial(dur)) {
          try {
            created = await applyProfileFragment(baseUrl, created.id, {
              start_s: fragStartS,
              end_s: Math.min(fragEndS, dur),
              ref_text: refText,
            });
          } catch (err) {
            onProfilesChange([...profiles, created]);
            setEditingId(created.id);
            setRefAudioPath(created.ref_audio_path);
            setEditingOriginalPath(created.ref_original_path || created.ref_audio_path);
            setRefText(created.ref_text);
            throw err;
          }
        }
        onProfilesChange([...profiles, created]);
      } else if (editingId) {
        const updated = await updateProfile(baseUrl, editingId, {
          name,
          language,
          engine: resolvedEngine,
          ref_audio_path: refAudioPath,
          ref_text: refText,
          rebuild_voice: false,
        });
        onProfilesChange(profiles.map((p) => (p.id === updated.id ? updated : p)));
      }
      setEditingId(null);
      setLastAppliedRangeKey(null);
      fragTouchedRef.current = false;
      editorBaselineRef.current = null;
      stopPreview();
      onAfterGpuAction();
      void notify(notificationsEnabled, t("toast.title"), t("toast.profileSaved"));
    } catch (err) {
      setError(formatProfileActionError(err, t("profiles.backendOutdated")));
      void notify(notificationsEnabled, t("toast.title"), t("toast.failed"));
    } finally {
      setBusy(false);
    }
  };

  const editorHasChanges = () => {
    if (lastAppliedRangeKey != null) return true;
    const b = editorBaselineRef.current;
    if (!b) {
      return Boolean(name.trim() || refAudioPath.trim() || refText.trim());
    }
    return (
      name !== b.name ||
      language !== b.language ||
      refText !== b.refText ||
      refAudioPath !== b.refAudioPath
    );
  };

  /** Cerrar / Esc: save when there are edits or an applied fragment; otherwise discard. */
  const handleCloseEditor = async () => {
    if (busy || transcribing || voiceDesignOpen) return;
    if (!editingId) return;
    if (editorHasChanges()) {
      if (editingId === "new" && !name.trim()) {
        closeEditor();
        return;
      }
      await handleSave();
      return;
    }
    closeEditor();
  };

  toggleSelectionPlaybackRef.current = toggleSelectionPlayback;
  handleCloseEditorRef.current = () => {
    void handleCloseEditor();
  };

  useEffect(() => {
    if (!editingId) return;
    const isSpace = (ev: KeyboardEvent) =>
      ev.code === "Space" || ev.key === " " || ev.key === "Spacebar";
    const isTypingTarget = (ev: KeyboardEvent) => {
      const el = ev.target as HTMLElement | null;
      const tag = (el?.tagName || "").toLowerCase();
      return (
        tag === "input" ||
        tag === "textarea" ||
        tag === "select" ||
        Boolean(el?.isContentEditable)
      );
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (voiceDesignOpen) return;
      if (ev.key === "Escape") {
        // Overlays (STT menu) handle Escape themselves first.
        if (document.querySelector("[data-ss-overlay]")) return;
        ev.preventDefault();
        ev.stopPropagation();
        handleCloseEditorRef.current();
        return;
      }
      if (isSpace(ev) && !isTypingTarget(ev)) {
        ev.preventDefault();
        ev.stopPropagation();
        toggleSelectionPlaybackRef.current();
      }
    };
    const onKeyUp = (ev: KeyboardEvent) => {
      if (voiceDesignOpen) return;
      if (isSpace(ev) && !isTypingTarget(ev)) {
        ev.preventDefault();
        ev.stopPropagation();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
    };
  }, [editingId, voiceDesignOpen]);

  const handleApplyFragment = async () => {
    if (!baseUrl || !editingId || editingId === "new" || !canApplyFragment) return;
    setBusy(true);
    setError(null);
    try {
      const start = fragStartS;
      const end = fragEndS;
      const updated = await applyProfileFragment(baseUrl, editingId, {
        start_s: start,
        end_s: end,
        ref_text: refText,
      });
      onProfilesChange(profiles.map((p) => (p.id === updated.id ? updated : p)));
      stopPreview();
      fragTouchedRef.current = true;
      setRefAudioPath(updated.ref_audio_path);
      setEditingOriginalPath(updated.ref_original_path || updated.ref_audio_path);
      setRefText(updated.ref_text);
      // Keep selection on the original waveform; mark this range as applied.
      setFragStartS(start);
      setFragEndS(end);
      setLastAppliedRangeKey(fragmentRangeKey(start, end));
      onAfterGpuAction();
      void notify(notificationsEnabled, t("toast.title"), t("toast.fragmentApplied"));
    } catch (err) {
      setError(formatProfileActionError(err, t("profiles.backendOutdated")));
      void notify(notificationsEnabled, t("toast.title"), t("toast.failed"));
    } finally {
      setBusy(false);
    }
  };

  const handleBuild = async (p: VoiceProfile) => {
    if (!baseUrl) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await buildProfileVoice(baseUrl, p.id);
      onProfilesChange(profiles.map((item) => (item.id === updated.id ? updated : item)));
      onAfterGpuAction();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      void notify(notificationsEnabled, t("toast.title"), t("toast.failed"));
    } finally {
      setBusy(false);
    }
  };

  const handleAutoTranscribe = async () => {
    if (!baseUrl || !fragmentSourcePath) return;
    if (!hasSttReady) {
      setError(t("profiles.noSttHint"));
      return;
    }
    setTranscribing(true);
    setError(null);
    try {
      const sliced = await sliceAudio(baseUrl, {
        audio_path: fragmentSourcePath,
        start_s: fragStartS,
        end_s: fragEndS,
      });
      const audioPath = sliced.path;
      const res = await transcribeAudioFile(baseUrl, {
        audio_path: audioPath,
        language: profileLanguageToSttCode(language),
        model_id: isSttEndpoint ? undefined : settings.active_stt_model || undefined,
      });
      setRefText(res.text);
      if (language === "Auto" && res.language && res.language.toLowerCase() !== "auto") {
        const mapped = STT_CODE_TO_LABEL[res.language.toLowerCase()] || res.language;
        if (PROFILE_LANGUAGES.includes(mapped)) {
          setLanguage(mapped);
        }
      }
      onAfterGpuAction();
      void notify(notificationsEnabled, t("toast.title"), t("toast.transcribed"));
    } catch (err) {
      setError(formatProfileActionError(err, t("profiles.backendOutdated")));
      void notify(notificationsEnabled, t("toast.title"), t("toast.failed"));
    } finally {
      setTranscribing(false);
    }
  };

  const handleRestoreOriginal = async (p: VoiceProfile) => {
    if (!baseUrl) return;
    setRestoringId(p.id);
    setError(null);
    try {
      const updated = await restoreProfileOriginalAudio(baseUrl, p.id);
      onProfilesChange(profiles.map((item) => (item.id === updated.id ? updated : item)));
      if (editingId === p.id) {
        stopPreview();
        fragTouchedRef.current = false;
        setRefAudioPath(updated.ref_audio_path);
        setEditingOriginalPath(updated.ref_original_path || updated.ref_audio_path);
        setRefText(updated.ref_text);
        const dur = Math.max(0, updated.ref_duration_s || 0);
        setSourceDurationS(dur);
        resetFragmentRange(dur);
        setLastAppliedRangeKey(null);
      }
      onAfterGpuAction();
      void notify(notificationsEnabled, t("toast.title"), t("toast.profileSaved"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      void notify(notificationsEnabled, t("toast.title"), t("toast.failed"));
    } finally {
      setRestoringId(null);
    }
  };

  const handleDelete = async (p: VoiceProfile): Promise<boolean> => {
    if (!baseUrl) return false;
    setError(null);
    try {
      await deleteProfile(baseUrl, p.id);
      onProfilesChange(profiles.filter((item) => item.id !== p.id));
      void notify(notificationsEnabled, t("toast.title"), t("toast.profileDeleted"));
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      void notify(notificationsEnabled, t("toast.title"), t("toast.failed"));
      return false;
    }
  };

  return (
    <div className="profiles-frame relative flex h-full min-h-0 flex-1 flex-col">
      <div className="ss-scroll flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-1">
      <GlassCard translucent className={clsx("profiles-surface shrink-0 flex flex-col gap-2.5 p-3",filtersOpen && "z-50")}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Users aria-hidden="true" className="h-4 w-4 text-cyan-400" />
            <h1 className="text-base font-semibold">{t("profiles.title")}</h1>
            <span className="rounded-full border border-[var(--border-glass)] px-2 py-0.5 text-xs tabular-nums" style={{ color: "var(--text-secondary)" }}>{matching.length}/{profiles.length}</span>
            <div className="flex items-center gap-1">
              {(["local", "downloaded"] as const).map(source => {
                const enabled = sources.includes(source);
                return (
                  <button
                    key={source}
                    type="button"
                    aria-pressed={enabled}
                    onClick={() => setSources(previous => enabled ? previous.filter(value => value !== source) : [...previous, source])}
                    className={clsx("rounded-xl border px-2.5 py-1 text-[11px] font-medium",
                      enabled ? "border-cyan-400/50 text-cyan-200 bg-cyan-500/10" : "border-white/10")}
                  >
                    {source === "local" ? t("profiles.sourceLocal") : t("profiles.sourceDownloaded")}
                  </button>
                );
              })}
            </div>
          </div>
          {!editingId && <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => setVoiceDesignOpen(true)} className="inline-flex items-center gap-1.5 rounded-full border border-purple-400/45 bg-purple-500/15 px-3.5 py-2 text-xs font-medium text-purple-200 hover:bg-purple-500/25">
              <Sparkles className="w-3.5 h-3.5"/>{t("profiles.voiceDesignBtn")}
            </button>
          </div>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-[0_1_260px] min-w-[130px]">
            <Search aria-hidden="true" className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2" style={{ color: "var(--text-muted)" }} />
            <input
              value={query} onChange={(e) => setQuery(e.target.value)}
              placeholder={t("profiles.searchProfiles")} aria-label={t("profiles.searchProfiles")}
              className="w-full rounded-xl border pl-8 pr-8 py-1.5 text-xs outline-none"
              style={{ backgroundColor: "var(--bg-input)", borderColor: "var(--border-glass)" }}
            />
            {query && (
              <button type="button" aria-label={t("persona.clearFilters")} onClick={() => setQuery("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 opacity-70 hover:opacity-100">
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          <button type="button" aria-expanded={filtersOpen}
            onClick={() => { if (!filtersOpen) setDraftFilters({ ...filters }); setFiltersOpen(!filtersOpen); }}
            className={clsx("inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-medium",
              filtersOpen || activeFilters ? "border-cyan-400/50 text-cyan-200" : "border-white/10")}>
            <SlidersHorizontal className="w-3.5 h-3.5" />
            {t("persona.filters")}{activeFilters > 0 && <span className="font-mono">· {activeFilters}</span>}
          </button>
        </div>
        {filtersOpen && (
          <PersonaFilterPanel
            items={filterItems}
            draftFilters={draftFilters}
            setDraftFilters={setDraftFilters}
            onReset={() => { setDraftFilters({ ...DEFAULT_PERSONA_FILTERS }); setFilters({ ...DEFAULT_PERSONA_FILTERS }); }}
            onApply={() => { setFilters({ ...draftFilters }); setFiltersOpen(false); }}
          />
        )}
      </GlassCard>

      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          {error}
        </div>
      )}

      {editingId && (
        <div ref={editorRef}>
          <GlassCard translucent className="profiles-surface p-3 flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold">
                {editingId === "new" ? t("profiles.newProfile") : t("profiles.editProfile")}
              </h2>
              <div className="flex items-center gap-2 shrink-0">
                {editingId && editingId !== "new" && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      const prof = profiles.find((item) => item.id === editingId);
                      if (!prof) return;
                      void (async () => {
                        const ok = await handleDelete(prof);
                        if (ok) closeEditor();
                      })();
                    }}
                    className="inline-flex items-center gap-1.5 rounded-full border border-rose-500/45 bg-rose-500/10 px-3.5 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-500/25 hover:border-rose-400/70 hover:text-rose-200 transition-colors disabled:opacity-45"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    {t("profiles.delete")}
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy || transcribing}
                  onClick={() => void handleCloseEditor()}
                  className="rounded-full border border-rose-500/45 bg-rose-500/10 px-3.5 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-500/25 hover:border-rose-400/70 hover:text-rose-200 transition-colors disabled:opacity-45"
                >
                  {t("profiles.close")}
                </button>
              </div>
            </div>
            <div className="flex items-center gap-3 pr-0.5">
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t("profiles.name")}
                className="min-w-0 flex-1 rounded-xl border px-3 py-2 text-xs outline-none"
                style={{ backgroundColor: "var(--bg-input)", borderColor: "var(--border-glass)" }}
              />
              <select
                value={language}
                onChange={(e) => setLanguage(e.target.value)}
                aria-label={t("profiles.language")}
                className="w-[9.5rem] shrink-0 rounded-xl border px-3 py-2 text-xs outline-none"
                style={{
                  backgroundColor: "var(--bg-input)",
                  borderColor: "var(--border-glass)",
                  color: "var(--text-primary)",
                }}
              >
                {(PROFILE_LANGUAGES.includes(language)
                  ? PROFILE_LANGUAGES
                  : [language, ...PROFILE_LANGUAGES]
                ).map((langOpt) => (
                  <option key={langOpt} value={langOpt}>
                    {langOpt}
                  </option>
                ))}
              </select>
            </div>

            {(engineRefHint ||
              (editingId !== "new" &&
                editingOriginalPath &&
                refAudioPath &&
                editingOriginalPath !== refAudioPath)) && (
              <div
                className="rounded-xl border px-3 py-2 text-[11px] flex flex-nowrap items-center gap-2 min-w-0"
                style={{
                  borderColor: "var(--border-glass)",
                  backgroundColor: "var(--bg-elevated)",
                  color: "var(--text-secondary)",
                }}
              >
                {engineRefHint ? (
                  <span
                    className="truncate min-w-0 flex-1"
                    style={{ color: "var(--text-primary)" }}
                    title={engineRefHint.detail}
                  >
                    {engineRefHint.short}
                  </span>
                ) : (
                  <span className="flex-1 min-w-0" />
                )}
                {editingId !== "new" &&
                  editingOriginalPath &&
                  refAudioPath &&
                  editingOriginalPath !== refAudioPath && (
                    <button
                      type="button"
                      disabled={restoringId === editingId}
                      onClick={() => {
                        const prof = profiles.find((item) => item.id === editingId);
                        if (prof) void handleRestoreOriginal(prof);
                        else setRefAudioPath(editingOriginalPath);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-cyan-400/45 bg-cyan-500/15 px-2 py-0.5 text-[10px] font-medium text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-50 shrink-0"
                    >
                      {restoringId === editingId ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <RotateCcw className="w-3 h-3" />
                      )}
                      {t("profiles.restoreOriginal")}
                    </button>
                  )}
              </div>
            )}

            <div className="flex items-center gap-2">
              <input
                value={refAudioPath}
                onChange={(e) => setRefAudioPath(e.target.value)}
                placeholder={t("profiles.refAudio")}
                className="flex-1 min-w-0 rounded-xl border px-3 py-2 text-xs font-mono outline-none"
                style={{ backgroundColor: "var(--bg-input)", borderColor: "var(--border-glass)" }}
              />
              <button
                type="button"
                onClick={pickAudio}
                className="inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium hover:border-cyan-400/50 shrink-0"
                style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-elevated)" }}
              >
                <FileAudio className="w-3.5 h-3.5" />
                {t("profiles.selectAudio")}
              </button>
              {refAudioPath && baseUrl && (
                <button
                  type="button"
                  onClick={() => {
                    const src = fragmentSourcePath || refAudioPath;
                    togglePreview("editor", getPreviewAudioUrl(baseUrl, src), {
                      start: fragStartS,
                      end: fragEndS,
                    });
                  }}
                  title={
                    previewKey === "editor" ? t("profiles.stopPreview") : t("profiles.playSelection")
                  }
                  className="p-2 rounded-xl border hover:border-cyan-400/50 text-cyan-300 shrink-0"
                  style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-elevated)" }}
                >
                  {previewKey === "editor" ? (
                    <Pause className="w-3.5 h-3.5" />
                  ) : (
                    <Play className="w-3.5 h-3.5" />
                  )}
                </button>
              )}
              {refAudioPath && (
                <button
                  type="button"
                  onClick={() => setRefAudioPath("")}
                  title={t("transcriber.clearAudio")}
                  className="p-2 rounded-xl border hover:border-rose-400/50 text-rose-300 shrink-0"
                  style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-elevated)" }}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
              {displayDurationS > 0 && (
                <span
                  className="inline-flex items-center justify-center min-w-[3.25rem] h-[2.25rem] px-2.5 rounded-xl border text-xs font-mono shrink-0"
                  style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-elevated)" }}
                  title={t("profiles.fragmentDuration").replace("{{sec}}", fragmentLenS.toFixed(1))}
                >
                  {displayDurationS.toFixed(1)}s
                </span>
              )}
            </div>

            {fragmentSourcePath && baseUrl && displayDurationS > 0.2 && (
              <div
                className="rounded-xl border px-3 py-2 flex flex-col gap-1.5"
                style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-elevated)" }}
              >
                <div className="flex flex-nowrap items-center justify-between gap-2 text-[11px]" style={{ color: "var(--text-secondary)" }}>
                  <span className="font-mono shrink-0">
                    {t("profiles.fragmentDuration").replace("{{sec}}", fragmentLenS.toFixed(1))}
                    <span className="opacity-55"> · {fragStartS.toFixed(1)}–{fragEndS.toFixed(1)}s</span>
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        togglePreview("selection", getPreviewAudioUrl(baseUrl, fragmentSourcePath), {
                          start: fragStartS,
                          end: fragEndS,
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] text-cyan-200 hover:border-cyan-400/50"
                      style={{ borderColor: "var(--border-glass)" }}
                    >
                      {previewKey === "selection" ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                      {previewKey === "selection" ? t("profiles.stopPreview") : t("profiles.playSelection")}
                    </button>
                    {editingId !== "new" && (
                      <button
                        type="button"
                        disabled={busy || !canApplyFragment}
                        onClick={() => void handleApplyFragment()}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/45 bg-amber-500/15 px-3 py-1 text-[11px] font-medium text-amber-100 hover:bg-amber-500/25 disabled:opacity-45"
                      >
                        {t("profiles.applyFragment")}
                      </button>
                    )}
                  </div>
                </div>
                {fragmentLenS > 12 && (
                  <p className="text-[11px] text-amber-200">
                    {t("profiles.fragmentHint").replace("{{sec}}", fragmentLenS.toFixed(1))}
                  </p>
                )}
                <AudioFragmentWaveform
                  audioUrl={getPreviewAudioUrl(baseUrl, fragmentSourcePath)}
                  durationS={displayDurationS}
                  startS={fragStartS}
                  endS={fragEndS}
                  playheadS={playheadS}
                  height={58}
                  onRangeChange={(s, e) => {
                    fragTouchedRef.current = true;
                    setFragStartS(s);
                    setFragEndS(e);
                  }}
                  onRangeCommit={(s, e) => {
                    if (
                      previewAudioRef.current &&
                      (previewKey === "editor" || previewKey === "selection")
                    ) {
                      seekPreviewToRange(s, e);
                    }
                  }}
                  onSeek={seekPreviewToTime}
                  onTogglePlayback={toggleSelectionPlayback}
                />
              </div>
            )}

            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                {t("profiles.refText")}
              </span>
              <textarea
                rows={3}
                value={refText}
                onChange={(e) => setRefText(e.target.value)}
                placeholder={t("profiles.refTextPlaceholder")}
                className="w-full rounded-2xl border p-2.5 text-xs outline-none"
                style={{ backgroundColor: "var(--bg-input)", borderColor: "var(--border-glass)" }}
              />
            </div>

            <div className="flex flex-nowrap items-center justify-between gap-2 min-w-0">
              <div className="flex flex-nowrap items-center gap-2 shrink-0">
                <BorderBeamButton
                  disabled={
                    busy ||
                    !name.trim() ||
                    (editingId === "new" && availableEngines.length === 0)
                  }
                  onClick={handleSave}
                >
                  {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  {busy ? t("profiles.building") : t("profiles.save")}
                </BorderBeamButton>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setVoiceDesignOpen(true)}
                  className="inline-flex items-center gap-1.5 h-[36px] rounded-full border border-purple-400/45 bg-purple-500/15 px-3.5 text-xs font-medium text-purple-200 hover:bg-purple-500/25 disabled:opacity-45 shrink-0"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  {t("profiles.voiceDesignBtn")}
                </button>
              </div>
              <div className="flex flex-nowrap items-center gap-2 shrink-0">
                <SttModelSelector
                  catalog={catalog}
                  settings={settings}
                  onSaveSettings={onSaveSettings}
                  disabled={transcribing || busy}
                />
                <button
                  type="button"
                  disabled={!hasSttReady || transcribing || busy || !fragmentSourcePath}
                  title={!hasSttReady ? t("profiles.noSttHint") : undefined}
                  onClick={handleAutoTranscribe}
                  className="inline-flex items-center gap-1.5 h-[36px] rounded-xl border px-3 text-xs hover:border-cyan-400/50 disabled:opacity-45 shrink-0"
                  style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-elevated)" }}
                >
                  {transcribing ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5" />
                  )}
                  {transcribing ? t("profiles.transcribing") : t("profiles.transcribe")}
                </button>
              </div>
            </div>
          </GlassCard>
        </div>
      )}

      <div className={clsx("profiles-grid grid grid-cols-1 gap-2.5", editingId ? "pb-4" : "pb-20")}>
        {matching.length === 0 && (
          <GlassCard translucent className="profiles-surface col-span-full flex flex-wrap items-center justify-between gap-2 p-4 text-sm">
            <p role="status">{t("profiles.noProfilesMatch")}</p>
            {(query || activeFilters > 0 || sources.length !== 2) && (
              <button type="button" className="rounded-xl border border-white/10 px-3 py-1.5 text-xs"
                onClick={() => {
                  setQuery("");
                  setSources(["local", "downloaded"]);
                  setFilters({ ...DEFAULT_PERSONA_FILTERS });
                  setDraftFilters({ ...DEFAULT_PERSONA_FILTERS });
                }}>{t("persona.clearFilters")}</button>
            )}
          </GlassCard>
        )}
        {matching.map((p) => {
          const active = p.id === selectedProfileId;
          const cardPreviewKey = `card-${p.id}`;
          const engineInfo = catalog.find(entry => entry.kind === "tts" && entry.engine === p.engine);
          const indicator = profileReferenceIndicator(p, engineInfo?.capabilities);
          return (
            <GlassCard translucent key={p.id} className={clsx("profiles-surface profiles-card min-w-0 w-full p-3 flex flex-col gap-2", active && "profiles-card-active")}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                  <span className="font-semibold text-sm min-w-0 break-words">{p.name}</span>
                  <span className="rounded-full px-2 py-0.5 text-[10px] font-mono border border-white/10 whitespace-nowrap">
                    {p.language}
                  </span>
                  <span className="rounded-full border border-[var(--border-glass)] px-2 py-0.5 text-[10px] font-mono">{p.engine}</span>
                </div>
                <span
                  role="img"
                  aria-label={t(`profiles.${indicator.reason}`)}
                  title={t(`profiles.${indicator.reason}`)}
                  className={clsx("h-2.5 w-2.5 shrink-0 rounded-full self-start mt-1",
                    indicator.color === "green" ? "bg-emerald-400" :
                    indicator.color === "yellow" ? "bg-amber-400" : "bg-rose-400")}
                />
              </div>

              <p className="text-xs line-clamp-2" style={{ color: "var(--text-secondary)" }}>
                {p.ref_text || "—"}
              </p>

              <div className="flex flex-wrap items-center gap-1.5 mt-auto pt-1">
                <button
                  type="button"
                  onClick={() => onUseProfile(p.id)}
                  className="rounded-full border px-2.5 py-1 text-xs font-medium transition-colors hover:border-cyan-400/50"
                  style={{
                    borderColor: active ? "var(--accent-secondary)" : "var(--border-glass)",
                    backgroundColor: "var(--bg-elevated)",
                  }}
                >
                  {t("profiles.useInStudio")}
                </button>
                {p.ref_audio_path && baseUrl && (
                  <button
                    type="button"
                    onClick={() =>
                      togglePreview(cardPreviewKey, getProfileAudioUrl(baseUrl, p.id, p.updated_at))
                    }
                    title={
                      previewKey === cardPreviewKey
                        ? t("profiles.stopPreview")
                        : t("profiles.previewAudio")
                    }
                    className={clsx(
                      "inline-flex items-center justify-center rounded-full border px-2 py-1 text-xs disabled:opacity-45",
                      previewKey === cardPreviewKey ? "border-cyan-400/60 text-cyan-300" : "",
                    )}
                    style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-elevated)" }}
                  >
                    {previewKey === cardPreviewKey ? (
                      <Pause className="w-3 h-3" />
                    ) : (
                      <Play className="w-3 h-3" />
                    )}
                  </button>
                )}
                {!p.ready && p.engine === "qwen" && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleBuild(p)}
                    className="rounded-xl border px-2.5 py-1 text-xs font-medium border-cyan-400/40 text-cyan-300"
                  >
                    {t("profiles.buildNow")}
                  </button>
                )}
                <div className="flex flex-wrap items-center gap-1.5 ml-auto">
                  {onShareToPersona && profileSource(p) === "local" && (
                    <button
                      type="button"
                      onClick={() => onShareToPersona(p)}
                      title={t("profiles.shareInPersona")}
                      aria-label={t("profiles.shareInPersona")}
                      className="inline-flex items-center justify-center rounded-xl border px-2 py-1 text-xs hover:border-purple-400/50"
                      style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-elevated)" }}
                    >
                      <Share2 className="w-3 h-3" /><span className="ms-1">{t("persona.shareProfileBtn")}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => openEdit(p)}
                    className="inline-flex items-center gap-1 rounded-xl border px-2.5 py-1 text-xs"
                    style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-elevated)" }}
                  >
                    <Edit3 className="w-3 h-3" />
                    {t("profiles.edit")}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(p)}
                    aria-label={t("profiles.delete")}
                    className="inline-flex items-center justify-center rounded-xl border px-2 py-1 text-xs text-rose-300 hover:border-rose-500/50"
                    style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-elevated)" }}
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              </div>
            </GlassCard>
          );
        })}
      </div>
      </div>

      {!editingId && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 flex items-center justify-end gap-2 px-1 pb-2 pt-3">
          <BorderBeamButton onClick={openNew} className="pointer-events-auto">
            <Plus className="w-4 h-4" />
            {t("profiles.newProfile")}
          </BorderBeamButton>
        </div>
      )}

      <VoiceDesignModal
        open={voiceDesignOpen}
        baseUrl={baseUrl}
        onClose={() => setVoiceDesignOpen(false)}
        onOpenModels={onOpenModels}
        onSaved={(created) => {
          onProfilesChange([...profiles, created]);
          onUseProfile(created.id);
        }}
      />
    </div>
  );
};
