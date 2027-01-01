import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  Eraser,
  FolderArchive,
  FolderOpen,
  Loader2,
  Play,
  Save,
  Search,
  Sparkles,
  Trash2,
} from "lucide-react";
import { clsx } from "clsx";
import { useI18n } from "../i18n";
import {
  cancelTtsSynthesis,
  clearPlaySession,
  deleteHistoryRecord,
  fetchBuiltinVoices,
  fetchModelsCatalog,
  isTauri,
  LiveCaptionsConflictError,
  notify,
  revealInExplorer,
  saveHistoryAs,
  savePlaySession,
  startPlaySession,
  synthesizeSessionChunk,
  synthesizeTts,
  uninstallLanguagePack,
} from "../services/api";
import type {
  AppSettings,
  CatalogModelEntry,
  GenerationRecord,
  VoiceProfile,
} from "../types";
import { endpointProviderSubtitle } from "../utils/endpointPresets";
import {
  getEngineAudioRequirement,
  normalizeEngineKey,
} from "../utils/personaCompatibility";
import { BorderBeamButton } from "./BorderBeamButton";
import {
  ChunkedAudioPlayer,
  type AudioChunkItem,
  type ChunkedAudioPlayerHandle,
  type PlaybackIslandState,
} from "./ChunkedAudioPlayer";
import { GlassCard } from "./GlassCard";
import "./synthesizeComposer.css";
import { VoiceDesignModal } from "./VoiceDesignModal";
import {
  applyChunkResult,
  shouldDiscardSynth,
} from "../lib/chunkedPlayback";
import {
  fetchXyzIoquendoVoices,
  type PackVoiceListItem,
} from "../lib/xyzIoquendo";

interface TtsStudioViewProps {
  baseUrl: string;
  catalog: CatalogModelEntry[];
  settings: AppSettings;
  onSaveSettings: (next: AppSettings) => Promise<void>;
  profiles: VoiceProfile[];
  selectedProfileId: string;
  onSelectProfileId: (id: string) => void;
  history: GenerationRecord[];
  onHistoryChange: (next: GenerationRecord[]) => void;
  onAfterGpuAction: () => void;
  incomingSpeak?: { text: string; nonce: number } | null;
  incomingDraft?: { text: string; nonce: number } | null;
  notificationsEnabled: boolean;
  onOpenModels?: () => void;
  onOpenProfiles?: () => void;
  onProfilesChange?: (next: VoiceProfile[]) => void;
  onCatalogChange?: (models: CatalogModelEntry[]) => void;
  onInstalledLanguagesChange?: (next: Record<string, string[]>) => void;
  onPlaybackStateChange?: (state: PlaybackIslandState) => void;
  playerHandleRef?: React.MutableRefObject<ChunkedAudioPlayerHandle | null>;
}

/** ISO/BCP-47 code → display label. Includes regional dialects for SAPI 5 / Loquendo. */
const LANG_CODE_TO_LABEL: Record<string, string> = {
  all: "All Languages",
  af: "Afrikaans",
  am: "Amharic",
  ar: "Arabic",
  "ar-SA": "Arabic (Saudi Arabia)",
  az: "Azerbaijani",
  bg: "Bulgarian",
  bn: "Bengali",
  bs: "Bosnian",
  ca: "Catalan",
  "ca-ES": "Catalan (Spain)",
  cmn: "Chinese (Mandarin)",
  cs: "Czech",
  "cs-CZ": "Czech (Czechia)",
  cy: "Welsh",
  da: "Danish",
  "da-DK": "Danish (Denmark)",
  de: "German",
  "de-DE": "German (Germany)",
  "de-AT": "German (Austria)",
  "de-CH": "German (Switzerland)",
  el: "Greek",
  "el-GR": "Greek (Greece)",
  en: "English",
  "en-US": "English (US)",
  "en-GB": "English (UK)",
  "en-AU": "English (Australia)",
  "en-CA": "English (Canada)",
  "en-IE": "English (Ireland)",
  es: "Spanish",
  "es-ES": "Spanish (Spain)",
  "es-MX": "Spanish (Mexico)",
  "es-AR": "Spanish (Argentina)",
  "es-CL": "Spanish (Chile)",
  "es-CO": "Spanish (Colombia)",
  "es-US": "Spanish (US)",
  "es-PE": "Spanish (Peru)",
  "es-VE": "Spanish (Venezuela)",
  et: "Estonian",
  eu: "Basque",
  "eu-ES": "Basque (Spain)",
  fa: "Persian",
  fi: "Finnish",
  "fi-FI": "Finnish (Finland)",
  fil: "Filipino",
  fr: "French",
  "fr-FR": "French (France)",
  "fr-CA": "French (Canada)",
  ga: "Irish",
  gl: "Galician",
  "gl-ES": "Galician (Spain)",
  gu: "Gujarati",
  he: "Hebrew",
  hi: "Hindi",
  "hi-IN": "Hindi (India)",
  hr: "Croatian",
  hu: "Hungarian",
  "hu-HU": "Hungarian (Hungary)",
  hy: "Armenian",
  id: "Indonesian",
  is: "Icelandic",
  it: "Italian",
  "it-IT": "Italian (Italy)",
  ja: "Japanese",
  "ja-JP": "Japanese (Japan)",
  jv: "Javanese",
  ka: "Georgian",
  kk: "Kazakh",
  km: "Khmer",
  kn: "Kannada",
  ko: "Korean",
  "ko-KR": "Korean (Korea)",
  lo: "Lao",
  lt: "Lithuanian",
  lv: "Latvian",
  mk: "Macedonian",
  ml: "Malayalam",
  mn: "Mongolian",
  mr: "Marathi",
  ms: "Malay",
  mt: "Maltese",
  my: "Burmese",
  nb: "Norwegian",
  "nb-NO": "Norwegian (Norway)",
  ne: "Nepali",
  nl: "Dutch",
  "nl-NL": "Dutch (Netherlands)",
  pl: "Polish",
  "pl-PL": "Polish (Poland)",
  ps: "Pashto",
  pt: "Portuguese",
  "pt-BR": "Portuguese (Brazil)",
  "pt-PT": "Portuguese (Portugal)",
  ro: "Romanian",
  "ro-RO": "Romanian (Romania)",
  ru: "Russian",
  "ru-RU": "Russian (Russia)",
  si: "Sinhala",
  sk: "Slovak",
  sl: "Slovenian",
  so: "Somali",
  sq: "Albanian",
  sr: "Serbian",
  su: "Sundanese",
  sv: "Swedish",
  "sv-SE": "Swedish (Sweden)",
  sw: "Swahili",
  ta: "Tamil",
  te: "Telugu",
  th: "Thai",
  tr: "Turkish",
  "tr-TR": "Turkish (Turkey)",
  uk: "Ukrainian",
  ur: "Urdu",
  uz: "Uzbek",
  vi: "Vietnamese",
  wuu: "Chinese (Wu)",
  yue: "Chinese (Cantonese)",
  zh: "Chinese",
  "zh-CN": "Chinese (Simplified)",
  "zh-TW": "Chinese (Traditional)",
  zu: "Zulu",
};

const LABEL_TO_CODE: Record<string, string> = Object.fromEntries(
  Object.entries(LANG_CODE_TO_LABEL).map(([code, label]) => [label, code]),
);

const FALLBACK_LANGUAGES = Object.values(LANG_CODE_TO_LABEL);

/** Synthesis language labels (Auto = omit language so the backend can decide). */
const SYNTH_LANGUAGE_AUTO = "Auto";

function synthLanguageParam(label: string): string | undefined {
  const raw = label.trim();
  if (!raw || raw.toLowerCase() === "auto") return undefined;
  return raw;
}

function normalizeTtsModelId(id: string): string {
  if (id.startsWith("qwen3-1.7b-base")) return "qwen3-1.7b-base";
  if (id.startsWith("qwen3-1.7b-customvoice")) return "qwen3-1.7b-customvoice";
  if (id.startsWith("qwen3-0.6b-base")) return "qwen3-0.6b-base";
  if (id.startsWith("xtts")) return "xtts-v2";
  return id;
}

function labelForCode(code: string): string {
  return LANG_CODE_TO_LABEL[code] || code;
}

export const TtsStudioView: React.FC<TtsStudioViewProps> = ({
  baseUrl,
  catalog,
  settings,
  onSaveSettings,
  profiles,
  selectedProfileId,
  onSelectProfileId,
  history,
  onHistoryChange,
  onAfterGpuAction,
  incomingSpeak,
  incomingDraft,
  notificationsEnabled,
  onOpenModels,
  onOpenProfiles,
  onProfilesChange,
  onCatalogChange,
  onInstalledLanguagesChange,
  onPlaybackStateChange,
  playerHandleRef,
}) => {
  const { t } = useI18n();
  const [subView, setSubView] = useState<"editor" | "exported">("editor");
  const [text, setText] = useState("");
  const [language, setLanguage] = useState("Spanish");
  const [busyMode, setBusyMode] = useState<"play" | "wav" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingForceMode, setPendingForceMode] = useState<"play" | "wav" | null>(null);
  const [exportedPreviewUrl, setExportedPreviewUrl] = useState<string | null>(null);
  const [exportedPlayNonce, setExportedPlayNonce] = useState(0);
  const [playChunks, setPlayChunks] = useState<AudioChunkItem[]>([]);
  const [isGeneratingSession, setIsGeneratingSession] = useState(false);
  const [autoPlayNonce, setAutoPlayNonce] = useState(0);
  const [playbackGeneration, setPlaybackGeneration] = useState(0);
  const [prefetchWarning, setPrefetchWarning] = useState<string | null>(null);
  const [historyQuery, setHistoryQuery] = useState("");
  const [modelQuery, setModelQuery] = useState("");
  const [languageQuery, setLanguageQuery] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number; width: number } | null>(null);
  const [langMenuOpen, setLangMenuOpen] = useState(false);
  const [langMenuPos, setLangMenuPos] = useState<{ top: number; left: number; width: number } | null>(null);
  const [langBusy, setLangBusy] = useState(false);
  const [builtinVoices, setBuiltinVoices] = useState<{ id: string; label: string }[]>([]);
  const [selectedBuiltinVoice, setSelectedBuiltinVoice] = useState<string>("");
  const [packVoices, setPackVoices] = useState<PackVoiceListItem[]>([]);
  const [voiceDesignOpen, setVoiceDesignOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const dropdownRef = useRef<HTMLDivElement | null>(null);
  const langMenuRef = useRef<HTMLDivElement | null>(null);
  const langDropdownRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<ChunkedAudioPlayerHandle | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const sessionSigRef = useRef<string>("");
  const prefetchAbortRef = useRef<AbortController | null>(null);
  const prefetchPromiseRef = useRef<Promise<void> | null>(null);

  useEffect(() => {
    if (playerHandleRef) {
      playerHandleRef.current = playerRef.current;
    }
  });
  const catalogTts = React.useMemo(
    () =>
      catalog.filter(
        (m) =>
          m.kind === "tts" &&
          m.installed &&
          (m.runtime_supported || m.capabilities?.voice_mode === "builtin_voices"),
      ),
    [catalog]
  );

  useEffect(() => {
    if (!menuOpen && !langMenuOpen) return;
    const onPointerDown = (ev: MouseEvent) => {
      const target = ev.target as Node;
      if (
        menuOpen &&
        menuRef.current &&
        !menuRef.current.contains(target) &&
        !dropdownRef.current?.contains(target)
      ) {
        setMenuOpen(false);
      }
      if (
        langMenuOpen &&
        langMenuRef.current &&
        !langMenuRef.current.contains(target) &&
        !langDropdownRef.current?.contains(target)
      ) {
        setLangMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    return () => window.removeEventListener("mousedown", onPointerDown);
  }, [menuOpen, langMenuOpen]);

  useEffect(() => {
    if (!menuOpen) {
      setMenuPos(null);
      return;
    }
    const updatePos = () => {
      const el = menuRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const width = 280;
      const rawLeft = rect.left + rect.width / 2 - width / 2;
      const left = Math.max(12, Math.min(window.innerWidth - width - 12, rawLeft));
      setMenuPos({
        top: rect.bottom + 6,
        left,
        width,
      });
    };
    updatePos();
    window.addEventListener("resize", updatePos);
    return () => window.removeEventListener("resize", updatePos);
  }, [menuOpen]);

  useEffect(() => {
    if (!langMenuOpen) {
      setLangMenuPos(null);
      return;
    }
    const updateLangPos = () => {
      const el = langMenuRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const width = Math.min(184, Math.max(0, window.innerWidth - 24));
      const left = Math.max(12, Math.min(window.innerWidth - width - 12, rect.left));
      setLangMenuPos({ top: rect.bottom + 6, left, width });
    };
    updateLangPos();
    window.addEventListener("resize", updateLangPos);
    return () => window.removeEventListener("resize", updateLangPos);
  }, [langMenuOpen]);

  useEffect(() => { if (!menuOpen) setModelQuery(""); }, [menuOpen]);
  useEffect(() => { if (!langMenuOpen) setLanguageQuery(""); }, [langMenuOpen]);

  // Keep TTS catalog fresh while this view stays mounted across tabs.
  useEffect(() => {
    if (!baseUrl || !onCatalogChange) return;
    let cancelled = false;
    void fetchModelsCatalog(baseUrl)
      .then((res) => {
        if (!cancelled) onCatalogChange(res.models);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [baseUrl, settings.active_tts_model, onCatalogChange]);

  const activeModelId = normalizeTtsModelId(settings.active_tts_model || "qwen3-1.7b-base");
  const isEndpointMode = settings.tts_source === "endpoint";
  const ttsEndpoints = settings.external_endpoints.filter((e) => e.kind === "tts");
  const activeEp = ttsEndpoints.find((e) => e.id === settings.active_tts_endpoint_id);

  const activeEntry = React.useMemo(() => {
    const raw = settings.active_tts_model || "";
    if (!raw.trim()) return null;
    return (
      catalog.find((m) => m.id === raw) ||
      catalog.find((m) => m.id === activeModelId) ||
      catalog.find((m) => normalizeTtsModelId(m.id) === activeModelId) ||
      catalogTts[0] ||
      null
    );
  }, [catalog, catalogTts, settings.active_tts_model, activeModelId]);

  const installMode = activeEntry?.capabilities?.install_mode ?? "shared_weights";
  const voiceMode = activeEntry?.capabilities?.voice_mode ?? "clone_profile";
  const isVoiceDesignModel =
    !isEndpointMode &&
    ((activeEntry?.id || "").toLowerCase().includes("voicedesign") ||
      (settings.active_tts_model || "").toLowerCase().includes("voicedesign") ||
      (activeModelId || "").toLowerCase().includes("voicedesign"));
  const usesVoiceDesignProfiles = isVoiceDesignModel;
  const usesCloneProfiles = !isEndpointMode && !isVoiceDesignModel && voiceMode === "clone_profile";
  const usesBuiltinVoices = !isEndpointMode && !isVoiceDesignModel && voiceMode === "builtin_voices";

  useEffect(() => {
    if (!baseUrl || !usesBuiltinVoices || !activeEntry?.id) {
      setBuiltinVoices([]);
      setSelectedBuiltinVoice("");
      return;
    }
    let cancelled = false;
    void fetchBuiltinVoices(baseUrl, activeEntry.id, language)
      .then((list) => {
        if (cancelled) return;
        setBuiltinVoices(list);
        setSelectedBuiltinVoice((cur) =>
          list.some((v) => v.id === cur) ? cur : list[0]?.id || ""
        );
      })
      .catch(() => {
        if (!cancelled) setBuiltinVoices([]);
      });
    return () => {
      cancelled = true;
    };
  }, [baseUrl, usesBuiltinVoices, activeEntry?.id, language]);
  const isXyzIoquendoModel = !isEndpointMode && activeEntry?.id === "xyz-ioquendo";
  const showLangTrash =
    !isEndpointMode &&
    activeEntry?.id !== "xyz-ioquendo" &&
    (installMode === "per_language_checkpoint" || installMode === "voices_pack");

  const readyLanguageCodes = React.useMemo(() => {
    if (isEndpointMode || !activeEntry) return [];
    const caps = activeEntry.capabilities?.languages ?? [];
    if (installMode === "shared_weights") {
      return activeEntry.installed || activeEntry.runtime_supported ? caps : [];
    }
    const familyId = activeEntry.family_id;
    const fromSettings = settings.installed_languages?.[familyId] ?? [];
    const fromVariants = catalog
      .filter((m) => m.family_id === familyId && m.installed)
      .flatMap((m) => m.capabilities?.languages ?? []);
    const ready = new Set([...fromSettings, ...fromVariants]);
    return caps.filter((code) => ready.has(code));
  }, [
    isEndpointMode,
    activeEntry,
    installMode,
    settings.installed_languages,
    catalog,
  ]);

  const availableLanguages = React.useMemo(() => {
    const withAuto = (labels: string[]) =>
      labels[0] === SYNTH_LANGUAGE_AUTO ? labels : [SYNTH_LANGUAGE_AUTO, ...labels];
    if (isEndpointMode) return withAuto(FALLBACK_LANGUAGES);
    if (readyLanguageCodes.length > 0) {
      const labels = readyLanguageCodes.map(labelForCode);
      const base = isXyzIoquendoModel ? ["All Languages", ...labels] : labels;
      return withAuto(base);
    }
    // Shared clone engines without caps metadata: keep legacy list.
    if (installMode === "shared_weights" && usesCloneProfiles) {
      return withAuto(FALLBACK_LANGUAGES);
    }
    return [SYNTH_LANGUAGE_AUTO];
  }, [isEndpointMode, isXyzIoquendoModel, readyLanguageCodes, installMode, usesCloneProfiles]);

  const localOptions: {
    id: string;
    baseId: string;
    name: string;
    subtitle: string;
    engine: string;
    runtime_supported: boolean;
  }[] = React.useMemo(() => {
    const qwenBaseEntry = catalog.find((c) => c.id === "qwen3-1.7b-base");
    const qwenBaseReady = Boolean(qwenBaseEntry?.installed && qwenBaseEntry?.runtime_supported);
    return catalogTts.flatMap((m) => {
      if (m.id === "xyz-ioquendo") {
        return [
          {
            id: "xyz-ioquendo",
            baseId: "xyz-ioquendo",
            name: "xyz-Ioquendo",
            subtitle: qwenBaseReady
              ? "Qwen3-TTS Base · voice pack"
              : "Requiere Qwen3-TTS 1.7B Base Q4_K_M",
            engine: "qwen",
            runtime_supported: qwenBaseReady,
          },
        ];
      }
      if (m.installed_quants.length > 1) {
        return m.installed_quants.map((qid) => {
          const q = m.quants.find((opt) => opt.id === qid);
          return {
            id: `${m.id}-${qid}`,
            baseId: m.id,
            name: `${m.name} · ${qid}`,
            subtitle: `${q?.label || qid} · ~${((q?.vram_mib ?? m.vram_mib) / 1024).toFixed(1)} GB${!m.runtime_supported ? " · no runtime" : ""}`,
            engine: m.engine,
            runtime_supported: m.runtime_supported,
          };
        });
      }
      const singleQid = m.installed_quant || m.quants[0]?.id || "";
      return [
        {
          id: singleQid && m.installed_quants.includes(singleQid) ? `${m.id}-${singleQid}` : m.id,
          baseId: m.id,
          name: singleQid && m.installed ? `${m.name} · ${singleQid}` : m.name,
          subtitle: `${singleQid || m.engine} · ~${(
            m.vram_mib / 1024
          ).toFixed(1)} GB${!m.runtime_supported ? " · no runtime" : ""}`,
          engine: m.engine,
          runtime_supported: m.runtime_supported,
        },
      ];
    });
  }, [catalog, catalogTts]);

  // Removing an active optional engine clears the saved selection. Do not
  // present another engine as active until the user explicitly selects it.
  const activeLocal = settings.active_tts_model?.trim()
    ? localOptions.find((m) => m.id === settings.active_tts_model) ||
      localOptions.find((m) => m.baseId === activeEntry?.id) ||
      localOptions[0]
    : undefined;
  const modelFamily = (() => {
    const eng = activeEntry?.engine || activeLocal?.engine || "";
    if (eng === "xtts" || (activeLocal?.id || activeModelId).startsWith("xtts")) return "xtts";
    if (eng === "qwen" || eng.startsWith("qwen")) return "qwen";
    if (eng === "f5" || eng === "f5-tts") return "f5";
    if (eng === "fish" || eng === "fish-audio") return "fish";
    return eng || "qwen";
  })();
  // Identity profiles: usable with any clone TTS (legacy `engine` is not a gate).
  const userCloneProfiles = usesCloneProfiles
    ? profiles.filter((p) => Boolean((p.ref_audio_path || "").trim()))
    : [];
  const voiceDesignProfiles = usesVoiceDesignProfiles
    ? profiles.filter(
        (p) =>
          (p.source || "").trim() === "voice_design" &&
          Boolean((p.design_instruct || "").trim())
      )
    : [];
  const packAsProfiles: VoiceProfile[] = isXyzIoquendoModel
    ? packVoices.map((v) => ({
        id: v.id,
        name: v.label || v.name,
        language: v.locale,
        engine: "qwen",
        ref_audio_path: "",
        ref_text: "",
        spk_path: "",
        rvq_path: "",
        ready: true,
        created_at: 0,
        updated_at: 0,
      }))
    : [];
  const visibleProfiles = usesVoiceDesignProfiles
    ? voiceDesignProfiles
    : usesCloneProfiles
      ? isXyzIoquendoModel
        ? packAsProfiles
        : userCloneProfiles
      : [];
  const selectedProfile =
    visibleProfiles.find((p) => p.id === selectedProfileId) || visibleProfiles[0];

  const activeEngineKey = normalizeEngineKey(
    activeEntry?.engine || activeLocal?.engine || modelFamily || ""
  );
  const activeCloneReq = getEngineAudioRequirement(
    activeEngineKey || activeEntry?.engine || "",
    activeEntry?.capabilities
  );
  const profileAdaptChip: "ready" | "will_adapt" | "no_cloning" | null = (() => {
    if (usesVoiceDesignProfiles) return selectedProfile ? "ready" : null;
    if (usesBuiltinVoices || !activeCloneReq.supports_cloning) return "no_cloning";
    if (!usesCloneProfiles || !selectedProfile) return null;
    if (isXyzIoquendoModel) return "ready";
    const profileKey = normalizeEngineKey(selectedProfile.engine || "");
    if (profileKey && activeEngineKey && profileKey === activeEngineKey) return "ready";
    return "will_adapt";
  })();

  useEffect(() => {
    if (!baseUrl || !isXyzIoquendoModel) {
      setPackVoices([]);
      return;
    }
    let cancelled = false;
    void fetchXyzIoquendoVoices(baseUrl, language)
      .then((list) => {
        if (!cancelled) setPackVoices(list);
      })
      .catch(() => {
        // Routes land when main.py includes voice_pack_routes; soft-fail until then.
        if (!cancelled) setPackVoices([]);
      });
    return () => {
      cancelled = true;
    };
  }, [baseUrl, isXyzIoquendoModel, language]);

  const filterModels = modelQuery.trim().toLocaleLowerCase();
  const shownLocalOptions = localOptions.filter(m => (m.name + " " + m.subtitle).toLocaleLowerCase().includes(filterModels));
  const shownEndpoints = ttsEndpoints.filter(ep => (ep.name + " " + endpointProviderSubtitle(ep)).toLocaleLowerCase().includes(filterModels));

  const selectorLabel = isEndpointMode
    ? `${activeEp ? activeEp.name : t("transcriber.unconfigured")}`
    : activeLocal
      ? activeLocal.name
      : localOptions.length
        ? t("synthesize.selectLocalModel")
        : t("models.noLocalInstalled");

  const selectLocalModel = async (id: string) => {
    setMenuOpen(false);
    if (settings.tts_source === "local" && settings.active_tts_model === id) {
      return;
    }
    await onSaveSettings({
      ...settings,
      tts_source: "local",
      active_tts_model: id,
    });
  };

  const selectEndpoint = async (id: string) => {
    setMenuOpen(false);
    if (settings.tts_source === "endpoint" && settings.active_tts_endpoint_id === id) {
      return;
    }
    await onSaveSettings({
      ...settings,
      tts_source: "endpoint",
      active_tts_endpoint_id: id,
    });
  };

  const removeReadyLanguage = async (code: string) => {
    if (!baseUrl || !activeEntry || !showLangTrash) return;
    if (installMode !== "per_language_checkpoint" && installMode !== "voices_pack") return;
    setLangBusy(true);
    setError(null);
    try {
      const res = await uninstallLanguagePack(
        baseUrl,
        activeEntry.family_id,
        code,
        installMode,
      );
      onInstalledLanguagesChange?.(res.installed_languages);
      if (onCatalogChange) {
        const cat = await fetchModelsCatalog(baseUrl);
        onCatalogChange(cat.models);
      }
      const nextLabels = (activeEntry.capabilities?.languages ?? [])
        .filter((c) => (res.installed_languages[activeEntry.family_id] ?? []).includes(c))
        .map(labelForCode);
      if (!nextLabels.includes(language)) {
        setLanguage(nextLabels[0] || "Spanish");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLangBusy(false);
    }
  };

  useEffect(() => {
    if (!usesCloneProfiles && !usesVoiceDesignProfiles) return;
    if (visibleProfiles.some((p) => p.id === selectedProfileId)) return;
    if (visibleProfiles[0]) onSelectProfileId(visibleProfiles[0].id);
  }, [
    activeModelId,
    profiles,
    selectedProfileId,
    onSelectProfileId,
    visibleProfiles,
    usesCloneProfiles,
    usesVoiceDesignProfiles,
  ]);

  useEffect(() => {
    if (language === SYNTH_LANGUAGE_AUTO) return;
    if (availableLanguages.length > 0 && !availableLanguages.includes(language)) {
      const base = language.split("(", 1)[0].trim().toLowerCase();
      const partial = availableLanguages.find((lbl) => lbl.toLowerCase().startsWith(base));
      setLanguage(partial || availableLanguages[0] || SYNTH_LANGUAGE_AUTO);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only sync when supported language list changes
  }, [availableLanguages]);

  const synthTokenRef = useRef(0);
  const playbackGenRef = useRef(0);
  const lastSpokenRef = useRef("");

  const beginNewPlaybackGeneration = () => {
    playbackGenRef.current += 1;
    setPlaybackGeneration(playbackGenRef.current);
    return playbackGenRef.current;
  };

  // Switching model, source, or voice invalidates any live chunked playback/prefetch immediately.
  useEffect(() => {
    if (!sessionIdRef.current && !isGeneratingSession) return;
    synthTokenRef.current += 1;
    prefetchAbortRef.current?.abort();
    prefetchAbortRef.current = null;
    playerRef.current?.pause();
    sessionIdRef.current = null;
    sessionSigRef.current = "";
    setPlayChunks([]);
    setIsGeneratingSession(false);
    setPrefetchWarning(null);
    beginNewPlaybackGeneration();
    if (baseUrl) {
      void cancelTtsSynthesis(baseUrl);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset when voice/model target changes
  }, [
    settings.tts_source,
    settings.active_tts_model,
    settings.active_tts_endpoint_id,
    selectedProfile?.id,
    selectedBuiltinVoice,
  ]);

  const canSynthesize =
    !busyMode &&
    !!text.trim() &&
    (isEndpointMode
      ? !!activeEp
      : usesVoiceDesignProfiles
        ? !!activeLocal?.runtime_supported && !!selectedProfile
        : usesCloneProfiles
          ? !!activeLocal?.runtime_supported && !!selectedProfile
          : usesBuiltinVoices
            ? !!activeLocal?.runtime_supported && availableLanguages.length > 0
            : false);

  const buildSessionSignature = (targetText: string) =>
    [
      targetText.trim(),
      settings.tts_source,
      settings.active_tts_model,
      settings.active_tts_endpoint_id,
      selectedProfile?.id || "",
      selectedBuiltinVoice,
      language,
      settings.tts_chunk_enabled ? "1" : "0",
      String(settings.tts_chunk_max_chars),
    ].join("||");

  const runSynth = async (
    mode: "play" | "wav",
    forceStopCaptions = false,
    textOverride?: string
  ) => {
    if (!baseUrl) return;
    if (isEndpointMode && !activeEp) return;
    if (!isEndpointMode && !settings.active_tts_model?.trim()) return;
    if (!isEndpointMode && (usesCloneProfiles || usesVoiceDesignProfiles) && !selectedProfile) return;
    if (!isEndpointMode && usesBuiltinVoices && !activeLocal?.runtime_supported) return;

    const targetText = textOverride ?? text;
    const profileId = selectedProfile?.id || (usesBuiltinVoices ? "builtin" : "mario");
    const voiceParam = usesBuiltinVoices && selectedBuiltinVoice ? selectedBuiltinVoice : undefined;
    const sig = buildSessionSignature(targetText);
    const reusingPlaySession =
      mode === "wav" && Boolean(sessionIdRef.current) && sessionSigRef.current === sig;
    const expectedSessionId = reusingPlaySession ? sessionIdRef.current : null;
    const myToken = reusingPlaySession ? synthTokenRef.current : ++synthTokenRef.current;

    setBusyMode(mode);
    setError(null);
    setPendingForceMode(null);

    try {
      if (mode === "play") {
        lastSpokenRef.current = targetText.trim();
        prefetchAbortRef.current?.abort();
        playerRef.current?.pause();
        const abort = new AbortController();
        prefetchAbortRef.current = abort;
        setPrefetchWarning(null);

        // Drop prior server session + UI playlist before starting a new generation.
        if (baseUrl) void clearPlaySession(baseUrl);
        sessionIdRef.current = null;
        sessionSigRef.current = "";
        setPlayChunks([]);
        setIsGeneratingSession(false);
        const gen = beginNewPlaybackGeneration();

        const started = await startPlaySession(baseUrl, {
          profile_id: profileId,
          text: targetText,
          language: synthLanguageParam(language),
          voice: voiceParam,
          force_stop_captions: forceStopCaptions,
        });
        if (shouldDiscardSynth(myToken, synthTokenRef.current, abort.signal.aborted)) return;
        if (gen !== playbackGenRef.current) return;

        const initialChunks: AudioChunkItem[] = started.chunks.map((chunkText, idx) => ({
          index: idx,
          text: chunkText,
        }));
        sessionIdRef.current = started.session_id;
        sessionSigRef.current = sig;
        setPlayChunks(initialChunks);
        setIsGeneratingSession(started.chunks.length > 1);

        // Synthesize first chunk immediately so playback starts fast.
        const firstRes = await synthesizeSessionChunk(
          baseUrl,
          started.session_id,
          0,
          forceStopCaptions,
          abort.signal
        );
        if (shouldDiscardSynth(myToken, synthTokenRef.current, abort.signal.aborted)) return;
        if (gen !== playbackGenRef.current) return;

        setPlayChunks((prev) =>
          applyChunkResult(
            prev,
            0,
            { audioUrl: `${baseUrl}${firstRes.audio_url}`, durationS: firstRes.duration_s },
            gen,
            playbackGenRef.current,
          ),
        );
        setBusyMode(null);
        setAutoPlayNonce((n) => n + 1);
        void notify(notificationsEnabled, t("toast.title"), t("toast.playing"));

        if (started.chunks.length > 1) {
          const prefetchJob = (async () => {
            for (let i = 1; i < started.chunks.length; i++) {
              if (shouldDiscardSynth(myToken, synthTokenRef.current, abort.signal.aborted)) return;
              if (gen !== playbackGenRef.current) return;
              try {
                const chunkRes = await synthesizeSessionChunk(
                  baseUrl,
                  started.session_id,
                  i,
                  forceStopCaptions,
                  abort.signal
                );
                if (shouldDiscardSynth(myToken, synthTokenRef.current, abort.signal.aborted)) return;
                if (gen !== playbackGenRef.current) return;
                setPlayChunks((prev) =>
                  applyChunkResult(
                    prev,
                    i,
                    {
                      audioUrl: `${baseUrl}${chunkRes.audio_url}`,
                      durationS: chunkRes.duration_s,
                    },
                    gen,
                    playbackGenRef.current,
                  ),
                );
              } catch (chunkErr) {
                if (chunkErr instanceof DOMException && chunkErr.name === "AbortError") return;
                // Keep playing ready prefix; surface a recoverable warning for the rest.
                const message =
                  chunkErr instanceof Error ? chunkErr.message : String(chunkErr);
                if (gen === playbackGenRef.current && myToken === synthTokenRef.current) {
                  setPrefetchWarning(message);
                }
                return;
              }
            }
          })()
            .catch(() => {
              // Aborted outer promise.
            })
            .finally(() => {
              if (myToken === synthTokenRef.current && gen === playbackGenRef.current) {
                setIsGeneratingSession(false);
                onAfterGpuAction();
              }
            });
          prefetchPromiseRef.current = prefetchJob;
        } else {
          setIsGeneratingSession(false);
          onAfterGpuAction();
        }
        return;
      }

      // Smart Save ("wav"): reuse existing generated session chunks if signature matches;
      // otherwise synthesize full text directly as a single file in outputs_dir.
      if (reusingPlaySession && expectedSessionId) {
        if (prefetchPromiseRef.current) {
          await prefetchPromiseRef.current;
        }
        if (
          myToken !== synthTokenRef.current ||
          sessionIdRef.current !== expectedSessionId ||
          sessionSigRef.current !== sig
        ) {
          return;
        }
        const saved = await savePlaySession(baseUrl, expectedSessionId, forceStopCaptions);
        if (myToken !== synthTokenRef.current) return;
        onHistoryChange([saved.record, ...history]);
        void notify(notificationsEnabled, t("toast.title"), t("toast.saved"));
        onAfterGpuAction();
        return;
      }

      const res = await synthesizeTts(baseUrl, {
        profile_id: profileId,
        text: targetText,
        language: synthLanguageParam(language),
        voice: voiceParam,
        mode: "wav",
        force_stop_captions: forceStopCaptions,
      });
      if (myToken !== synthTokenRef.current) return;
      if (res.record) {
        onHistoryChange([res.record, ...history]);
      }
      void notify(notificationsEnabled, t("toast.title"), t("toast.saved"));
      onAfterGpuAction();
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      if (err instanceof LiveCaptionsConflictError) {
        setPendingForceMode(mode);
      } else {
        const message = err instanceof Error ? err.message : String(err);
        setError(message);
        void notify(notificationsEnabled, t("toast.title"), t("toast.failed"));
      }
    } finally {
      setBusyMode(null);
    }
  };

  useEffect(() => {
    if (!incomingDraft) return;
    setSubView("editor");
    setText(incomingDraft.text);
  }, [incomingDraft?.nonce]);

  // Global hotkey "read selection": toggle pause/resume on same text, otherwise stop and play the new text.
  useEffect(() => {
    if (!incomingSpeak) return;
    const incoming = incomingSpeak.text.trim();
    const isPlaying = playerRef.current?.isPlaying() ?? false;
    const isPaused = playerRef.current?.isPausedMidway() ?? false;
    const sameText = incoming === "" || incoming === lastSpokenRef.current;

    if (sameText && isPlaying) {
      playerRef.current?.pause();
      return;
    }
    if (sameText && isPaused) {
      playerRef.current?.togglePlay();
      void notify(notificationsEnabled, t("toast.title"), t("toast.playing"));
      return;
    }
    if (incoming === "") {
      if (!isPlaying && !isPaused) {
        void notify(notificationsEnabled, t("toast.title"), t("hotkey.noSelection"));
      }
      return;
    }

    playerRef.current?.pause();
    void notify(notificationsEnabled, t("toast.title"), t("hotkey.processing"));
    setSubView("editor");
    setText(incoming);
    lastSpokenRef.current = incoming;
    void runSynth("play", false, incoming);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incomingSpeak?.nonce]);

  const handleSaveAs = async (rec: GenerationRecord) => {
    if (!baseUrl || !isTauri()) return;
    const dest = await saveDialog({
      defaultPath: `${rec.profile_name.toLowerCase()}-${rec.id}.wav`,
      filters: [{ name: "WAV Audio", extensions: ["wav"] }],
    });
    if (!dest) return;
    const updated = await saveHistoryAs(baseUrl, rec.id, dest);
    onHistoryChange(history.map((h) => (h.id === rec.id ? updated : h)));
    void notify(notificationsEnabled, t("toast.title"), t("toast.saved"));
  };

  const handleReveal = async (rec: GenerationRecord) => {
    await revealInExplorer(rec.saved_path || rec.file_path);
  };

  const handleDelete = async (rec: GenerationRecord) => {
    if (!baseUrl) return;
    await deleteHistoryRecord(baseUrl, rec.id);
    onHistoryChange(history.filter((h) => h.id !== rec.id));
    void notify(notificationsEnabled, t("toast.title"), t("toast.deletedAudio"));
  };

  if (subView === "exported") {
    const items = history.filter(rec => [rec.profile_name, rec.text, rec.language].some(value => value.toLowerCase().includes(historyQuery.trim().toLowerCase())));
    return (
      <div className="flex-1 min-h-0 flex flex-col">
        <GlassCard translucent className="flex-1 min-h-0 p-3 sm:p-4 flex flex-col gap-3 overflow-hidden">
          <div className="flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => setSubView("editor")}
                className="inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium hover:border-purple-400/50 transition-colors"
                style={{
                  backgroundColor: "var(--bg-elevated)",
                  borderColor: "var(--border-glass)",
                }}
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                {t("synthesize.back")}
              </button>
              <h1 className="text-base font-semibold">
                {t("synthesize.historyTitle")} ({history.length})
              </h1>
            </div>
          </div>

          {exportedPreviewUrl && (
            <ChunkedAudioPlayer
              chunks={[]}
              singleUrl={exportedPreviewUrl}
              autoPlayNonce={exportedPlayNonce}
            />
          )}

          <label className="flex items-center gap-2 rounded-xl border px-3 py-2 text-xs" style={{borderColor:"var(--border-glass)",backgroundColor:"var(--bg-input)"}}>
            <Search aria-hidden="true" className="h-4 w-4 text-cyan-400"/>
            <input aria-label={t("synthesize.searchHistory")} value={historyQuery} onChange={event=>setHistoryQuery(event.target.value)} placeholder={t("synthesize.searchHistory")} className="w-full min-w-0 bg-transparent outline-none"/>
          </label>
          <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-2" aria-live="polite">
            {items.length === 0 ? (
              <div
                className="flex-1 flex items-center justify-center text-xs rounded-2xl border p-6"
                style={{
                  borderColor: "var(--border-glass)",
                  backgroundColor: "var(--bg-input)",
                  color: "var(--text-muted)",
                }}
              >
                {history.length ? t("synthesize.noSearchResults") : t("synthesize.emptyHistory")}
              </div>
            ) : (
              items.map((rec) => {
                const url = `${baseUrl}/api/tts/history/${rec.id}/audio`;
                return (
                  <div
                    key={rec.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-3 py-3"
                    style={{
                      backgroundColor: "var(--bg-input)",
                      borderColor: "var(--border-glass)",
                    }}
                  >
                    <div className="flex-1 min-w-0 basis-40">
                      <div className="flex items-center gap-2 text-xs">
                        <span className="font-semibold text-purple-300">{rec.profile_name}</span>
                        <span className="font-mono text-[10px]" style={{ color: "var(--text-muted)" }}>
                          {rec.duration_s.toFixed(2)} s · {rec.language.toUpperCase()} · RTF {rec.rtf.toFixed(2)}
                        </span>
                        {rec.saved_path && (
                          <span className="rounded-full px-2 py-0.5 text-[10px] bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                            {t("synthesize.savedAt")}
                          </span>
                        )}
                      </div>
                      <p className="text-xs break-words mt-1.5" style={{ color: "var(--text-secondary)" }}>
                        {rec.text}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 [&_button:disabled]:opacity-40">
                      <button
                        type="button"
                        onClick={() => {
                          setExportedPreviewUrl(url);
                          setExportedPlayNonce((n) => n + 1);
                          void notify(notificationsEnabled, t("toast.title"), t("toast.playing"));
                        }}
                        className="inline-flex items-center gap-1 rounded-xl border px-2.5 py-1 text-xs hover:border-cyan-400/50"
                        style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-elevated)" }}
                      >
                        <Play className="w-3 h-3" />
                        {t("synthesize.play")}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSaveAs(rec)}
                        className="inline-flex items-center gap-1 rounded-xl border px-2.5 py-1 text-xs hover:border-emerald-400/50"
                        style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-elevated)" }}
                      >
                        <Save className="w-3 h-3" />
                        {t("synthesize.saveAs")}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleReveal(rec)}
                        className="inline-flex items-center gap-1 rounded-xl border px-2.5 py-1 text-xs hover:border-purple-400/50"
                        style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-elevated)" }}
                      >
                        <FolderOpen className="w-3 h-3" />
                        {t("synthesize.reveal")}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(rec)}
                        title={t("synthesize.delete")}
                        className="p-1.5 rounded-xl border hover:border-rose-500/50 text-rose-300"
                        style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-elevated)" }}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </GlassCard>
      </div>
    );
  }

  return (
    <div className="synth-studio flex-1 min-h-0 flex flex-col gap-2.5">
      <GlassCard translucent className="synth-shell flex-1 min-h-0 p-3 flex flex-col gap-2">
        <div className="synth-controls flex flex-wrap items-center gap-1.5 shrink-0 min-w-0 pl-1">
            {/* Model and language lead; profile and Custom stay on the right. */}
            <div className="synth-model relative shrink-0" ref={menuRef}>
              <button
                type="button"
                onClick={() => setMenuOpen((v) => !v)}
                title={selectorLabel}
                className="w-[160px] inline-flex items-center justify-between gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-mono border transition-colors hover:brightness-110"
                style={{
                  backgroundColor: "var(--bg-input)",
                  borderColor: isEndpointMode
                    ? "rgba(16,185,129,0.45)"
                    : "var(--border-glass)",
                  color: isEndpointMode ? "#34d399" : "var(--text-primary)",
                }}
              >
                <span className="truncate">{selectorLabel}</span>
                <ChevronDown
                  className={clsx("w-3.5 h-3.5 shrink-0 transition-transform", menuOpen && "rotate-180")}
                />
              </button>

              {menuOpen &&
                menuPos &&
                createPortal(
                  <div
                    ref={dropdownRef}
                    className="fixed z-[9999] max-h-[320px] overflow-y-auto rounded-2xl border p-1.5 shadow-2xl backdrop-blur-xl flex flex-col gap-0.5"
                    style={{
                      top: menuPos.top,
                      left: menuPos.left,
                      width: menuPos.width,
                      backgroundColor: "var(--bg-elevated)",
                      borderColor: "var(--border-glass)",
                    }}
                  >
                  <label className="flex items-center gap-2 rounded-lg px-2 py-1.5" style={{backgroundColor:"var(--bg-input)"}}>
                    <Search aria-hidden="true" className="h-3.5 w-3.5 opacity-60"/>
                    <input autoFocus aria-label={t("synthesize.searchModel")} placeholder={t("synthesize.searchModel")} className="min-w-0 w-full bg-transparent text-xs outline-none" value={modelQuery} onChange={e=>setModelQuery(e.target.value)} onKeyDown={e=>{if(e.key==="Escape")setMenuOpen(false);}}/>
                  </label>
                  <span
                    className="px-2.5 pt-1 pb-0.5 text-[10px] font-mono uppercase tracking-wider"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {t("models.local")}
                  </span>

                  {shownLocalOptions.length > 0 ? (
                    shownLocalOptions.map((m) => {
                      const active = !isEndpointMode && m.id === activeLocal?.id;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => selectLocalModel(m.id)}
                          className={clsx(
                            "w-full text-left rounded-xl px-2.5 py-1.5 text-xs flex items-center justify-between gap-2 hover:bg-white/10",
                            active && "bg-purple-500/15 text-purple-200"
                          )}
                        >
                          <div className="min-w-0">
                            <div className="font-medium truncate">{m.name}</div>
                            <div className="text-[10px] font-mono opacity-65 truncate">
                              {m.subtitle}
                            </div>
                          </div>
                          {active && <Check className="w-3.5 h-3.5 shrink-0 text-purple-400" />}
                        </button>
                      );
                    })
                  ) : (
                    <div
                      className="px-2.5 py-1.5 text-[11px]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {filterModels ? t("synthesize.noSearchResults") : t("models.noLocalInstalled")}
                    </div>
                  )}

                  <div className="my-1 h-px bg-white/10" />

                  <span
                    className="px-2.5 pt-0.5 pb-0.5 text-[10px] font-mono uppercase tracking-wider"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {t("models.externalGroup")}
                  </span>

                  {shownEndpoints.length > 0 ? (
                    shownEndpoints.map((ep) => {
                      const active = isEndpointMode && ep.id === settings.active_tts_endpoint_id;
                      return (
                        <button
                          key={ep.id}
                          type="button"
                          onClick={() => selectEndpoint(ep.id)}
                          className={clsx(
                            "w-full text-left rounded-xl px-2.5 py-1.5 text-xs flex items-center justify-between gap-2 hover:bg-white/10",
                            active && "bg-emerald-500/15 text-emerald-300"
                          )}
                        >
                          <div className="min-w-0">
                            <div className="font-medium truncate">{ep.name}</div>
                            <div className="text-[10px] font-mono opacity-70 truncate">
                              {endpointProviderSubtitle(ep)}
                            </div>
                          </div>
                          {active && <Check className="w-3.5 h-3.5 shrink-0 text-emerald-400" />}
                        </button>
                      );
                    })
                  ) : (
                      <div
                        className="px-2.5 py-1.5 text-[11px]"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {filterModels ? t("synthesize.noSearchResults") : t("models.noExternalConfigured")}
                      </div>
                    )}
                  </div>,
                  document.body
                )}
            </div>

            <div className="synth-language relative shrink-0" ref={langMenuRef}>
              <button
                type="button"
                onClick={() => setLangMenuOpen((o) => !o)}
                disabled={availableLanguages.length === 0 && !isEndpointMode}
                className="rounded-xl border px-2.5 py-1.5 text-xs outline-none flex items-center gap-1 min-w-[5.5rem] max-w-[130px]"
                style={{
                  backgroundColor: "var(--bg-input)",
                  borderColor: "var(--border-glass)",
                  color: "var(--text-primary)",
                }}
              >
                <span className="truncate">
                  {availableLanguages.length === 0 && !isEndpointMode
                    ? t("synthesize.noLanguagesReady")
                    : language}
                </span>
                <ChevronDown className="w-3.5 h-3.5 opacity-60 shrink-0" />
              </button>
              {langMenuOpen &&
                langMenuPos &&
                createPortal(
                  <div
                    ref={langDropdownRef}
                    className="fixed z-[9999] max-h-56 overflow-y-auto rounded-xl border p-1 shadow-2xl backdrop-blur-xl"
                    style={{
                      top: langMenuPos.top,
                      left: langMenuPos.left,
                      width: langMenuPos.width,
                      backgroundColor: "var(--bg-elevated)",
                      borderColor: "var(--border-glass)",
                    }}
                  >
                  <label className="flex items-center gap-2 rounded-lg px-2 py-1.5" style={{backgroundColor:"var(--bg-input)"}}>
                    <Search aria-hidden="true" className="h-3.5 w-3.5 opacity-60"/>
                    <input autoFocus aria-label={t("synthesize.searchLanguage")} placeholder={t("synthesize.searchLanguage")} className="min-w-0 w-full bg-transparent text-xs outline-none" value={languageQuery} onChange={e=>setLanguageQuery(e.target.value)} onKeyDown={e=>{if(e.key==="Escape")setLangMenuOpen(false);}}/>
                  </label>
                  {languageQuery.trim() && !availableLanguages.some(l=>l.toLocaleLowerCase().includes(languageQuery.trim().toLocaleLowerCase())) && <p className="px-2 py-1 text-xs opacity-65">{t("synthesize.noSearchResults")}</p>}
                  {availableLanguages.filter(l=>l.toLocaleLowerCase().includes(languageQuery.trim().toLocaleLowerCase())).map((l) => {
                    const code =
                      l === SYNTH_LANGUAGE_AUTO
                        ? "auto"
                        : LABEL_TO_CODE[l] || l.toLowerCase().slice(0, 2);
                    return (
                      <div
                        key={l}
                        className={clsx(
                          "flex items-center gap-1 rounded-lg px-1.5 py-1 text-xs",
                          language === l && "bg-white/10",
                        )}
                      >
                        <button
                          type="button"
                          className="min-w-0 flex-1 break-words text-left px-1 py-0.5 hover:opacity-90"
                          style={{ color: "var(--text-primary)" }}
                          onClick={() => {
                            setLanguage(l);
                            setLangMenuOpen(false);
                          }}
                        >
                          {l}
                        </button>
                        {showLangTrash &&
                          l !== SYNTH_LANGUAGE_AUTO &&
                          l !== "All Languages" && (
                          <button
                            type="button"
                            title={t("synthesize.removeLanguage")}
                            disabled={langBusy}
                            className="p-1 rounded-md text-rose-300/80 hover:bg-rose-500/15 hover:text-rose-200 disabled:opacity-40"
                            onClick={(e) => {
                              e.stopPropagation();
                              void removeReadyLanguage(code);
                            }}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                  {!isEndpointMode &&
                    availableLanguages.length === 0 &&
                    onOpenModels && (
                      <button
                        type="button"
                        className="w-full text-left rounded-lg px-2.5 py-1.5 text-xs hover:bg-white/10"
                        style={{ color: "var(--text-primary)" }}
                        onClick={() => {
                          setLangMenuOpen(false);
                          onOpenModels();
                        }}
                      >
                        {t("synthesize.installInModels")}
                      </button>
                    )}
                  </div>,
                  document.body
                )}
            </div>

          <div className="synth-voice-group flex min-w-0 grow basis-48 flex-wrap items-center justify-end gap-1.5">
            {isEndpointMode ? (
              activeEp && (
                <span
                  className="rounded-xl border px-2.5 py-1.5 text-xs font-mono truncate max-w-[10rem]"
                  style={{
                    backgroundColor: "var(--bg-input)",
                    borderColor: "var(--border-glass)",
                    color: "var(--text-secondary)",
                  }}
                >
                  {activeEp.voice || activeEp.model || t("synthesize.endpointActive")}
                </span>
              )
            ) : usesCloneProfiles || usesVoiceDesignProfiles ? (
              <>
                {profileAdaptChip === "ready" && (
                  <span
                    className="synth-ready whitespace-nowrap shrink-0 rounded-full border border-emerald-400/45 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-200"
                    title={t("synthesize.profileReady")}
                  >
                    {t("synthesize.profileReady")}
                  </span>
                )}
                {profileAdaptChip === "will_adapt" && (
                  <span
                    className="whitespace-nowrap shrink-0 rounded-full border border-amber-400/45 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-200"
                    title={t("synthesize.profileWillAdapt")}
                  >
                    {t("synthesize.profileWillAdapt")}
                  </span>
                )}
                <select
                  value={selectedProfile?.id || ""}
                  onChange={(e) => onSelectProfileId(e.target.value)}
                  className="synth-voice min-w-0 max-w-[11rem] truncate rounded-xl border px-2 py-1.5 text-xs font-medium outline-none"
                  style={{
                    backgroundColor: "var(--bg-input)",
                    borderColor: "var(--border-glass)",
                    color: "var(--text-primary)",
                  }}
                >
                  {visibleProfiles.length === 0 ? (
                    <option value="">{t("synthesize.noProfiles")}</option>
                  ) : (
                    visibleProfiles.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))
                  )}
                </select>
                {(usesVoiceDesignProfiles || (modelFamily === "qwen" && !isXyzIoquendoModel)) && (
                  <button
                    type="button"
                    onClick={() => setVoiceDesignOpen(true)}
                    title={t("voiceDesign.title")}
                    className="synth-custom whitespace-nowrap shrink-0 inline-flex items-center gap-1 rounded-xl border border-purple-400/45 bg-purple-500/15 px-2.5 py-1.5 text-xs font-medium text-purple-200 hover:bg-purple-500/25"
                  >
                    <Sparkles className="w-3 h-3" />
                    {t("profiles.voiceDesignBtn")}
                  </button>
                )}
              </>
            ) : (
              <>
                {profileAdaptChip === "no_cloning" && (
                  <span
                    className="whitespace-nowrap shrink-0 rounded-full border border-white/15 bg-white/5 px-2 py-0.5 text-[10px] font-medium"
                    style={{ color: "var(--text-secondary)" }}
                    title={t("synthesize.profileNoCloning")}
                  >
                    {t("synthesize.profileNoCloning")}
                  </span>
                )}
                <select
                  value={selectedBuiltinVoice}
                  onChange={(e) => setSelectedBuiltinVoice(e.target.value)}
                  className="synth-voice min-w-0 max-w-[11rem] truncate rounded-xl border px-2.5 py-1.5 text-xs font-medium outline-none"
                  style={{
                    backgroundColor: "var(--bg-input)",
                    borderColor: "var(--border-glass)",
                    color: "var(--text-primary)",
                  }}
                >
                  <option value="">{t("synthesize.builtinVoices")} (Auto)</option>
                  {builtinVoices.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </select>
                {(!activeLocal?.runtime_supported ||
                  (availableLanguages.length === 0 ||
                    (availableLanguages.length === 1 &&
                      availableLanguages[0] === SYNTH_LANGUAGE_AUTO))) &&
                  onOpenModels && (
                    <button
                      type="button"
                      onClick={onOpenModels}
                      className="shrink-0 rounded-xl border px-2.5 py-1.5 text-xs font-medium hover:bg-white/10"
                      style={{
                        borderColor: "var(--border-glass)",
                        color: "var(--text-primary)",
                      }}
                    >
                      {t("synthesize.installInModels")}
                    </button>
                  )}
              </>
            )}
          </div>
        </div>

        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={t("synthesize.inputPlaceholder")}
          className="flex-1 min-h-[120px] w-full rounded-2xl border p-3.5 text-sm outline-none resize-none"
          style={{
            backgroundColor: "var(--bg-input)",
            borderColor: "var(--border-glass)",
            color: "var(--text-primary)",
          }}
        />

        {pendingForceMode && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/40 bg-amber-500/10 px-3 py-2 text-xs shrink-0">
            <div className="flex items-center gap-2 text-amber-200">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{t("synthesize.confirmCaptions")}</span>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => runSynth(pendingForceMode, true)}
                className="rounded-lg px-2.5 py-1 bg-amber-500/25 border border-amber-400/50 font-medium"
              >
                {t("synthesize.stopCaptionsAndRun")}
              </button>
              <button
                type="button"
                onClick={() => setPendingForceMode(null)}
                className="rounded-lg px-2.5 py-1 border border-white/15"
              >
                {t("synthesize.cancel")}
              </button>
            </div>
          </div>
        )}

        {usesVoiceDesignProfiles && !selectedProfile && (
          <div className="shrink-0 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200 flex items-center justify-between gap-2">
            <span>{t("synthesize.voiceDesignRequiredHint")}</span>
            <button
              type="button"
              onClick={() => setVoiceDesignOpen(true)}
              className="shrink-0 rounded-lg border border-amber-400/40 px-2.5 py-1 text-[11px] font-medium hover:bg-amber-500/20"
            >
              {t("synthesize.voiceDesignConfigureCta")}
            </button>
          </div>
        )}

        {usesCloneProfiles && !selectedProfile && text.trim() && (
          <div className="shrink-0 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200 flex items-center justify-between gap-2">
            <span>{t("synthesize.profileRequiredHint")}</span>
            {onOpenProfiles && (
              <button
                type="button"
                onClick={onOpenProfiles}
                className="shrink-0 rounded-lg border border-amber-400/40 px-2.5 py-1 text-[11px] font-medium hover:bg-amber-500/20"
              >
                {t("synthesize.createProfileCta")}
              </button>
            )}
          </div>
        )}

        {error && (
          <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300 shrink-0">
            {error}
          </div>
        )}

        {/* Single shared status/player slot: shows loading bar until first audio chunk is ready, then swaps in ChunkedAudioPlayer */}
        {(() => {
          const hasReadyChunk = playChunks.some((c) => Boolean(c.audioUrl));
          if (busyMode && !hasReadyChunk) {
            return (
              <div className="flex flex-col gap-1 shrink-0 py-1">
                <div className="h-1.5 w-full rounded-full overflow-hidden bg-white/10">
                  <div className="h-full w-2/3 rounded-full bg-gradient-to-r from-purple-500 via-cyan-400 to-purple-500 animate-pulse" />
                </div>
                <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                  {t("synthesize.generating")}
                </span>
              </div>
            );
          }
          if (playChunks.length > 0 && hasReadyChunk) {
            return (
              <ChunkedAudioPlayer
                ref={playerRef}
                chunks={playChunks}
                isGenerating={isGeneratingSession}
                autoPlayNonce={autoPlayNonce}
                playbackGeneration={playbackGeneration}
                onPlaybackChange={onPlaybackStateChange}
              />
            );
          }
          return null;
        })()}

        {prefetchWarning && (
          <p className="text-xs text-amber-300 shrink-0">
            {prefetchWarning}
          </p>
        )}

        <div className="synth-actions flex flex-wrap items-center justify-between gap-3 shrink-0 pt-0.5">
          <div className="synth-actions-play flex items-center gap-2">
            {busyMode === "play" || isGeneratingSession ? (
              <BorderBeamButton
                variant="rose"
                onClick={() => {
                  synthTokenRef.current++;
                  prefetchAbortRef.current?.abort();
                  playerRef.current?.pause();
                  setBusyMode(null);
                  setIsGeneratingSession(false);
                  setPrefetchWarning(null);
                  beginNewPlaybackGeneration();
                  if (baseUrl) {
                    void cancelTtsSynthesis(baseUrl);
                  }
                }}
              >
                <Loader2 className="w-4 h-4 animate-spin" />
                {t("synthesize.stop")}
              </BorderBeamButton>
            ) : usesVoiceDesignProfiles && !selectedProfile ? null : (
              <BorderBeamButton
                disabled={!canSynthesize}
                onClick={() => runSynth("play")}
              >
                <Play className="w-4 h-4" />
                {t("synthesize.play")}
              </BorderBeamButton>
            )}

            {!(usesVoiceDesignProfiles && !selectedProfile) && (
            <BorderBeamButton
              variant="emerald"
              disabled={!canSynthesize}
              onClick={() => runSynth("wav")}
            >
              {busyMode === "wav" ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Save className="w-4 h-4" />
              )}
              {t("synthesize.save")}
            </BorderBeamButton>
            )}
          </div>

          <button
            type="button"
            disabled={(!text.length && playChunks.length === 0) || !!busyMode}
            onClick={() => {
              synthTokenRef.current++;
              prefetchAbortRef.current?.abort();
              playerRef.current?.pause();
              setText("");
              setPlayChunks([]);
              setIsGeneratingSession(false);
              setPrefetchWarning(null);
              sessionIdRef.current = null;
              sessionSigRef.current = "";
              beginNewPlaybackGeneration();
              if (baseUrl) {
                void cancelTtsSynthesis(baseUrl);
                void clearPlaySession(baseUrl);
              }
            }}
            className="synth-erase ml-auto mr-2 inline-flex items-center gap-1.5 rounded-full border px-3.5 py-2 text-sm font-medium transition-colors disabled:opacity-40 hover:border-rose-400/50"
            style={{
              backgroundColor: "var(--bg-surface-strong)",
              borderColor: "var(--border-glass)",
              color: "var(--text-secondary)",
            }}
          >
            <Eraser className="w-4 h-4" />
            {t("synthesize.erase")}
          </button>

        </div>
      </GlassCard>

      <button
        type="button"
        onClick={() => setSubView("exported")}
        className="w-full text-left group shrink-0"
      >
        <GlassCard className="px-4 py-2.5 flex items-center justify-between gap-3 group-hover:border-cyan-400/50">
          <div className="flex items-center gap-2.5">
            <FolderArchive className="w-4 h-4 text-cyan-400 shrink-0" />
            <span className="text-sm font-medium">{t("synthesize.openExported")}</span>
            <span
              className="rounded-full px-2 py-0.5 text-[11px] font-mono border"
              style={{
                borderColor: "var(--border-glass)",
                backgroundColor: "var(--bg-elevated)",
                color: "var(--text-secondary)",
              }}
            >
              {history.length}
            </span>
          </div>
          <ChevronRight
            className="w-4 h-4 transition-transform group-hover:translate-x-0.5"
            style={{ color: "var(--text-secondary)" }}
          />
        </GlassCard>
      </button>

      <VoiceDesignModal
        open={voiceDesignOpen}
        baseUrl={baseUrl}
        defaultLanguage={language}
        onClose={() => setVoiceDesignOpen(false)}
        onOpenModels={onOpenModels}
        onSaved={(created) => {
          if (onProfilesChange) {
            onProfilesChange([...profiles, created]);
          }
          onSelectProfileId(created.id);
        }}
      />
    </div>
  );
};
