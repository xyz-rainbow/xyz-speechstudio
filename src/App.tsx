import { Component, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { AsciiAmbientPool } from "./components/AsciiAmbientPool";
import type { ChunkedAudioPlayerHandle, PlaybackIslandState } from "./components/ChunkedAudioPlayer";
import { CloseConfirmModal } from "./components/CloseConfirmModal";
import { FloatingCallIsland, type CallIslandState } from "./components/FloatingCallIsland";
import { FloatingPlaybackIsland } from "./components/FloatingPlaybackIsland";
import { LiveView } from "./components/LiveView";
import { ModelsView } from "./components/ModelsView";
import { PersonaView } from "./components/PersonaView";
import { ProfilesView } from "./components/ProfilesView";
import { SettingsView } from "./components/SettingsView";
import { Sidebar } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";
import { PlannedWorkspaceView } from "./components/PlannedWorkspaceView";
import { ReaderWorkspace } from "./components/reader/ReaderWorkspace";
import { TranscriberWorkspace } from "./components/TranscriberWorkspace";
import { isPlannedWorkspace, resolveWorkspaceDestination, type TranscriberMode } from "./lib/workspaceNavigation";
import { TtsStudioView } from "./components/TtsStudioView";
import { UpdatesView } from "./components/UpdateBadge";
import { I18nProvider, useI18n } from "./i18n";
import {
  ejectWorkerGroup,
  ejectWorker,
  unloadLlm,
  fetchHistory,
  fetchModelsCatalog,
  fetchPendingToasts,
  fetchProfiles,
  fetchSettings,
  fetchWorkers,
  getBackendInfo,
  getVramStatus,
  hideMainWindow,
  hideOverlayWindow,
  isTauri,
  notify,
  quitApp,
  saveSettings,
  sendWindowsToast,
  setCaptionsLock,
  stopLiveCaptions,
  updateTrayMenu,
} from "./services/api";
import type {
  AppSettings,
  BackendInfo,
  CatalogModelEntry,
  GenerationRecord,
  ModelKind,
  VoiceProfile,
  VramStatus,
  WorkersSnapshot,
} from "./types";
import type { AppTabId } from "./types/persona";

const DEFAULT_SETTINGS: AppSettings = {
  language: "en",
  theme: "dark",
  accent: "cyber",
  ascii_fx_enabled: true,
  ascii_fx_opacity: 0.13,
  sidebar_collapsed: false,
  models_dir: "",
  outputs_dir: "",
  tts_device: "gpu",
  stt_device: "gpu",
  tts_source: "local",
  stt_source: "local",
  active_tts_model: "qwen3-1.7b-base-Q8_0",
  active_stt_model: "faster-whisper-base",
  active_tts_endpoint_id: "",
  active_stt_endpoint_id: "",
  captions_max_history: 20,
  notifications_enabled: true,
  api_endpoint_enabled: false,
  api_fixed_port: 0,
  api_bind_host: "127.0.0.1",
  api_bearer_token: "",
  read_hotkey: "",
  close_behavior: "ask",
  tts_chunk_enabled: true,
  tts_chunk_max_chars: 300,
  external_endpoints: [],
  capabilities_v1: true,
  installed_languages: {},
};

function MainStudio() {
  const { t, setLang } = useI18n();
  const [activeTab, setActiveTab] = useState<AppTabId>("synthesize");
  const [transcriberMode, setTranscriberMode] = useState<TranscriberMode>("files");
  const navigateWorkspace = useCallback((tab: AppTabId | "subtitles") => {
    const destination = resolveWorkspaceDestination(tab);
    if (destination.transcriberMode) setTranscriberMode(destination.transcriberMode);
    setActiveTab(destination.tab);
  }, []);
  const [modelsRequestedTab, setModelsRequestedTab] = useState<{ kind: ModelKind; seq: number } | null>(null);
  const openModelsKind = useCallback((kind: ModelKind = "tts") => {
    setModelsRequestedTab({ kind, seq: Date.now() });
    setActiveTab("models");
  }, []);
  const [personaPublishSeed, setPersonaPublishSeed] = useState<VoiceProfile | null>(null);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [resolvedModelsDir, setResolvedModelsDir] = useState("data/models");
  const [resolvedOutputsDir, setResolvedOutputsDir] = useState("data/outputs");
  const [profiles, setProfiles] = useState<VoiceProfile[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState("");
  const [transcriptDraft, setTranscriptDraft] = useState<{ text: string; nonce: number } | null>(null);
  const [readerSeed, setReaderSeed] = useState<{ text: string; title: string; source: "transcriber" | "synthesize"; nonce: number } | null>(null);
  const clearReaderSeed = useCallback(() => setReaderSeed(null), []);
  const [closePromptOpen, setClosePromptOpen] = useState(false);
  const [history, setHistory] = useState<GenerationRecord[]>([]);
  const [vram, setVram] = useState<VramStatus>({
    available: false,
    gpu: "Detecting...",
    total_mib: 0,
    used_mib: 0,
    free_mib: 0,
  });
  const [backend, setBackend] = useState<BackendInfo>({
    running: false,
    starting: isTauri(),
    error: null,
    port: 0,
    pid: 0,
    base_url: "",
    live_captions_supported: false,
    read_selection_supported: false,
  });
  const [workers, setWorkers] = useState<WorkersSnapshot | null>(null);
  const [catalog, setCatalog] = useState<CatalogModelEntry[]>([]);
  const [startupError, setStartupError] = useState("");
  const [starting, setStarting] = useState(false);
  const retrying = useRef(false);
  const [catalogError, setCatalogError] = useState(false);
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const retryBackend = useCallback(async () => {
    if (retrying.current) return;
    retrying.current = true;
    setStarting(true);
    setStartupError("");
    try {
      const info = await invoke<BackendInfo>("retry_backend_start");
      setBackend(info);
    } catch (error) {
      setStartupError(String(error));
    } finally {
      retrying.current = false;
      setStarting(false);
    }
  }, []);

  useEffect(() => {
    setCatalogError(false);
    if (!backend.running || !backend.base_url) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const loadCatalog = async (attempt: number) => {
      try {
        const response = await fetchModelsCatalog(backend.base_url);
        if (!cancelled) setCatalog(response.models);
      } catch {
        if (cancelled) return;
        if (attempt < 3) {
          timer = setTimeout(() => void loadCatalog(attempt + 1), 1000 * 2 ** attempt);
        } else {
          setCatalogError(true);
        }
      }
    };
    void loadCatalog(0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [backend.running, backend.base_url, backend.pid, catalogAttempt]);
  const ttsPlayerRef = useRef<ChunkedAudioPlayerHandle | null>(null);
  const liveHangUpRef = useRef<(() => Promise<void>) | null>(null);
  const liveMuteToggleRef = useRef<(() => void) | null>(null);
  const [callIslandState, setCallIslandState] = useState<CallIslandState>({
    active: false,
    contactName: "",
    timerLabel: "00:00",
    muted: false,
    status: "closed",
  });
  const [islandState, setIslandState] = useState<PlaybackIslandState>({
    active: false,
    isPlaying: false,
    isGenerating: false,
    progressPct: 0,
    timeLabel: "0:00 / 0:00",
    chunkLabel: "",
  });

  useEffect(() => {
    document.body.classList.remove("app-overlay");
    document.body.classList.add("app-main");
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", settings.theme);
    document.documentElement.setAttribute("data-accent", settings.accent);
    setLang(settings.language);
  }, [settings.theme, settings.accent, settings.language, setLang]);

  const hydratedBaseUrlRef = useRef("");
  const lastVramSigRef = useRef("");
  const lastWorkersSigRef = useRef("");

  const hydrateForBackend = useCallback(async (baseUrl: string) => {
    try {
      const [s, profs, hist] = await Promise.all([
        fetchSettings(baseUrl),
        fetchProfiles(baseUrl),
        fetchHistory(baseUrl),
      ]);
      hydratedBaseUrlRef.current = baseUrl;
      setSettings(s.settings);
      setResolvedModelsDir(s.resolved_models_dir);
      setResolvedOutputsDir(s.resolved_outputs_dir);
      setProfiles(profs);
      if (profs.length > 0 && !profs.some((p) => p.id === "mario")) {
        setSelectedProfileId(profs[0].id);
      }
      setHistory(hist);
    } catch {
      // retry on next poll tick if backend is still warming up
    }
  }, []);

  const refreshSystem = useCallback(async (options?: { forceCatalog?: boolean; ignoreHidden?: boolean }) => {
    if (retrying.current) return;
    if (!options?.ignoreHidden && typeof document !== "undefined" && document.visibilityState === "hidden") {
      return;
    }
    try {
      const [v, b] = await Promise.all([getVramStatus(), getBackendInfo()]);
      const vSig = `${v.available}|${v.gpu}|${v.total_mib}|${v.used_mib}|${v.free_mib}`;
      if (vSig !== lastVramSigRef.current) {
        lastVramSigRef.current = vSig;
        setVram(v);
      }
      setBackend((prev) =>
        prev.running === b.running &&
        prev.starting === b.starting &&
        prev.error === b.error &&
        prev.port === b.port &&
        prev.pid === b.pid &&
        prev.base_url === b.base_url &&
        prev.live_captions_supported === b.live_captions_supported &&
        prev.read_selection_supported === b.read_selection_supported
          ? prev
          : b
      );
      if (b.running && b.base_url) {
        if (hydratedBaseUrlRef.current !== b.base_url) {
          void hydrateForBackend(b.base_url);
        }
        const [w, catalogRes, pending] = await Promise.all([
          fetchWorkers(b.base_url).catch(() => null),
          options?.forceCatalog ? fetchModelsCatalog(b.base_url).catch(() => null) : Promise.resolve(null),
          fetchPendingToasts(b.base_url).catch(() => []),
        ]);
        if (w) {
          const wSig = JSON.stringify(w);
          if (wSig !== lastWorkersSigRef.current) {
            lastWorkersSigRef.current = wSig;
            setWorkers(w);
          }
        }
        if (catalogRes) setCatalog(catalogRes.models);
        for (const item of pending) {
          await sendWindowsToast(
            item.title,
            item.message,
            item.progress == null ? undefined : item.progress
          ).catch(() => {});
        }
      }
    } catch {
      // ignore transient startup polling errors
    }
  }, [hydrateForBackend]);

  useEffect(() => {
    let alive = true;
    const init = async () => {
      const b = await getBackendInfo();
      if (!alive) return;
      setBackend(b);
      if (b.running && b.base_url && hydratedBaseUrlRef.current !== b.base_url) {
        await hydrateForBackend(b.base_url);
        if (!alive) return;
      }
      await refreshSystem({ ignoreHidden: true });
    };
    void init().catch((error) => { if (alive) setStartupError(String(error)); });
    const timer = setInterval(() => {
      void refreshSystem();
    }, 2500);
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void refreshSystem({ ignoreHidden: true });
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [hydrateForBackend, refreshSystem]);

  const handleSaveSettings = async (next: AppSettings) => {
    setSettings(next);
    if (backend.running && backend.base_url) {
      const res = await saveSettings(backend.base_url, next);
      setSettings(res.settings);
      setResolvedModelsDir(res.resolved_models_dir);
      setResolvedOutputsDir(res.resolved_outputs_dir);
    }
  };

  const [incomingSpeak, setIncomingSpeak] = useState<{ text: string; nonce: number } | null>(
    null
  );
  const freeingVramLock = useRef(false);
  const [freeingVram, setFreeingVram] = useState(false);
  const freeVramDisabled = !backend.running || !backend.base_url || callIslandState.active || islandState.isGenerating;
  const handleFreeAllVram = async () => {
    if (freeVramDisabled || freeingVramLock.current) return;
    freeingVramLock.current = true;
    setFreeingVram(true);
    const base = backend.base_url;
    try {
      await Promise.allSettled([
        ejectWorkerGroup(base, "tts"),
        ejectWorkerGroup(base, "stt"),
        ejectWorker(base, "speech_cpp"),
        unloadLlm(base, {}),
      ]);
      await refreshSystem({ forceCatalog: true, ignoreHidden: true });
    } finally {
      freeingVramLock.current = false;
      setFreeingVram(false);
    }
  };
   const baseUrlRef = useRef("");
  baseUrlRef.current = backend.base_url;
  const notificationsRef = useRef(true);
  notificationsRef.current = settings.notifications_enabled;
  const tRef = useRef(t);
  tRef.current = t;

  const performQuit = useCallback(async () => {
    if (liveHangUpRef.current) {
      await liveHangUpRef.current().catch(() => {});
    }
    await quitApp();
  }, []);

  // Windows: UI Automation. Linux: primary selection only, never the clipboard.
  const lastHotkeyToastAt = useRef(0);
  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    listen<{ text?: string; code?: string } | string | null>("read-selection", (ev) => {
      const payload = ev.payload;
      let code = "empty";
      let text = "";
      if (typeof payload === "string") {
        text = payload;
        code = payload.trim() ? "text" : "empty";
      } else if (payload && typeof payload === "object") {
        text = payload.text ?? "";
        code = payload.code ?? (text.trim() ? "text" : "empty");
      }
      const toastOnce = (message: string) => {
        const now = Date.now();
        if (now - lastHotkeyToastAt.current < 2000) return;
        lastHotkeyToastAt.current = now;
        void notify(notificationsRef.current, tRef.current("toast.title"), message);
      };
      if (code === "unavailable") {
        toastOnce(tRef.current("hotkey.selectionTools"));
        return;
      }
      if (code === "unsupported") {
        toastOnce(tRef.current("settings.hotkeyUnsupported"));
        return;
      }
      if (code === "empty" || !text.trim()) {
        toastOnce(tRef.current("hotkey.noSelection"));
        return;
      }
      setActiveTab("synthesize");
      setIncomingSpeak((prev) => ({ text, nonce: (prev?.nonce ?? 0) + 1 }));
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // Window close confirmation popup / saved close behavior
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    listen("close-requested", () => {
      const behavior = settingsRef.current.close_behavior;
      if (behavior === "minimize") {
        void hideMainWindow();
      } else if (behavior === "quit") {
        void performQuit();
      } else {
        setClosePromptOpen(true);
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [performQuit]);

  // Tray menu actions.
  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    listen<string>("tray-action", async (ev) => {
      const base = baseUrlRef.current;
      if (ev.payload === "subtitles") {
        navigateWorkspace("subtitles");
      } else if (ev.payload === "stop_subtitles" && base) {
        await stopLiveCaptions().catch(() => {});
        await hideOverlayWindow().catch(() => {});
        await setCaptionsLock(base, false).catch(() => {});
        await ejectWorkerGroup(base, "stt").catch(() => {});
        refreshSystem();
        void notify(settings.notifications_enabled, t("toast.title"), t("toast.captionsOff"));
      } else if (ev.payload === "eject" && base) {
        await ejectWorkerGroup(base, "tts").catch(() => {});
        await ejectWorkerGroup(base, "stt").catch(() => {});
        refreshSystem();
        void notify(settings.notifications_enabled, t("toast.title"), t("toast.ejected"));
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [navigateWorkspace, refreshSystem, settings.notifications_enabled, t]);

  // Keep tray labels localized and in sync with Live Captions state.
  const captionsActive = !!workers?.live_captions_active;
  useEffect(() => {
    updateTrayMenu({
      open: t("tray.open"),
      show_hide: t("tray.showHide"),
      subtitles: t("tray.subtitles"),
      stop_subtitles: t("tray.stopSubtitles"),
      eject: t("tray.eject"),
      exit: t("tray.exit"),
      subtitles_active: captionsActive,
    }).catch(() => {});
  }, [settings.language, captionsActive, t]);

  return (
    <div className="relative w-screen h-screen overflow-hidden flex p-2.5 gap-2.5">
      <FloatingPlaybackIsland
        visible={activeTab !== "synthesize" && !callIslandState.active}
        state={islandState}
        onTogglePlay={() => ttsPlayerRef.current?.togglePlay()}
        onOpenSynthesize={() => setActiveTab("synthesize")}
      />
      <FloatingCallIsland
        visible={activeTab !== "live"}
        state={callIslandState}
        onToggleMute={() => liveMuteToggleRef.current?.()}
        onHangUp={() => void liveHangUpRef.current?.()}
        onReturnToCall={() => setActiveTab("live")}
      />
      <AsciiAmbientPool
        enabled={settings.ascii_fx_enabled}
        opacity={settings.ascii_fx_opacity}
        theme={settings.theme}
        accent={settings.accent}
      />

      <Sidebar
        activeTab={activeTab}
        collapsed={settings.sidebar_collapsed}
        baseUrl={backend.base_url}
        onSelectTab={navigateWorkspace}
        onToggleCollapse={() =>
          handleSaveSettings({ ...settings, sidebar_collapsed: !settings.sidebar_collapsed })
        }
      />

      <div className="relative z-10 flex-1 min-w-0 flex flex-col gap-2.5">
        <TopBar
              freeingVram={freeingVram} freeVramDisabled={freeVramDisabled} onFreeVram={handleFreeAllVram}
          vram={vram}
          ttsDevice={settings.tts_device}
          sttDevice={settings.stt_device}
          ttsSource={settings.tts_source}
          sttSource={settings.stt_source}
          theme={settings.theme}
          onChangeTtsDevice={(d) => handleSaveSettings({ ...settings, tts_device: d })}
          onChangeSttDevice={(d) => handleSaveSettings({ ...settings, stt_device: d })}
          onToggleTheme={() =>
            handleSaveSettings({
              ...settings,
              theme: settings.theme === "dark" ? "light" : "dark",
            })
          }
        />

        <main className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {(() => {
            const backendBusy = starting || backend.starting;
            const backendError = startupError || (!backend.running ? (backend.error ?? "") : "");
            const showBanner = backendBusy
              || (!backend.running && backendError !== "")
              || (backend.running && catalogError);
            if (!showBanner) return null;
            return (
              <div role="alert" className="flex shrink-0 items-center gap-3 p-3 text-sm bg-amber-500/15">
                <span className="min-w-0 break-words">
                  {starting
                    ? (settings.language === "es" ? "Reintentando iniciar el servidor local…" : "Retrying local server startup…")
                    : backend.starting
                      ? (settings.language === "es" ? "Iniciando el servidor local…" : "Starting the local server…")
                      : backend.running
                        ? (settings.language === "es" ? "No se pudo cargar el catálogo." : "Could not load the model catalog.")
                        : (settings.language === "es" ? "Error del servidor local: " : "Local server error: ") + backendError}
                </span>
                {!backendBusy && (
                  <button type="button" className="underline" onClick={() => {
                    if (backend.running) setCatalogAttempt((n) => n + 1);
                    else void retryBackend();
                  }}>
                    {settings.language === "es" ? "Reintentar" : "Retry"}
                  </button>
                )}
              </div>
            );
          })()}
          <div
            className={activeTab === "synthesize" ? "flex-1 min-h-0 flex flex-col" : "hidden"}
            inert={activeTab === "synthesize" ? undefined : true}
            aria-hidden={activeTab !== "synthesize"}
          >
            <TtsStudioView
              baseUrl={backend.base_url}
              catalog={catalog}
              settings={settings}
              onSaveSettings={handleSaveSettings}
              profiles={profiles}
              selectedProfileId={selectedProfileId}
              onSelectProfileId={setSelectedProfileId}
              history={history}
              onHistoryChange={setHistory}
              onAfterGpuAction={refreshSystem}
              incomingSpeak={incomingSpeak}
              incomingDraft={transcriptDraft}
              notificationsEnabled={settings.notifications_enabled}
              onOpenModels={() => setActiveTab("models")}
              onOpenProfiles={() => setActiveTab("profiles")}
              onProfilesChange={setProfiles}
              onCatalogChange={setCatalog}
              onInstalledLanguagesChange={(next) =>
                void handleSaveSettings({ ...settings, installed_languages: next })
              }
              onPlaybackStateChange={setIslandState}
              playerHandleRef={ttsPlayerRef}
              onSendToReader={(text) => {
                setReaderSeed((previous) => ({
                  text,
                  title: settings.language === "es" ? "Texto de Sintetizar" : "From Synthesize",
                  source: "synthesize",
                  nonce: (previous?.nonce ?? 0) + 1,
                }));
                setActiveTab("reader");
              }}
            />
          </div>

          <div
            className={activeTab === "live" ? "flex-1 min-h-0 flex flex-col overflow-hidden" : "hidden"}
            inert={activeTab === "live" ? undefined : true}
            aria-hidden={activeTab !== "live"}
          >
            <LiveView
              baseUrl={backend.base_url}
              catalog={catalog}
              settings={settings}
              profiles={profiles}
              vram={vram}
              onSaveSettings={handleSaveSettings}
              onAfterGpuAction={refreshSystem}
              onCallStateChange={setCallIslandState}
              onOpenModels={openModelsKind}
              onCatalogChange={setCatalog}
              hangUpRef={liveHangUpRef}
              muteToggleRef={liveMuteToggleRef}
            />
          </div>

          <div
            className={activeTab === "profiles" ? "flex-1 min-h-0 flex flex-col overflow-hidden" : "hidden"}
            inert={activeTab === "profiles" ? undefined : true}
            aria-hidden={activeTab !== "profiles"}
          >
            <ProfilesView
              baseUrl={backend.base_url}
              catalog={catalog}
              settings={settings}
              profiles={profiles}
              selectedProfileId={selectedProfileId}
              onProfilesChange={setProfiles}
              onSaveSettings={handleSaveSettings}
              onUseProfile={(id) => {
                setSelectedProfileId(id);
                setActiveTab("synthesize");
              }}
              onShareToPersona={(profile) => {
                setPersonaPublishSeed(profile);
                setActiveTab("persona");
              }}
              onOpenModels={() => setActiveTab("models")}
              onAfterGpuAction={refreshSystem}
              notificationsEnabled={settings.notifications_enabled}
            />
          </div>

          <div
            className={activeTab === "persona" ? "flex-1 min-h-0 flex flex-col overflow-y-auto" : "hidden"}
            inert={activeTab === "persona" ? undefined : true}
            aria-hidden={activeTab !== "persona"}
          >
            <PersonaView
              baseUrl={backend.base_url}
              catalog={catalog}
              settings={settings}
              profiles={profiles}
              onProfilesChange={setProfiles}
              onUseProfile={(id) => {
                setSelectedProfileId(id);
                setActiveTab("synthesize");
              }}
              initialPublishProfile={personaPublishSeed}
              onConsumeInitialPublishProfile={() => setPersonaPublishSeed(null)}
              notificationsEnabled={settings.notifications_enabled}
            />
          </div>

          <div
            className={activeTab === "reader" ? "flex-1 min-h-0 flex flex-col overflow-hidden" : "hidden"}
            inert={activeTab === "reader" ? undefined : true}
            aria-hidden={activeTab !== "reader"}
          >
            <ReaderWorkspace
              active={activeTab === "reader"}
              baseUrl={backend.base_url}
              catalog={catalog}
              settings={settings}
              profiles={profiles}
              selectedProfileId={selectedProfileId}
              incomingSeed={readerSeed}
              onConsumeSeed={clearReaderSeed}
              onSelectProfile={setSelectedProfileId}
              onSaveSettings={handleSaveSettings}
            />
          </div>

          {isPlannedWorkspace(activeTab) && <PlannedWorkspaceView workspace={activeTab} />}

          <div
            className={activeTab === "transcriber" ? "flex-1 min-h-0 flex flex-col" : "hidden"}
            inert={activeTab === "transcriber" ? undefined : true}
            aria-hidden={activeTab !== "transcriber"}
          >
            <TranscriberWorkspace
              active={activeTab === "transcriber"}
              mode={transcriberMode}
              onModeChange={setTranscriberMode}
              baseUrl={backend.base_url}
              catalog={catalog}
              settings={settings}
              onSaveSettings={handleSaveSettings}
              onAfterGpuAction={refreshSystem}
              liveCaptionsSupported={backend.live_captions_supported}
              onSendToSynthesize={(text) => {
                setTranscriptDraft(previous => ({ text, nonce: (previous?.nonce ?? 0) + 1 }));
                setActiveTab("synthesize");
              }}
              onSendToReader={(text) => {
                setReaderSeed((previous) => ({
                  text,
                  title: settings.language === "es" ? "Transcripción enviada" : "Sent transcript",
                  source: "transcriber",
                  nonce: (previous?.nonce ?? 0) + 1,
                }));
                setActiveTab("reader");
              }}
            />
          </div>

          <div
            className={activeTab === "models" ? "flex-1 min-h-0 flex flex-col overflow-y-auto [scrollbar-gutter:stable]" : "hidden"}
            inert={activeTab === "models" ? undefined : true}
            aria-hidden={activeTab !== "models"}
          >
            <ModelsView
              freeingVram={freeingVram} freeVramDisabled={freeVramDisabled} onFreeVram={handleFreeAllVram}
              baseUrl={backend.base_url}
              settings={settings}
              workers={workers}
              vram={vram}
              onSaveSettings={handleSaveSettings}
              onActiveTtsModelChange={(activeTtsModel) =>
                setSettings((previous) => ({ ...previous, active_tts_model: activeTtsModel }))
              }
              onWorkersChange={setWorkers}
              onCatalogChange={setCatalog}
              onAfterGpuAction={refreshSystem}
              requestedTab={modelsRequestedTab}
            />
          </div>

          <div
            className={activeTab === "settings" ? "flex-1 min-h-0 flex flex-col overflow-y-auto" : "hidden"}
            inert={activeTab === "settings" ? undefined : true}
            aria-hidden={activeTab !== "settings"}
          >
            <SettingsView
              settings={settings}
              resolvedModelsDir={resolvedModelsDir}
              resolvedOutputsDir={resolvedOutputsDir}
              apiBaseUrl={backend.base_url || "http://127.0.0.1:0"}
              apiRunning={backend.running}
              apiPort={backend.port}
              readSelectionSupported={backend.read_selection_supported}
              onSave={handleSaveSettings}
            />
          </div>

          {activeTab === "updates" ? (
            <UpdatesView baseUrl={backend.base_url} />
          ) : null}
        </main>
      </div>

      <CloseConfirmModal
        open={closePromptOpen}
        onCancel={() => setClosePromptOpen(false)}
        onMinimize={async (remember) => {
          setClosePromptOpen(false);
          if (remember) {
            await handleSaveSettings({ ...settings, close_behavior: "minimize" }).catch(() => {});
          }
          await hideMainWindow();
        }}
        onQuit={async (remember) => {
          setClosePromptOpen(false);
          if (remember) {
            await handleSaveSettings({ ...settings, close_behavior: "quit" }).catch(() => {});
          }
          await performQuit();
        }}
      />
    </div>
  );
}

class AppErrorBoundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div className="w-screen h-screen flex items-center justify-center bg-[#09090f] text-slate-100 p-6">
          <div className="max-w-md w-full rounded-2xl border border-rose-500/40 bg-rose-950/20 p-5 flex flex-col gap-3">
            <h2 className="text-sm font-semibold text-rose-300">Speech Studio UI Error</h2>
            <p className="text-xs font-mono text-slate-300 break-words">
              {this.state.error.message}
            </p>
            <button
              type="button"
              onClick={() => this.setState({ error: null })}
              className="self-start rounded-xl border border-white/20 px-3 py-1.5 text-xs font-medium hover:bg-white/10"
            >
              Reload view
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  const [lang, setLang] = useState<"en" | "es">("en");
  return (
    <AppErrorBoundary>
      <I18nProvider lang={lang} setLang={setLang}>
        <MainStudio />
      </I18nProvider>
    </AppErrorBoundary>
  );
}
