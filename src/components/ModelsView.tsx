import { StudioSelect } from "./StudioSelect";
import { TtsModelFamilyCard } from "./TtsModelFamilyCard";
import { ModelLanguagesPill } from "./ModelLanguagesPill";
import { filterTtsFamilies, groupTtsFamilies, type TtsFamily, type TtsFamilyChoice } from "../utils/ttsModelFamilies";
import { CatalogModelCard, ttsModelAccentKey } from "./CatalogModelCard";
import "./modelsCatalogLayout.css";
import React, { useCallback, useEffect, useState } from "react";
import {
  Check,
  Cpu,
  Eye,
  EyeOff,
  Globe,
  HardDrive,
  Loader2,
  Play,
  Plus,
  Power,
  RefreshCw,
  Settings as SettingsIcon,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { clsx } from "clsx";
import { useI18n } from "../i18n";
import {
  cancelModelDownload,
  ejectWorker,
  ejectWorkerGroup,
  fetchModelsCatalog,
  fetchRuntimesStatus,
  installManagedRuntime,
  loadQwenWorker,
  loadSttWorker,
  loadXttsWorker,
  notify,
  refreshSapi5Voices,
  removeInstalledModel,
  setModelRuntime,
  testExternalEndpoint,

} from "../services/api";
import type {
  AppSettings,
  CatalogModelEntry,
  DownloadJob,
  EndpointProtocol,
  EndpointTestResponse,
  ExternalEndpointConfig,
  ModelKind,
  RuntimesStatusResponse,
  SourceMode,
  VramStatus,
  WorkersSnapshot,
} from "../types";
import {
  createEndpointFromPreset,
  ENDPOINT_PRESETS,
  reconcileActiveEndpointId,
} from "../utils/endpointPresets";
import { GlassCard } from "./GlassCard";
import { LiveModelsPanel } from "./LiveModelsPanel";
import { LlmModelsPanel } from "./LlmModelsPanel";
import { ModelHubModal } from "./ModelHubModal";
import { LoquendoInstallControl } from "./LoquendoInstallControl";
import { XyzIoquendoInstallControl } from "./XyzIoquendoInstallControl";

interface ModelsViewProps {
  baseUrl: string;
  settings: AppSettings;
  workers: WorkersSnapshot | null;
  vram: VramStatus | null;
  onSaveSettings: (next: AppSettings) => Promise<void>;
  onActiveTtsModelChange: (activeTtsModel: string) => void;
  onWorkersChange: (next: WorkersSnapshot) => void;
  onCatalogChange?: (models: CatalogModelEntry[]) => void;
  onAfterGpuAction: () => void;
  freeingVram: boolean;
  freeVramDisabled: boolean;
  onFreeVram: () => void;
  requestedTab?: { kind: ModelKind; seq: number } | null;
}

function formatDiskSize(mb: number): string {
  if (!mb || mb <= 0) return "—";
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`;
}

function formatVramSize(mib: number): string {
  if (!mib || mib <= 0) return "—";
  return mib >= 1024 ? `~${(mib / 1024).toFixed(1)} GB` : `~${mib} MB`;
}

function SourceSlideToggle({
  value,
  localLabel,
  endpointLabel,
  onChange,
}: {
  value: SourceMode;
  localLabel: string;
  endpointLabel: string;
  onChange: (next: SourceMode) => void;
}) {
  const isLocal = value === "local";
  return (
    <button
      type="button"
      onClick={() => onChange(isLocal ? "endpoint" : "local")}
      className="relative flex items-center w-[138px] h-7 rounded-full p-0.5 border transition-colors"
      style={{
        backgroundColor: "var(--bg-input)",
        borderColor: isLocal ? "rgba(6, 182, 212, 0.45)" : "rgba(16, 185, 129, 0.45)",
      }}
    >
      <span
        className={clsx(
          "absolute top-0.5 bottom-0.5 w-[66px] rounded-full transition-transform duration-200",
          isLocal
            ? "translate-x-0 bg-cyan-500/25 border border-cyan-400/55"
            : "translate-x-[66px] bg-emerald-500/25 border border-emerald-400/55"
        )}
      />
      <span
        className={clsx(
          "relative z-10 w-1/2 text-center text-[11px] font-medium",
          isLocal ? "text-cyan-300" : "opacity-60"
        )}
      >
        {localLabel}
      </span>
      <span
        className={clsx(
          "relative z-10 w-1/2 text-center text-[11px] font-medium",
          !isLocal ? "text-emerald-300" : "opacity-60"
        )}
      >
        {endpointLabel}
      </span>
    </button>
  );
}

export const ModelsView: React.FC<ModelsViewProps> = ({
  baseUrl,
  settings,
  workers,
  vram,
  onSaveSettings,
  onActiveTtsModelChange,
  onWorkersChange,
  onCatalogChange,
  onAfterGpuAction,
  freeingVram, freeVramDisabled, onFreeVram,
  requestedTab,
}) => {
  const { t } = useI18n();
  const [catalog, setCatalog] = useState<CatalogModelEntry[]>([]);
  const [catalogState, setCatalogState] = useState<"loading" | "ready" | "error">("loading");
  const [downloads, setDownloads] = useState<DownloadJob[]>([]);
  const [modelsDir, setModelsDir] = useState<string>("");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, EndpointTestResponse>>({});

  // Remove model confirmation modal
  const [removeTarget, setRemoveTarget] = useState<CatalogModelEntry | null>(null);
  const [removeQuantId, setRemoveQuantId] = useState<string | null>(null);

  // Unified Model Hub / Import modal
  const [hubModalKind, setHubModalKind] = useState<ModelKind | null>(null);
  const [activeTab, setActiveTab] = useState<ModelKind>("tts");

  useEffect(() => {
    if (requestedTab) setActiveTab(requestedTab.kind);
  }, [requestedTab]);
  const [searchQuery, setSearchQuery] = useState("");
  const [filterMode, setFilterMode] = useState<"all" | "installed">("all");
  const [runtimesStatus, setRuntimesStatus] = useState<RuntimesStatusResponse | null>(null);

  // Endpoint create / edit modal
  const [epModalMode, setEpModalMode] = useState<"create" | "edit">("create");
  const [epDraft, setEpDraft] = useState<ExternalEndpointConfig | null>(null);
  const [epShowKey, setEpShowKey] = useState(false);
  const [epTesting, setEpTesting] = useState(false);
  const [epModalTest, setEpModalTest] = useState<EndpointTestResponse | null>(null);

  const refreshCatalog = useCallback(async () => {
    if (!baseUrl) return;
    void fetchRuntimesStatus(baseUrl).then(setRuntimesStatus).catch(() => {});
    try {
      const res = await fetchModelsCatalog(baseUrl);
      setCatalog(res.models);
      setCatalogState("ready");
      onCatalogChange?.(res.models);
      setDownloads(res.downloads);
      setModelsDir(res.models_dir);
    } catch (err) {
      setCatalogState(previous => previous === "ready" ? previous : "error");
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [baseUrl, onCatalogChange]);

  useEffect(() => {
    refreshCatalog();
  }, [refreshCatalog]);

  const hasActiveRuntimeInstall = !!runtimesStatus?.installs?.some((j) =>
    ["queued", "downloading", "verifying", "extracting"].includes(j.status)
  );
  const pttsJob = (() => {
    const jobs = (runtimesStatus?.installs ?? []).filter((j) => j.engine === "ptts");
    const active = jobs.find((j) =>
      ["queued", "downloading", "verifying", "extracting"].includes(j.status)
    );
    return active ?? jobs[jobs.length - 1] ?? null;
  })();
  const hasActiveDownloads =
    hasActiveRuntimeInstall ||
    downloads.some((d) => d.status === "queued" || d.status === "downloading");

  useEffect(() => {
    if (!hasActiveDownloads) return;
    const timer = window.setInterval(refreshCatalog, 1000);
    return () => window.clearInterval(timer);
  }, [hasActiveDownloads, refreshCatalog]);

  const qwenWorker = workers?.workers?.qwen;
  const sttWorker = workers?.workers?.stt;
  const xttsWorker = workers?.workers?.xtts;
  const f5Worker = workers?.workers?.f5;
  const fishWorker = workers?.workers?.fish;
  const kittenWorker = workers?.workers?.kitten;
  const crispasrWorker = workers?.workers?.crispasr;
  const ttsRunning = !!(
    qwenWorker?.running ||
    xttsWorker?.running ||
    f5Worker?.running ||
    fishWorker?.running ||
    kittenWorker?.running ||
    crispasrWorker?.running
  );
  const sttRunning = !!sttWorker?.running;

  const activeJobFor = (modelId: string): DownloadJob | undefined =>
    downloads.find(
      (d) => d.model_id === modelId && (d.status === "queued" || d.status === "downloading")
    );

  const openCreateEndpointModal = (kind: ModelKind) => {
    const fresh: ExternalEndpointConfig =
      kind === "tts" || kind === "stt"
        ? createEndpointFromPreset(kind)
        : {
            id: `ep-${Date.now()}`,
            name: "",
            kind,
            protocol: kind === "live" ? "realtime_ws" : "openai",
            base_url: kind === "llm" ? "https://api.openai.com/v1" : "ws://127.0.0.1:8080/v1/dialogue",
            api_key: "",
            model: kind === "llm" ? "gpt-4o-mini" : "",
            voice: "",
          };
    fresh.name = "";
    setEpModalMode("create");
    setEpDraft(fresh);
    setEpShowKey(false);
    setEpModalTest(null);
  };

  const openEditEndpointModal = (ep: ExternalEndpointConfig) => {
    setEpModalMode("edit");
    setEpDraft({ ...ep });
    setEpShowKey(false);
    setEpModalTest(testResults[ep.id] || null);
  };

  const persistEndpointDraft = async (ep: ExternalEndpointConfig): Promise<AppSettings> => {
    const normalized: ExternalEndpointConfig = {
      ...ep,
      name: ep.name.trim() || `Custom ${ep.kind.toUpperCase()}`,
      base_url: ep.base_url.trim(),
      model: ep.model.trim(),
      voice: ep.kind === "tts" ? ep.voice.trim() : "",
    };
    const exists = settings.external_endpoints.some((e) => e.id === normalized.id);
    const nextList = exists
      ? settings.external_endpoints.map((e) => (e.id === normalized.id ? normalized : e))
      : [...settings.external_endpoints, normalized];

    const nextSettings: AppSettings = {
      ...settings,
      external_endpoints: nextList,
      active_tts_endpoint_id:
        normalized.kind === "tts" && !settings.active_tts_endpoint_id
          ? normalized.id
          : reconcileActiveEndpointId(nextList, "tts", settings.active_tts_endpoint_id),
      active_stt_endpoint_id:
        normalized.kind === "stt" && !settings.active_stt_endpoint_id
          ? normalized.id
          : reconcileActiveEndpointId(nextList, "stt", settings.active_stt_endpoint_id),
    };
    await onSaveSettings(nextSettings);
    return nextSettings;
  };

  const handleSaveEndpointModal = async () => {
    if (!epDraft) return;
    setError(null);
    try {
      await persistEndpointDraft(epDraft);
      setEpDraft(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleTestEndpointModal = async () => {
    if (!baseUrl || !epDraft) return;
    setEpTesting(true);
    setEpModalTest(null);
    try {
      await persistEndpointDraft(epDraft);
      const res = await testExternalEndpoint(baseUrl, epDraft.id);
      setEpModalTest(res);
      setTestResults((prev) => ({ ...prev, [epDraft.id]: res }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setEpTesting(false);
    }
  };

  const handleDeleteEndpointModal = async () => {
    if (!epDraft) return;
    setError(null);
    const nextList = settings.external_endpoints.filter((e) => e.id !== epDraft.id);
    const nextSettings: AppSettings = {
      ...settings,
      external_endpoints: nextList,
      active_tts_endpoint_id: reconcileActiveEndpointId(
        nextList,
        "tts",
        settings.active_tts_endpoint_id
      ),
      active_stt_endpoint_id: reconcileActiveEndpointId(
        nextList,
        "stt",
        settings.active_stt_endpoint_id
      ),
    };
    try {
      await onSaveSettings(nextSettings);
      setEpDraft(null);
      void notify(settings.notifications_enabled, t("toast.title"), t("toast.endpointDeleted"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      void notify(settings.notifications_enabled, t("toast.title"), t("toast.failed"));
    }
  };

  const handleGroupEject = async (group: "tts" | "stt") => {
    if (!baseUrl) return;
    setBusyKey(`eject-${group}`);
    setError(null);
    try {
      const snap = await ejectWorkerGroup(baseUrl, group);
      onWorkersChange(snap);
      onAfterGpuAction();
      void notify(settings.notifications_enabled, t("toast.title"), t("toast.ejected"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      void notify(settings.notifications_enabled, t("toast.title"), t("toast.failed"));
    } finally {
      setBusyKey(null);
    }
  };

  const handleLoadModel = async (card: CatalogModelEntry, requestedQuant?: string) => {
    if (!baseUrl) return;
    setBusyKey(card.id);
    setError(null);
    try {
      if (card.kind === "tts") {
        const currentQuant = card.quants.find(
          (q) => settings.active_tts_model === `${card.id}-${q.id}` && card.installed_quants.includes(q.id),
        );
        if (requestedQuant && !card.installed_quants.includes(requestedQuant)) return;
        const selectedQuant = requestedQuant ?? currentQuant?.id ?? card.installed_quant;
        const selectedId = selectedQuant && card.installed_quants.includes(selectedQuant)
          ? `${card.id}-${selectedQuant}`
          : card.id;
        await onSaveSettings({ ...settings, active_tts_model: selectedId });
        const isDirectLoadEngine =
          card.engine === "piper" ||
          card.engine === "kokoro" ||
          card.engine === "espeak" ||
          card.engine === "sapi5" ||
          card.engine === "chatterbox" ||
          card.engine === "chatterbox-turbo" ||
          card.engine === "cosyvoice3-tts" ||
          card.engine === "orpheus" ||
          card.engine === "indextts" ||
          card.engine === "omnivoice" ||
          card.engine === "voxcpm2-tts" ||
          card.engine === "phonon-40m-es" ||
          card.engine === "fish-s2-pro-gguf" ||
          card.engine === "f5" ||
          card.engine === "f5-tts" ||
          card.engine === "fish" ||
          card.engine === "fish-audio" ||
          card.engine === "kitten";
        if (!isDirectLoadEngine) {
          const snap =
            card.engine === "xtts"
              ? await loadXttsWorker(baseUrl, settings.tts_device, false, card.id)
              : await loadQwenWorker(baseUrl, settings.tts_device, false, selectedId);
          onWorkersChange(snap);
        }
      } else {
        const activeQuant = card.quants.find(
          (q) => settings.active_stt_model === `${card.id}-${q.id}` && card.installed_quants.includes(q.id),
        );
        const selectedId = activeQuant ? `${card.id}-${activeQuant.id}` : card.id;
        await onSaveSettings({ ...settings, active_stt_model: selectedId });
        if (card.engine !== "onnx-asr") {
          const snap = await loadSttWorker(baseUrl, selectedId, settings.stt_device);
          onWorkersChange(snap);
        }
      }
      onAfterGpuAction();
      void notify(settings.notifications_enabled, t("toast.title"), t("toast.modelLoaded"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      void notify(settings.notifications_enabled, t("toast.title"), t("toast.failed"));
    } finally {
      setBusyKey(null);
    }
  };

  const handleInstallPtts = async () => {
    if (!baseUrl) return;
    setBusyKey("install-ptts");
    setError(null);
    try {
      await installManagedRuntime(baseUrl, "ptts");
      await refreshCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleEjectSingle = async (family: string) => {
    if (!baseUrl) return;
    setBusyKey(`eject-${family}`);
    setError(null);
    try {
      const snap = await ejectWorker(baseUrl, family);
      onWorkersChange(snap);
      onAfterGpuAction();
      void notify(settings.notifications_enabled, t("toast.title"), t("toast.ejected"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      void notify(settings.notifications_enabled, t("toast.title"), t("toast.failed"));
    } finally {
      setBusyKey(null);
    }
  };

  const handleTestEndpoint = async (epId: string) => {
    if (!baseUrl) return;
    setBusyKey(`test-${epId}`);
    try {
      const res = await testExternalEndpoint(baseUrl, epId);
      setTestResults((prev) => ({ ...prev, [epId]: res }));
    } finally {
      setBusyKey(null);
    }
  };

  const handleCancelDownload = async (jobId: string) => {
    if (!baseUrl) return;
    try {
      await cancelModelDownload(baseUrl, jobId);
      await refreshCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      void notify(settings.notifications_enabled, t("toast.title"), t("toast.failed"));
    }
  };

  const removableQuants = removeTarget && !removeTarget.custom ? removeTarget.quants.filter(q =>
    removeTarget.installed_quants.includes(q.id) && !!q.files?.length
  ) : [];
  const invalidRemoval = removableQuants.length > 0 && !removableQuants.some(q => q.id === removeQuantId);

  const confirmRemove = async () => {
    if (!baseUrl || !removeTarget || invalidRemoval) return;
    setBusyKey(`rm-${removeTarget.id}`);
    setError(null);
    try {
      const targetId = removeTarget.id;
      const targetKind = removeTarget.kind;
      const removedQuantId = removeQuantId;
      const result = await removeInstalledModel(baseUrl, targetId, removedQuantId ?? undefined);
      setRemoveTarget(null);
      setRemoveQuantId(null);
      if (targetKind === "tts" && (
        (removedQuantId === null && (
          settings.active_tts_model === targetId ||
          settings.active_tts_model.startsWith(`${targetId}-`)
        )) ||
        (removedQuantId !== null && settings.active_tts_model === `${targetId}-${removedQuantId}`)
      )) {
        const replacement = removedQuantId !== null && result.remaining?.length
          ? `${targetId}-${result.remaining[0]}`
          : "";
        await onSaveSettings({ ...settings, active_tts_model: replacement });
      } else if (
        targetKind === "stt" &&
        (settings.active_stt_model === targetId ||
          settings.active_stt_model.startsWith(`${targetId}-`))
      ) {
        await onSaveSettings({ ...settings, active_stt_model: "" });
      }
      await refreshCatalog();
      onAfterGpuAction();
      void notify(settings.notifications_enabled, t("toast.title"), t("toast.modelRemoved"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      void notify(settings.notifications_enabled, t("toast.title"), t("toast.failed"));
    } finally {
      setBusyKey(null);
    }
  };

  const ttsModels = catalog.filter((m) => m.kind === "tts");
  const sttModels = catalog.filter((m) => m.kind === "stt");
  const liveModels = catalog.filter((m) => m.kind === "live");
  const llmModels = catalog.filter((m) => m.kind === "llm");
  const ttsEndpoints = settings.external_endpoints.filter((e) => e.kind === "tts");
  const sttEndpoints = settings.external_endpoints.filter((e) => e.kind === "stt");
  const llmEndpoints = settings.external_endpoints.filter((e) => e.kind === "llm");

  const [ttsFamilyChoices, setTtsFamilyChoices] = useState<Record<string, TtsFamilyChoice>>({});

  const loadedTtsWorker = (entry: CatalogModelEntry, quantId?: string): string | undefined => {
    const selected = settings.active_tts_model === entry.id || settings.active_tts_model === entry.id + "-" + quantId;
    const exact = entry.id + "-" + quantId;
    const crispLoaded = !!crispasrWorker?.running && selected && (
      crispasrWorker.model_id === exact || crispasrWorker.model_id === entry.id ||
      crispasrWorker.model_id === entry.engine ||
      (entry.engine === "f5-tts" && crispasrWorker.model_id === "f5") ||
      (entry.engine === "chatterbox" && crispasrWorker.model_id === "chatterbox-turbo")
    );
    if (crispLoaded) return "crispasr";
    const workerFamily = entry.engine === "f5-tts" ? "f5" : entry.engine === "fish-audio" ? "fish" : entry.engine;
    const worker = workers?.workers?.[workerFamily];
    if (worker?.running && (worker.model_id === exact || (selected && worker.model_id === entry.id))) return workerFamily;
    return undefined;
  };

  const renderTtsFamily = (family: TtsFamily) => <TtsModelFamilyCard
    key={family.familyId} family={family}
    choice={ttsFamilyChoices[family.familyId] ?? {}}
    onChoice={choice => setTtsFamilyChoices(prev => ({...prev,[family.familyId]:choice}))}
    baseUrl={baseUrl} downloads={downloads} vram={vram} activeModelId={settings.active_tts_model}
    installedLanguages={settings.installed_languages ?? {}}
    onInstalledLanguagesChange={next => void onSaveSettings({...settings, installed_languages:next})}
    onRefresh={refreshCatalog} onLoad={handleLoadModel} loadedWorker={loadedTtsWorker} onEject={handleEjectSingle}
    onRemove={(entry, quantId) => {setRemoveTarget(entry);setRemoveQuantId(quantId ?? null)}}
    onRuntime={async (entry, rt) => {
      const res = await setModelRuntime(baseUrl,entry.id,rt);
      await onSaveSettings(res.settings); await refreshCatalog();
    }}
    runtimeNotice={entry => entry.engine === "phonon-40m-es" ? (
      <div className="flex flex-col gap-1">
        {pttsJob && ["queued","downloading","verifying","extracting"].includes(pttsJob.status) ? (
          <span className="inline-flex items-center gap-1.5 text-[10px] font-mono text-cyan-300"><Loader2 className="w-3 h-3 animate-spin" />{t("models.installingPttsRuntime").replace("{{pct}}",String(pttsJob.progress))}</span>
        ) : <button type="button" disabled={!!busyKey} onClick={()=>void handleInstallPtts()} className="h-8 rounded-xl border px-3 text-xs text-cyan-300" style={{borderColor:"var(--border-glass)",backgroundColor:"var(--bg-elevated)"}}>{t("models.installPttsRuntime")}</button>}
        {pttsJob?.status === "failed" && pttsJob.error && <span className="text-rose-300">{t("models.pttsInstallFailed").replace("{{error}}",pttsJob.error)}</span>}
      </div>
    ) : entry.engine === "fish-s2-pro-gguf" ? t("models.s2cppManualHint") : undefined}
    onError={setError} busy={!!busyKey}
  />;

  const renderSection = (opts: {
    kind: "tts" | "stt";
    title: string;
    accentClass: string;
    source: SourceMode;
    running: boolean;
    badgeText: string | null;
    ejectLabel: string;
    onSourceChange: (next: SourceMode) => void;
    localCards: CatalogModelEntry[];
    endpoints: ExternalEndpointConfig[];
    activeEndpointId: string;
    onSelectEndpoint: (id: string) => void;
  }) => {
    const isEndpoint = opts.source === "endpoint";
    const q = searchQuery.trim().toLowerCase();
    const ttsFamilies = opts.kind === "tts" ? filterTtsFamilies(groupTtsFamilies(opts.localCards), searchQuery, filterMode, downloads) : [];
    const visibleLocalCards = opts.localCards.filter((card) => {
      if (opts.kind === "tts" && !card.custom) return false;
      if (["loquendo-tts7", "xyz-ioquendo", "windows-sapi5"].includes(card.id)) return false;
      if (filterMode === "installed" && !card.installed && !activeJobFor(card.id)) {
        return false;
      }
      if (filterMode === "all" && !card.installed && !activeJobFor(card.id) && !q) {
        return false;
      }
      if (!q) return true;
      return (
        card.name.toLowerCase().includes(q) ||
        card.family_name.toLowerCase().includes(q) ||
        card.repo_id.toLowerCase().includes(q)
      );
    });
    const triggerAdd = () =>
      isEndpoint ? openCreateEndpointModal(opts.kind) : setHubModalKind(opts.kind);

    const sourceToggle = (
      <SourceSlideToggle
        value={opts.source}
        localLabel={t("models.local")}
        endpointLabel={t("models.endpoint")}
        onChange={opts.onSourceChange}
        />
    );

    return (
      <GlassCard translucent className="models-section-shell p-4 flex flex-col gap-3">
        <div className={clsx("flex flex-wrap items-center justify-between gap-2", opts.kind === "tts" && "sm:grid sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]")}>
          <div className={clsx("flex items-center gap-2", opts.kind === "tts" && "min-w-0 flex-wrap")}>
            <Cpu className={clsx("w-4 h-4", opts.accentClass)} />
            <h2 className="text-sm font-semibold">{opts.title}</h2>
            {opts.badgeText && (
              <span className="rounded-full px-2 py-0.5 text-[10px] font-mono bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
                {opts.badgeText}
              </span>
            )}
          </div>

          {opts.kind === "tts" && <div className="justify-self-center">{sourceToggle}</div>}

          <div className={clsx("flex items-center gap-2", opts.kind === "tts" && "justify-self-end")}>
            {(opts.kind !== "tts" || isEndpoint) && (
              <button
                type="button"
                onClick={triggerAdd}
                title={isEndpoint ? t("models.addEndpoint") : t("models.tabHub")}
                className="inline-flex items-center justify-center w-7 h-7 rounded-full border hover:border-cyan-400/60 text-cyan-300 transition-colors"
                style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-elevated)" }}
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            )}
            {opts.kind === "stt" && sourceToggle}
            <button
              type="button"
              disabled={!opts.running || busyKey === `eject-${opts.kind}`}
              onClick={() => handleGroupEject(opts.kind)}
              className="inline-flex items-center gap-1 rounded-full border px-3 py-1.5 text-xs font-medium disabled:opacity-40 hover:border-rose-400/60 text-rose-300"
              style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-elevated)" }}
            >
              <Power className="w-3.5 h-3.5" />
              {opts.ejectLabel}
            </button>
          </div>
        </div>

        <div className={clsx("models-card-grid grid gap-3 pb-2", opts.kind === "tts" && !isEndpoint && "tts-family-grid")}>
          {!isEndpoint && opts.kind === "tts" && ttsFamilies.map(renderTtsFamily)}
          {!isEndpoint
            ? visibleLocalCards.map((card) => {
                const pyWorker =
                  card.engine === "xtts"
                    ? xttsWorker
                    : card.engine === "qwen"
                      ? qwenWorker
                      : card.engine === "f5" || card.engine === "f5-tts"
                        ? f5Worker
                        : card.engine === "fish" || card.engine === "fish-audio"
                          ? fishWorker
                          : card.engine === "kitten"
                            ? kittenWorker
                            : undefined;
                const crispLoaded =
                  !!crispasrWorker?.running &&
                  (crispasrWorker.model_id === card.engine ||
                    (card.engine === "f5-tts" && crispasrWorker.model_id === "f5") ||
                    (card.engine === "chatterbox" &&
                      (crispasrWorker.model_id === "chatterbox" ||
                        crispasrWorker.model_id === "chatterbox-turbo")));
                const pyLoaded =
                  !!pyWorker?.running &&
                  (pyWorker.model_id === card.id || !!pyWorker.model_id?.startsWith(`${card.id}-`));
                const isLoaded =
                  card.kind === "tts"
                    ? crispLoaded || pyLoaded
                    : !!sttWorker?.running && sttWorker.model_id === card.id;
                const isSelected =
                  card.kind === "tts"
                    ? settings.active_tts_model === card.id ||
                      card.quants.some((q) => settings.active_tts_model === `${card.id}-${q.id}`)
                    : settings.active_stt_model === card.id ||
                      card.quants.some((q) => settings.active_stt_model === `${card.id}-${q.id}`);
                const activeJob = activeJobFor(card.id);
                const singleFamily =
                  card.kind === "tts"
                    ? crispLoaded
                      ? "crispasr"
                      : card.engine
                    : "stt";
                const runtimes = card.available_runtimes ?? [];
                const activeSettingModel =
                  card.kind === "tts" ? settings.active_tts_model : settings.active_stt_model;
                const matchedQuant = card.quants.find(
                  (q) => activeSettingModel === `${card.id}-${q.id}`
                );
                const activeQuantDisplay =
                  matchedQuant?.id ||
                  (isSelected ? card.installed_quant : null) ||
                  card.installed_quant ||
                  card.quants[0]?.id ||
                  "";
                const isComputeOnly =
                  card.kind === "stt" && card.quants.some((q) => Boolean(q.compute_type));
                const variantPills = isComputeOnly
                  ? card.quants.filter((q) => Boolean(q.compute_type)).map((q) => q.id)
                  : card.installed_quants;

                return (
                  <CatalogModelCard
                    key={card.id}
                    accentKey={card.kind === "tts" ? ttsModelAccentKey(card.id) : undefined}
                    className={clsx(
                      "transition-colors",
                      isLoaded
                        ? "border-cyan-400/55"
                        : isSelected
                          ? "border-purple-400/45"
                          : card.installed
                            ? "border-white/15"
                            : "border-white/10 opacity-90"
                    )}
                    style={{ backgroundColor: "var(--bg-input)" }}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-sm font-semibold leading-snug">{card.name}</span>
                      <span className="rounded-full px-1.5 py-0.5 text-[10px] font-mono border border-white/10 shrink-0">
                        {formatVramSize(card.vram_mib)}
                      </span>
                    </div>

                    <div
                      className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {card.installed && <span className="text-emerald-400">{t(isSelected ? "models.active" : "models.installedBadge")}</span>}
                      <span>{formatDiskSize(card.disk_mb)}</span>
                      {card.external && (
                        <span className="rounded-full px-1.5 py-0.5 bg-amber-500/15 text-amber-300 border border-amber-500/30">
                          {t("models.externalBadge")}
                        </span>
                      )}
                    </div>

                    <ModelLanguagesPill languages={card.capabilities?.languages} />
                    {runtimes.length > 1 && (
                      <div className="flex items-center gap-1 pt-0.5">
                        {runtimes.map((rt) => {
                          const activeRt = (card.active_runtime || runtimes[0]) === rt;
                          const label = rt === "crispasr" ? "CrispASR" : "Python";
                          return (
                            <button
                              key={rt}
                              type="button"
                              onClick={async () => {
                                if (!baseUrl || activeRt) return;
                                try {
                                  const res = await setModelRuntime(
                                    baseUrl,
                                    card.id,
                                    rt as "crispasr" | "python",
                                  );
                                  await onSaveSettings(res.settings);
                                  await refreshCatalog();
                                } catch (err) {
                                  setError(err instanceof Error ? err.message : String(err));
                                }
                              }}
                              className={clsx(
                                "rounded-full px-2 py-0.5 text-[10px] font-mono border transition-colors",
                                activeRt
                                  ? "border-cyan-400/60 bg-cyan-500/20 text-cyan-200"
                                  : "border-white/10 opacity-65 hover:opacity-100",
                              )}
                            >
                              {label}
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {activeJob ? (
                      <div className="mt-auto flex flex-col gap-1.5 pt-1">
                        <div className="flex items-center justify-between text-[10px] font-mono">
                          <span className="text-cyan-300 truncate">{t("models.downloading")}</span>
                          <span>{activeJob.progress}%</span>
                        </div>
                        <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
                          <div
                            className="h-full bg-gradient-to-r from-cyan-400 to-purple-500 transition-all"
                            style={{ width: `${activeJob.progress}%` }}
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => handleCancelDownload(activeJob.job_id)}
                          className="inline-flex items-center justify-center gap-1 rounded-xl border px-2 py-1 text-xs hover:border-rose-400/50 text-rose-300"
                          style={{
                            borderColor: "var(--border-glass)",
                            backgroundColor: "var(--bg-elevated)",
                          }}
                        >
                          <X className="w-3 h-3" />
                          {t("models.cancel")}
                        </button>
                      </div>
                    ) : (
                      <div className="flex flex-col gap-1.5 mt-auto pt-1">
                        {card.installed && (
                          <div aria-label={t("models.quantization")}>
                            {variantPills.length > 1 && card.runtime_supported ? (
                              <StudioSelect
                                value={activeQuantDisplay}
                                appearance="compact" minMenuWidth={0} searchable={false}
                                options={variantPills.map(qid => ({ value: qid, label: qid }))}
                                placeholder={t("models.quantization")}
                                disabled={!!busyKey}
                                className="w-full"
                                leadingIcon={<Cpu className="h-3.5 w-3.5" />}
                                onChange={async (qid) => {
                                  const pillId = card.id + "-" + qid;
                                  const isPillActive = activeSettingModel === pillId ||
                                    (activeSettingModel === card.id && qid === card.installed_quant);
                                  if (!baseUrl || isPillActive) return;
                                  setBusyKey(`${card.id}-${qid}`);
                                  setError(null);
                                  try {
                                    if (card.kind === "stt") {
                                      await onSaveSettings({ ...settings, active_stt_model: pillId });
                                      if (card.engine !== "onnx-asr") {
                                        const snap = await loadSttWorker(baseUrl, pillId, settings.stt_device);
                                        onWorkersChange(snap);
                                      }
                                    } else {
                                      await onSaveSettings({ ...settings, active_tts_model: pillId });
                                      if (card.engine === "qwen" && card.active_runtime === "python") {
                                        const snap = await loadQwenWorker(baseUrl, settings.tts_device, false, pillId);
                                        onWorkersChange(snap);
                                      }
                                    }
                                    onAfterGpuAction();
                                  } catch (err) {
                                    setError(err instanceof Error ? err.message : String(err));
                                  } finally {
                                    setBusyKey(null);
                                  }
                                }}
                              />
                            ) : activeQuantDisplay ? (
                              <div className="flex h-9 items-center gap-2 rounded-full border px-3 text-xs font-semibold" style={{ borderColor: "var(--border-glass)" }}>
                                <Cpu className="h-3.5 w-3.5 shrink-0" />
                                <span className="truncate">{activeQuantDisplay}</span>
                              </div>
                            ) : null}
                          </div>
                        )}
                        {card.id === "xyz-ioquendo" && (
                          <XyzIoquendoInstallControl baseUrl={baseUrl} onRefresh={refreshCatalog} />
                        )}
                        {card.id === "loquendo-tts7" && (
                          <LoquendoInstallControl baseUrl={baseUrl} supported={card.runtime_supported} onRefresh={refreshCatalog} />
                        )}
                        {!card.runtime_supported && card.id !== "xyz-ioquendo" && (
                          card.engine === "phonon-40m-es" ? (
                            <div className="flex flex-col gap-1">
                              {pttsJob && ["queued", "downloading", "verifying", "extracting"].includes(pttsJob.status) ? (
                                <span className="inline-flex items-center gap-1.5 text-[10px] font-mono text-cyan-300">
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                  {t("models.installingPttsRuntime").replace("{{pct}}", String(pttsJob.progress))}
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  disabled={!!busyKey}
                                  onClick={() => void handleInstallPtts()}
                                  className="h-8 inline-flex items-center justify-center gap-1.5 rounded-full border px-3 text-xs font-medium disabled:opacity-40 hover:border-cyan-400/50 text-cyan-300"
                                  style={{
                                    borderColor: "var(--border-glass)",
                                    backgroundColor: "var(--bg-elevated)",
                                  }}
                                >
                                  {busyKey === "install-ptts" && <Loader2 className="w-3 h-3 animate-spin" />}
                                  {t("models.installPttsRuntime")}
                                </button>
                              )}
                              {pttsJob?.status === "failed" && pttsJob.error && (
                                <span className="text-[10px] font-mono text-rose-300/90 break-words">
                                  {t("models.pttsInstallFailed").replace("{{error}}", pttsJob.error)}
                                </span>
                              )}
                            </div>
                          ) : card.engine === "fish-s2-pro-gguf" ? (
                            <span className="text-[10px] font-mono text-amber-300/80">
                              {t("models.s2cppManualHint")}
                            </span>
                          ) : (
                            <span className="text-[10px] font-mono text-amber-300/80">
                              {t("models.runtimeLater")}
                            </span>
                          )
                        )}
                        {((card.runtime_supported && card.id !== "xyz-ioquendo") ||
                          (card.removable && card.id !== "xyz-ioquendo")) && (
                          <div className="flex items-center gap-1.5">
                            {card.runtime_supported && card.id !== "xyz-ioquendo" && (
                              <>
                                <button
                                  type="button"
                                  disabled={!!busyKey || isLoaded || !card.installed}
                                  onClick={() => handleLoadModel(card)}
                                  className="flex-1 h-8 inline-flex items-center justify-center gap-1.5 rounded-full border px-2 text-xs font-medium disabled:opacity-40 hover:border-cyan-400/50"
                                  style={{
                                    borderColor: "var(--border-glass)",
                                    backgroundColor: "var(--bg-elevated)",
                                  }}
                                >
                                  {busyKey === card.id ? (
                                    <Loader2 className="w-3 h-3 animate-spin" />
                                  ) : (
                                    <Play className="w-3 h-3" />
                                  )}
                                  {t("models.load")}
                                </button>
                                {card.engine === "sapi5" ? (
                                  <button
                                    type="button"
                                    disabled={!!busyKey}
                                    onClick={async () => {
                                      if (!baseUrl) return;
                                      setBusyKey(`sapi-refresh-${card.id}`);
                                      setError(null);
                                      try {
                                        await refreshSapi5Voices(baseUrl);
                                        await refreshCatalog();
                                      } catch (err) {
                                        setError(err instanceof Error ? err.message : String(err));
                                      } finally {
                                        setBusyKey(null);
                                      }
                                    }}
                                    className="inline-flex items-center justify-center rounded-xl border px-2 py-1 text-xs disabled:opacity-40 hover:border-cyan-400/50 text-cyan-300"
                                    style={{
                                      borderColor: "var(--border-glass)",
                                      backgroundColor: "var(--bg-elevated)",
                                    }}
                                    title="Rescan Windows SAPI 5 / Loquendo voices"
                                  >
                                    <RefreshCw
                                      className={clsx(
                                        "w-3 h-3",
                                        busyKey === `sapi-refresh-${card.id}` && "animate-spin",
                                      )}
                                    />
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={!isLoaded || !!busyKey}
                                    onClick={() => handleEjectSingle(singleFamily)}
                                    className="h-8 w-8 shrink-0 inline-flex items-center justify-center rounded-full border text-xs disabled:opacity-40 hover:border-rose-400/50 text-rose-300"
                                    style={{
                                      borderColor: "var(--border-glass)",
                                      backgroundColor: "var(--bg-elevated)",
                                    }}
                                    title={t("models.eject")}
                                  >
                                    <Power className="w-3 h-3" />
                                  </button>
                                )}
                              </>
                            )}
                            {card.removable && card.id !== "xyz-ioquendo" && (
                              <button
                                type="button"
                                disabled={!!busyKey}
                                onClick={() => { setRemoveQuantId(null); setRemoveTarget(card); }}
                                className={clsx(
                                  "h-8 min-w-8 inline-flex items-center justify-center gap-1 rounded-full border px-2 text-xs disabled:opacity-40 hover:border-rose-400/60 text-rose-300",
                                  !card.runtime_supported && "flex-1"
                                )}
                                style={{
                                  borderColor: "var(--border-glass)",
                                  backgroundColor: "var(--bg-elevated)",
                                }}
                                title={t("models.remove")}
                              >
                                <Trash2 className="w-3 h-3" />
                                {!card.runtime_supported && t("models.remove")}
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </CatalogModelCard>
                );
              })
            : opts.endpoints.map((ep) => {
                const active = opts.activeEndpointId === ep.id;
                const tr = testResults[ep.id];
                return (
                  <CatalogModelCard
                    key={ep.id}
                    className={clsx(
                      "transition-colors",
                      active ? "border-emerald-400/60" : "border-white/10"
                    )}
                    style={{ backgroundColor: "var(--bg-input)" }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold truncate">{ep.name}</span>
                      <Globe className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    </div>
                    <span
                      className="text-[11px] font-mono truncate"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {ep.protocol} · {ep.model || "—"}
                    </span>
                    {tr && (
                      <span
                        className={clsx(
                          "text-[10px] font-mono",
                          tr.ok ? "text-emerald-300" : "text-rose-300"
                        )}
                      >
                        {tr.ok ? `OK (${tr.latency_ms}ms)` : `ERR ${tr.status_code || ""}`}
                      </span>
                    )}
                    <div className="flex items-center gap-1.5 mt-auto pt-1">
                      <button
                        type="button"
                        onClick={() => opts.onSelectEndpoint(ep.id)}
                        className="flex-1 inline-flex items-center justify-center gap-1 rounded-xl border px-2 py-1 text-xs font-medium"
                        style={{
                          borderColor: active ? "rgba(16,185,129,0.5)" : "var(--border-glass)",
                          backgroundColor: "var(--bg-elevated)",
                        }}
                      >
                        {active && <Check className="w-3 h-3 text-emerald-400" />}
                        {active ? t("models.active") : t("models.select")}
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditEndpointModal(ep)}
                        title={t("models.configureEndpoint")}
                        className="inline-flex items-center justify-center rounded-xl border p-1.5 text-xs hover:border-purple-400/60"
                        style={{
                          borderColor: "var(--border-glass)",
                          backgroundColor: "var(--bg-elevated)",
                        }}
                      >
                        <SettingsIcon className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={busyKey === `test-${ep.id}`}
                        onClick={() => handleTestEndpoint(ep.id)}
                        title={t("models.test")}
                        className="inline-flex items-center justify-center rounded-xl border p-1.5 text-xs hover:border-cyan-400/50"
                        style={{
                          borderColor: "var(--border-glass)",
                          backgroundColor: "var(--bg-elevated)",
                        }}
                      >
                        <Zap className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </CatalogModelCard>
                );
              })}

          {!isEndpoint && visibleLocalCards.length === 0 && ttsFamilies.length === 0 && (
            <div
              className="min-w-0 rounded-2xl border border-dashed px-4 py-3 flex items-center text-xs leading-relaxed"
              style={{
                borderColor: "var(--border-glass)",
                backgroundColor: "var(--bg-input)",
                color: "var(--text-muted)",
              }}
            >
              {catalogState === "loading" ? (
                <div className="flex w-full flex-col gap-2" role="status">
                  <span>{t("models.catalogLoading")}</span>
                  <progress className="h-1.5 w-full rounded-full accent-cyan-400" aria-label={t("models.catalogLoading")} />
                </div>
              ) : catalogState === "error" ? (
                <button type="button" className="rounded-full border border-white/15 px-3 py-1.5 hover:border-cyan-400/50"
                  onClick={() => { setCatalogState("loading"); void refreshCatalog(); }}>
                  {t("models.catalogRetry")}
                </button>
              ) : t("models.emptySectionHint")}
            </div>
          )}

          {/* Trailing (+) Add Card */}
          <button
            type="button"
            onClick={triggerAdd}
            className="model-add-card min-w-0 rounded-2xl border border-dashed p-3 flex flex-col items-center justify-center gap-2 transition-colors hover:border-cyan-400/60 text-cyan-300/85 hover:text-cyan-200"
            style={{
              borderColor: "var(--border-glass)",
              backgroundColor: "var(--bg-input)",
            }}
          >
            <div className="w-8 h-8 rounded-full border border-cyan-400/40 bg-cyan-500/10 flex items-center justify-center">
              <Plus className="w-4 h-4" />
            </div>
            <span className="text-xs font-medium text-center leading-tight">
              {isEndpoint ? t("models.addEndpoint") : t("models.tabHub")}
            </span>
          </button>
        </div>
      </GlassCard>
    );
  };

  const tabs: Array<{ id: ModelKind; label: string }> = [
    { id: "live", label: t("models.tabLive") },
    { id: "stt", label: t("models.tabStt") },
    { id: "tts", label: t("models.tabTts") },
    { id: "llm", label: t("models.tabLlm") },
  ];

  const effectiveVram = runtimesStatus?.vram?.available ? runtimesStatus.vram : vram;

  const floatingTtsHub = activeTab === "tts" && settings.tts_source === "local";

  return (
    <div className={clsx("min-w-0", floatingTtsHub && "flex min-h-0 flex-1 flex-col")}>
      <div className={clsx("models-catalog flex min-w-0 flex-col gap-4 pb-4", floatingTtsHub && "min-h-0 flex-1 overflow-y-auto")}>
      {/* Unified 4-Tab Header Bar (zero hover tooltips) */}
      <nav aria-label={t("nav.models")} className="flex min-w-0 justify-center">
        <GlassCard translucent className="models-toolbar-island inline-flex max-w-full items-center justify-center p-1">
          <div className="models-toolbar-tabs flex max-w-full flex-wrap items-center justify-center gap-1">
            {tabs.map((tabItem) => {
              const isAct = activeTab === tabItem.id;
              return (
                <button
                  key={tabItem.id} aria-pressed={isAct}
                  type="button"
                  onClick={() => {
                    setActiveTab(tabItem.id);
                    setError(null);
                  }}
                  className={clsx(
                    "rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-all duration-150",
                    isAct
                      ? "bg-purple-500/25 text-white border border-purple-400/50"
                      : "border border-transparent opacity-65 hover:opacity-100"
                  )}
                >
                  {tabItem.label}
                </button>
              );
            })}
          </div>
        </GlassCard>
      </nav>

      <GlassCard translucent className="models-toolbar p-3">
        <div className="models-toolbar-left flex min-w-0 flex-wrap items-center gap-2">
          <div
            className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl border"
            style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-input)" }}
          >
            {(["all", "installed"] as const).map((fm) => (
              <button
                key={fm} aria-pressed={filterMode === fm}
                type="button"
                onClick={() => setFilterMode(fm)}
                className={clsx(
                  "rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors",
                  filterMode === fm
                    ? "bg-white/15 text-white"
                    : "opacity-60 hover:opacity-95"
                )}
              >
                {fm === "all" ? t("models.filterAll") : t("models.filterInstalled")}
              </button>
            ))}
          </div>
        </div>

        <div className="models-toolbar-filter flex min-w-0 justify-center">
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            aria-label={t("models.searchModels")} placeholder={t("models.searchModels")}
            className="models-toolbar-search h-8 min-w-0 rounded-full border px-3 text-xs outline-none"
            style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-input)" }}
          />
        </div>

        <div className="models-toolbar-tools flex min-w-0 flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            disabled={freeingVram || freeVramDisabled}
            onClick={onFreeVram}
            className="h-8 inline-flex items-center gap-1.5 rounded-full border border-rose-500/35 bg-rose-500/10 px-3 text-[11px] font-medium text-rose-200 hover:bg-rose-500/20 disabled:opacity-40 shrink-0"
          >
            {freeingVram ? <Loader2 className="w-3 h-3 animate-spin" /> : <Power className="w-3 h-3" />}
            {t("models.freeVram")}
          </button>
        </div>
      </GlassCard>

      <div className="flex items-center gap-2 px-1 text-[11px] font-mono truncate" style={{ color: "var(--text-muted)" }}>
        <HardDrive className="w-3.5 h-3.5 shrink-0" />
        <span className="truncate">{modelsDir || "..."}</span>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          {error}
        </div>
      )}

      {activeTab === "tts" &&
        renderSection({
          kind: "tts",
          title: t("models.ttsSection"),
          accentClass: "text-purple-400",
          source: settings.tts_source,
          running: ttsRunning,
          badgeText: qwenWorker?.running
            ? `${qwenWorker.model_id || t("models.running")} · ${qwenWorker.device?.toUpperCase()}`
            : null,
          ejectLabel: t("models.ejectTts"),
          onSourceChange: (next) => onSaveSettings({ ...settings, tts_source: next }),
          localCards: ttsModels,
          endpoints: ttsEndpoints,
          activeEndpointId: settings.active_tts_endpoint_id,
          onSelectEndpoint: (id) => onSaveSettings({ ...settings, active_tts_endpoint_id: id }),
        })}

      {activeTab === "stt" &&
        renderSection({
          kind: "stt",
          title: t("models.sttSection"),
          accentClass: "text-cyan-400",
          source: settings.stt_source,
          running: sttRunning,
          badgeText: sttWorker?.running
            ? `${sttWorker.model_id} · ${sttWorker.device?.toUpperCase()}`
            : null,
          ejectLabel: t("models.ejectStt"),
          onSourceChange: (next) => onSaveSettings({ ...settings, stt_source: next }),
          localCards: sttModels,
          endpoints: sttEndpoints,
          activeEndpointId: settings.active_stt_endpoint_id,
          onSelectEndpoint: (id) => onSaveSettings({ ...settings, active_stt_endpoint_id: id }),
        })}

      {activeTab === "live" && (
        <LiveModelsPanel
          baseUrl={baseUrl}
          settings={settings}
          models={liveModels}
          downloads={downloads}
          vram={effectiveVram}
          speechCpp={runtimesStatus?.speech_cpp ?? null}
          searchQuery={searchQuery}
          filterMode={filterMode}
          onSaveSettings={onSaveSettings}
          onRefresh={refreshCatalog}
          onOpenHub={() => setHubModalKind("live")}
          onRequestRemove={(entry, quantId) => {
            setRemoveTarget(entry);
            setRemoveQuantId(quantId ?? null);
          }}
        />
      )}

      {activeTab === "llm" && (
        <LlmModelsPanel
          baseUrl={baseUrl}
          settings={settings}
          models={llmModels}
          downloads={downloads}
          vram={effectiveVram}
          llamaCpp={runtimesStatus?.llama_cpp ?? null}
          providers={runtimesStatus?.llm_providers ?? null}
          endpoints={llmEndpoints}
          searchQuery={searchQuery}
          onSaveSettings={onSaveSettings}
          onRefresh={refreshCatalog}
          onOpenHub={() => setHubModalKind("llm")}
          onAddEndpoint={() => openCreateEndpointModal("llm")}
          onEditEndpoint={openEditEndpointModal}
          onRequestRemove={(entry, quantId) => {
            setRemoveTarget(entry);
            setRemoveQuantId(quantId ?? null);
          }}
        />
      )}

      {/* Endpoint Create / Edit Modal */}
      {epDraft && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-sm p-4"
          role="dialog"
          aria-modal="true"
          aria-label={epModalMode === "create" ? t("models.epModalCreate") : t("models.epModalEdit")}
        >
          <GlassCard className="w-full max-w-lg p-4 flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">
                {epModalMode === "create"
                  ? `${t("models.epModalCreate")} (${epDraft.kind.toUpperCase()})`
                  : `${t("models.epModalEdit")} (${epDraft.kind.toUpperCase()})`}
              </h3>
              <button
                type="button"
                onClick={() => setEpDraft(null)}
                aria-label={t("models.cancel")}
                className="opacity-70 hover:opacity-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {epModalMode === "create" && (
              <div className="flex flex-col gap-1">
                <span className="text-[10px] font-mono" style={{ color: "var(--text-muted)" }}>
                  {t("models.quickPresets")}
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {ENDPOINT_PRESETS[epDraft.kind].map((preset) => (
                    <button
                      key={preset.key}
                      type="button"
                      onClick={() =>
                        setEpDraft({
                          ...epDraft,
                          name: preset.name,
                          protocol: preset.protocol,
                          base_url: preset.base_url,
                          model: preset.model,
                          voice: epDraft.kind === "tts" ? preset.voice : "",
                        })
                      }
                      className="rounded-full border px-2.5 py-0.5 text-[11px] hover:border-cyan-400/60"
                      style={{
                        borderColor: "var(--border-glass)",
                        backgroundColor: "var(--bg-input)",
                      }}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="flex flex-col gap-1">
                <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                  {t("models.epName")}
                </span>
                <input
                  value={epDraft.name}
                  onChange={(e) => setEpDraft({ ...epDraft, name: e.target.value })}
                  className="rounded-xl border px-3 py-1.5 text-xs outline-none"
                  style={{
                    backgroundColor: "var(--bg-input)",
                    borderColor: "var(--border-glass)",
                  }}
                />
              </div>

              <div className="flex flex-col gap-1">
                <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                  {t("models.epProtocol")}
                </span>
                <select
                  value={epDraft.protocol}
                  onChange={(e) =>
                    setEpDraft({ ...epDraft, protocol: e.target.value as EndpointProtocol })
                  }
                  className="rounded-xl border px-2.5 py-1.5 text-xs outline-none"
                  style={{
                    backgroundColor: "var(--bg-input)",
                    borderColor: "var(--border-glass)",
                    color: "var(--text-primary)",
                  }}
                >
                  <option value="openai">OpenAI Compatible</option>
                  {epDraft.kind === "tts" && <option value="elevenlabs">ElevenLabs</option>}
                  {epDraft.kind === "stt" && <option value="deepgram">Deepgram</option>}
                  {epDraft.kind === "live" && <option value="realtime_ws">Realtime WebSocket</option>}
                </select>
              </div>

              <div className="sm:col-span-2 flex flex-col gap-1">
                <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                  {t("settings.endpointBaseUrl")}
                </span>
                <input
                  value={epDraft.base_url}
                  onChange={(e) => setEpDraft({ ...epDraft, base_url: e.target.value })}
                  className="rounded-xl border px-3 py-1.5 text-xs font-mono outline-none"
                  style={{
                    backgroundColor: "var(--bg-input)",
                    borderColor: "var(--border-glass)",
                  }}
                />
              </div>

              <div className="sm:col-span-2 flex flex-col gap-1">
                <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                  {t("settings.endpointApiKey")}
                </span>
                <div className="flex items-center gap-1.5">
                  <input
                    type={epShowKey ? "text" : "password"}
                    value={epDraft.api_key}
                    onChange={(e) => setEpDraft({ ...epDraft, api_key: e.target.value })}
                    className="flex-1 rounded-xl border px-3 py-1.5 text-xs font-mono outline-none"
                    style={{
                      backgroundColor: "var(--bg-input)",
                      borderColor: "var(--border-glass)",
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => setEpShowKey((v) => !v)}
                    className="p-1.5 rounded-xl border hover:border-purple-400/50"
                    style={{
                      borderColor: "var(--border-glass)",
                      backgroundColor: "var(--bg-elevated)",
                    }}
                  >
                    {epShowKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>

              <div className={clsx("flex flex-col gap-1", epDraft.kind === "stt" && "sm:col-span-2")}>
                <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                  {t("settings.endpointModel")}
                </span>
                <input
                  value={epDraft.model}
                  onChange={(e) => setEpDraft({ ...epDraft, model: e.target.value })}
                  className="rounded-xl border px-3 py-1.5 text-xs font-mono outline-none"
                  style={{
                    backgroundColor: "var(--bg-input)",
                    borderColor: "var(--border-glass)",
                  }}
                />
              </div>

              {epDraft.kind === "tts" && (
                <div className="flex flex-col gap-1">
                  <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                    {t("settings.endpointVoice")}
                  </span>
                  <input
                    value={epDraft.voice}
                    onChange={(e) => setEpDraft({ ...epDraft, voice: e.target.value })}
                    className="rounded-xl border px-3 py-1.5 text-xs font-mono outline-none"
                    style={{
                      backgroundColor: "var(--bg-input)",
                      borderColor: "var(--border-glass)",
                    }}
                  />
                </div>
              )}
            </div>

            {epModalTest && (
              <div
                className={clsx(
                  "rounded-xl border px-3 py-1.5 text-xs font-mono",
                  epModalTest.ok
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                    : "border-rose-500/40 bg-rose-500/10 text-rose-300"
                )}
              >
                {epModalTest.ok
                  ? `HTTP ${epModalTest.status_code} · ${epModalTest.latency_ms}ms`
                  : `ERR ${epModalTest.status_code || ""}: ${epModalTest.detail}`}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="flex items-center gap-2">
                {epModalMode === "edit" && (
                  <button
                    type="button"
                    onClick={handleDeleteEndpointModal}
                    className="inline-flex items-center gap-1 rounded-xl border border-rose-500/50 bg-rose-500/15 px-3 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-500/25"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    {t("profiles.delete")}
                  </button>
                )}
                <button
                  type="button"
                  disabled={epTesting || !epDraft.base_url.trim()}
                  onClick={handleTestEndpointModal}
                  className="inline-flex items-center gap-1 rounded-xl border px-3 py-1.5 text-xs font-medium hover:border-cyan-400/50 disabled:opacity-40"
                  style={{
                    borderColor: "var(--border-glass)",
                    backgroundColor: "var(--bg-elevated)",
                  }}
                >
                  {epTesting ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Zap className="w-3.5 h-3.5" />
                  )}
                  {t("models.test")}
                </button>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setEpDraft(null)}
                  className="rounded-xl border px-3 py-1.5 text-xs"
                  style={{ borderColor: "var(--border-glass)" }}
                >
                  {t("models.cancel")}
                </button>
                <button
                  type="button"
                  disabled={!epDraft.base_url.trim()}
                  onClick={handleSaveEndpointModal}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-cyan-400/60 bg-cyan-500/20 px-3.5 py-1.5 text-xs font-semibold text-cyan-200 disabled:opacity-40"
                >
                  <Check className="w-3.5 h-3.5" />
                  {t("settings.save")}
                </button>
              </div>
            </div>
          </GlassCard>
        </div>
      )}

      <ModelHubModal
        renderTtsFamily={renderTtsFamily}
        translate={t}
        open={hubModalKind !== null}
        kind={hubModalKind ?? "tts"}
        opensOllama={hubModalKind === "llm" && settings.llm_source === "ollama"}
        activeOllamaModel={settings.llm_source === "ollama" ? settings.active_llm_model : undefined}
        onApplyOllamaCloud={(model) => onSaveSettings({ ...settings, llm_source: "ollama", active_llm_model: model })}
        baseUrl={baseUrl}
        catalog={catalog}
        downloads={downloads}
        vram={vram}
        installedLanguages={settings.installed_languages}
        onClose={() => setHubModalKind(null)}
        onRefreshCatalog={refreshCatalog}
        onActiveTtsModelChange={onActiveTtsModelChange}
        onRequestRemove={(entry, quantId) => {
          setRemoveTarget(entry);
          setRemoveQuantId(quantId ?? null);
        }}
        onActivateQuant={async (modelId, quantId) => {
          if (hubModalKind === "stt") {
            await onSaveSettings({ ...settings, active_stt_model: `${modelId}-${quantId}` });
          } else if (hubModalKind === "live") {
            await onSaveSettings({
              ...settings,
              live_source: "local",
              active_live_model: modelId,
              active_live_quant: quantId,
            });
          } else if (hubModalKind === "llm") {
            await onSaveSettings({
              ...settings,
              llm_source: "local",
              active_llm_model: modelId,
            });
          } else {
            await onSaveSettings({ ...settings, active_tts_model: `${modelId}-${quantId}` });
          }
        }}
        activeModelId={
          hubModalKind === "stt"
            ? settings.active_stt_model
            : hubModalKind === "live"
              ? settings.active_live_model || ""
              : hubModalKind === "llm"
                ? settings.active_llm_model || ""
                : settings.active_tts_model
        }
        onInstalledLanguagesChange={(next) => {
          void onSaveSettings({ ...settings, installed_languages: next });
        }}
      />

      {/* Remove Model Confirmation Modal */}
      {removeTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-sm p-4"
          role="dialog"
          aria-modal="true"
          aria-label={t("models.removeConfirmTitle")}
        >
          <GlassCard className="w-full max-w-sm p-4 flex flex-col gap-3">
            <h3 className="text-sm font-semibold">{t("models.removeConfirmTitle")}</h3>
            <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
              {removeTarget.name}
              {removableQuants.length === 0 && <><br />{t("models.removeConfirmBody")}</>}
            </p>
            {removableQuants.length > 0 && (
              <div className="flex flex-col gap-2">
                <label htmlFor="model-remove-quant" className="text-xs font-medium">{t("models.removeQuantLabel")}</label>
                <select id="model-remove-quant" className="h-9 rounded-xl border border-white/15 px-2 text-xs" style={{ background: "var(--bg-input)" }}
                  value={removeQuantId ?? ""} disabled={busyKey === "rm-" + removeTarget.id} onChange={(e) => setRemoveQuantId(e.currentTarget.value || null)}>
                  <option value="" disabled>{t("models.removeQuantPlaceholder")}</option>
                  {removableQuants.map(q => <option key={q.id} value={q.id}>{q.id} · {formatDiskSize(q.disk_mb)}</option>)}
                </select>
              </div>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setRemoveTarget(null);
                  setRemoveQuantId(null);
                }}
                className="rounded-xl border px-3 py-1.5 text-xs"
                style={{ borderColor: "var(--border-glass)" }}
              >
                {t("models.cancel")}
              </button>
              <button
                type="button"
                disabled={busyKey === "rm-" + removeTarget.id || invalidRemoval}
                onClick={confirmRemove}
                className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/60 bg-rose-500/20 px-3.5 py-1.5 text-xs font-semibold text-rose-200"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {t("models.confirmRemove")}
              </button>
            </div>
          </GlassCard>
        </div>
      )}
      </div>
      {floatingTtsHub && (
        <div className="pointer-events-none flex shrink-0 justify-end px-1 pb-2 pt-1">
        <button
          type="button"
          onClick={() => setHubModalKind("tts")}
          title={t("models.tabHub")}
          aria-label={t("models.tabHub")}
          className="pointer-events-auto inline-flex items-center justify-center h-11 w-11 rounded-full border hover:border-cyan-400/60 text-cyan-300 transition-colors"
          style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-elevated)" }}
        >
          <Plus className="h-5 w-5" />
        </button>
        </div>
      )}
    </div>
  );
};
