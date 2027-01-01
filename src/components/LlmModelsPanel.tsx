import { CatalogModelCard } from "./CatalogModelCard";
import { ModelLanguagesPill } from "./ModelLanguagesPill";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Cpu,
  Download,
  Globe,
  Loader2,
  Plus,
  Power,
  RefreshCw,
  Trash2,
  Zap,
} from "lucide-react";
import { clsx } from "clsx";
import { useI18n } from "../i18n";
import {
  cancelModelDownload,
  deleteOllamaModel,
  fetchLlmModels,
  fetchOllamaPulls,
  installManagedRuntime,
  loadBuiltinLlm,
  registerGgufInOllama,

  startOllamaPull,
  unloadLlm,
} from "../services/api";
import type {
  AppSettings,
  CatalogModelEntry,
  DownloadJob,
  ExternalEndpointConfig,
  LlmModelItem,
  LlmProviderStatus,
  LlmSourceMode,
  ManagedRuntimeStatus,
  OllamaPullJob,
  VramStatus,
} from "../types";
import { GlassCard } from "./GlassCard";
import { StudioSelect } from "./StudioSelect";
import { LMStudioDownloadPanel, normalizeOllamaReference, OllamaInstallLink } from "./ProviderModelDownloads";

interface LlmModelsPanelProps {
  baseUrl: string;
  settings: AppSettings;
  models: CatalogModelEntry[];
  downloads: DownloadJob[];
  vram: VramStatus | null;
  llamaCpp: ManagedRuntimeStatus | null;
  providers: Record<LlmSourceMode, LlmProviderStatus> | null;
  endpoints: ExternalEndpointConfig[];
  searchQuery: string;
  onSaveSettings: (next: AppSettings) => Promise<void>;
  onRefresh: () => Promise<void>;
  onOpenHub: () => void;
  onAddEndpoint: () => void;
  onEditEndpoint: (ep: ExternalEndpointConfig) => void;
  onRequestRemove: (entry: CatalogModelEntry, quantId?: string) => void;
}

const LLM_SOURCES: LlmSourceMode[] = ["local", "ollama", "lmstudio", "endpoint"];

function fitBadge(vramMib: number, totalVramMib: number) {
  if (!totalVramMib || !vramMib) return null;
  const headroom = totalVramMib - 512;
  if (vramMib <= Math.floor(headroom * 0.78)) return "optimal" as const;
  if (vramMib <= headroom) return "tight" as const;
  return "cpu_only" as const;
}

export const LlmModelsPanel: React.FC<LlmModelsPanelProps> = ({
  baseUrl,
  settings,
  models,
  downloads,
  vram,
  llamaCpp,
  providers,
  endpoints,
  searchQuery,
  onSaveSettings,
  onRefresh,
  onOpenHub,
  onAddEndpoint,
  onEditEndpoint,
  onRequestRemove,
}) => {
  const { t } = useI18n();
  const activeSource: LlmSourceMode = settings.llm_source || "local";
  const [quantPick, setQuantPick] = useState<Record<string, string>>({});
  const [externalModels, setExternalModels] = useState<LlmModelItem[]>([]);
  const [ollamaPulls, setOllamaPulls] = useState<OllamaPullJob[]>([]);
  const [pullName, setPullName] = useState("");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [probeVersion, setProbeVersion] = useState(0);
  const [ollamaProbe, setOllamaProbe] = useState<{ phase: "checking" | "failed" | "ready"; status?: LlmProviderStatus }>({ phase: "checking" });
  useEffect(() => {
    if (activeSource !== "ollama" || !baseUrl) return;
    const controller = new AbortController();
    let disposed = false;
    setOllamaProbe({ phase: "checking" });
    const timeout = window.setTimeout(() => controller.abort(), 12000);
    fetch(baseUrl + "/api/llm/providers", { signal: controller.signal })
      .then(r => { if (!r.ok) throw new Error("Provider status unavailable"); return r.json(); })
      .then((result: { providers?: { ollama?: LlmProviderStatus } }) => {
        const status = result.providers?.ollama;
        if (!status || typeof status.reachable !== "boolean") throw new Error("Ollama status unavailable");
        if (!disposed) setOllamaProbe({ phase: "ready", status });
      })
      .catch(() => { if (!disposed) setOllamaProbe({ phase: "failed" }); })
      .finally(() => window.clearTimeout(timeout));
    return () => { disposed = true; window.clearTimeout(timeout); controller.abort(); };
  }, [activeSource, baseUrl, settings.ollama_base_url, probeVersion]);

  const loadProviderModels = useCallback(async () => {
    if (!baseUrl || (activeSource !== "ollama" && activeSource !== "lmstudio")) return;
    try {
      const list = await fetchLlmModels(baseUrl, activeSource);
      setExternalModels(list);
      if (activeSource === "ollama") {
        const jobs = await fetchOllamaPulls(baseUrl).catch(() => []);
        setOllamaPulls(jobs);
      }
    } catch {
      setExternalModels([]);
    }
  }, [baseUrl, activeSource]);

  useEffect(() => {
    void loadProviderModels();
  }, [loadProviderModels]);

  async function requestOllamaPull() {
    setError(null);
    try {
      const model = normalizeOllamaReference(pullName);
      if (!model) { setError(t("models.ollamaVariantPlaceholder")); return; }
      await startOllamaPull(baseUrl, model);
      setPullName("");
      await loadProviderModels();
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  }

  const hasActivePull = ollamaPulls.some(
    (j) => j.status === "queued" || j.status === "downloading"
  );
  useEffect(() => {
    if (!hasActivePull) return;
    const timer = window.setInterval(() => void loadProviderModels(), 1000);
    return () => window.clearInterval(timer);
  }, [hasActivePull, loadProviderModels]);

  const activeJobFor = (modelId: string) =>
    downloads.find(
      (d) => d.model_id === modelId && (d.status === "queued" || d.status === "downloading")
    );

  const visibleBuiltin = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return models.filter((m) => {
      if (!m.installed && m.installed_quants.length === 0) return false;
      if (!q) return true;
      return (
        m.name.toLowerCase().includes(q) ||
        m.family_name.toLowerCase().includes(q) ||
        m.repo_id.toLowerCase().includes(q)
      );
    });
  }, [models, searchQuery]);

  const filteredExternal = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return externalModels;
    return externalModels.filter((m) => m.name.toLowerCase().includes(q) || m.family.toLowerCase().includes(q));
  }, [externalModels, searchQuery]);

  const installJob = llamaCpp?.install_job;
  const runtimeBusy =
    busyKey === "runtime" ||
    (installJob && ["queued", "downloading", "verifying", "extracting"].includes(installJob.status));

  const ollamaStatus = activeSource === "ollama" ? ollamaProbe.status : providers?.ollama;
  const detectingOllama = !baseUrl || ollamaProbe.phase === "checking";
  const showOllamaInstaller = !detectingOllama && ollamaProbe.phase === "ready" && ollamaStatus?.reachable === false && ollamaStatus.installed === false;
  const lmStudioStatus = providers?.lmstudio;

  const sourceLabel = (s: LlmSourceMode) => {
    if (s === "ollama") return t("models.sourceOllama");
    if (s === "lmstudio") return t("models.sourceLmStudio");
    if (s === "endpoint") return t("models.sourceExternal");
    return t("models.sourceBuiltin");
  };

  return (
    <GlassCard translucent className="models-section-shell p-4 flex flex-col gap-3">
      {/* Sub-source segmented pill */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          className="inline-flex items-center p-0.5 rounded-full border"
          style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-input)" }}
        >
          {LLM_SOURCES.map((src) => {
            const active = activeSource === src;
            return (
              <button
                key={src}
                type="button"
                onClick={() => {
                  setError(null);
                  setNotice(null);
                  void onSaveSettings({ ...settings, llm_source: src });
                }}
                className={clsx(
                  "rounded-full px-3 py-1 text-xs font-medium transition-colors",
                  active
                    ? "bg-purple-500/25 text-purple-100 border border-purple-400/50"
                    : "border border-transparent opacity-70 hover:opacity-100"
                )}
              >
                {sourceLabel(src)}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => {
            void onRefresh();
            void loadProviderModels();
          }}
          className="inline-flex items-center justify-center w-8 h-8 rounded-full border hover:border-cyan-400/50 transition-colors"
          style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-input)" }}
        >
          <RefreshCw className="w-3.5 h-3.5" />
        </button>
      </div>

      {notice && (
        <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
          {notice}
        </div>
      )}
      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          {error}
        </div>
      )}

      {/* BUILT-IN GGUF (llama.cpp) */}
      {activeSource === "local" && (
        <div className="flex flex-col gap-3">
          <div
            className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border px-3.5 py-2.5"
            style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-input)" }}
          >
            <div className="flex flex-wrap items-center gap-2">
              <Cpu className="w-4 h-4 text-purple-400" />
              <span className="text-xs font-semibold">llama.cpp</span>
              {llamaCpp?.binary_ready ? (
                <span className="rounded-full px-2 py-0.5 text-[10px] font-mono bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
                  {t("models.runtimeReady")}
                  {llamaCpp.binary_tag ? ` · ${llamaCpp.binary_tag}` : ""}
                </span>
              ) : (
                <span className="rounded-full px-2 py-0.5 text-[10px] font-mono bg-amber-500/15 text-amber-300 border border-amber-500/35">
                  {t("models.runtimeMissing")}
                </span>
              )}
              {llamaCpp?.running && llamaCpp.model_id && (
                <span className="rounded-full px-2 py-0.5 text-[10px] font-mono bg-cyan-500/15 text-cyan-200 border border-cyan-500/35">
                  {llamaCpp.model_id} · {llamaCpp.device?.toUpperCase()}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              {llamaCpp?.running && (
                <button
                  type="button"
                  onClick={() => void unloadLlm(baseUrl, { provider: "local" }).then(onRefresh)}
                  className="inline-flex items-center gap-1.5 rounded-full border border-rose-500/40 bg-rose-500/15 px-3 py-1 text-[11px] font-medium text-rose-200"
                >
                  <Power className="w-3 h-3" />
                  {t("models.ejectLlm")}
                </button>
              )}
              {!llamaCpp?.binary_ready && (
                <button
                  type="button"
                  disabled={!!runtimeBusy}
                  onClick={async () => {
                    setBusyKey("runtime");
                    setError(null);
                    try {
                      await installManagedRuntime(baseUrl, "llama.cpp");
                      await onRefresh();
                    } catch (err) {
                      setError(err instanceof Error ? err.message : String(err));
                    } finally {
                      setBusyKey(null);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-full border border-cyan-400/50 bg-cyan-500/15 px-3 py-1 text-[11px] font-medium text-cyan-200 disabled:opacity-45"
                >
                  {runtimeBusy ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <Download className="w-3 h-3" />
                  )}
                  {runtimeBusy
                    ? `${t("models.runtimeInstalling")}${installJob ? ` ${installJob.progress}%` : ""}`
                    : t("models.runtimeInstall")}
                </button>
              )}
            </div>
          </div>

          <div className="models-card-grid grid gap-3">
            {visibleBuiltin.map((entry) => {
              const job = activeJobFor(entry.id);
              const localQuants = entry.quants.filter(q => entry.installed_quants.includes(q.id) ||
                (entry.installed && entry.installed_quant === q.id));
              const picked = quantPick[entry.id];
              const defaultQuant =
                (localQuants.some(q => q.id === picked) ? picked : undefined) ||
                (localQuants.some(q => q.id === entry.installed_quant) ? entry.installed_quant : undefined) ||
                localQuants.find((q) => q.recommended)?.id ||
                localQuants[0]?.id ||
                "";
              const chosenQ = localQuants.find((q) => q.id === defaultQuant) || localQuants[0];
              const fit = fitBadge(chosenQ?.vram_mib ?? entry.vram_mib, vram?.total_mib ?? 0);
              const isLoaded = llamaCpp?.running && llamaCpp.model_id === entry.id;
              const isActive = settings.active_llm_model === entry.id && activeSource === "local";
              const hasQuant = localQuants.some(q => q.id === defaultQuant) || (entry.installed && entry.custom);

              return (
                <CatalogModelCard
                  key={entry.id}
                  className={clsx(
                    "transition-colors",
                    (isLoaded || isActive) && "ring-1 ring-purple-400/50"
                  )}
                  style={{
                    borderColor: isLoaded || isActive ? "var(--border-neon)" : "var(--border-glass)",
                    backgroundColor: "var(--bg-input)",
                  }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold truncate">{entry.name}</div>{(isActive || entry.installed) && <div className="mt-1 text-[11px] font-medium text-emerald-400">{t(isActive ? "models.active" : "models.installedBadge")}</div>}
                      <div className="text-[11px] font-mono truncate" style={{ color: "var(--text-muted)" }}>
                        {entry.repo_id}
                      </div>
                    </div>
                    {fit && (
                      <span
                        className={clsx(
                          "shrink-0 rounded-full px-2 py-0.5 text-[10px] font-mono border",
                          fit === "optimal" && "border-emerald-500/35 bg-emerald-500/15 text-emerald-300",
                          fit === "tight" && "border-amber-500/35 bg-amber-500/15 text-amber-300",
                          fit === "cpu_only" && "border-rose-500/35 bg-rose-500/15 text-rose-300"
                        )}
                      >
                        {fit === "optimal"
                          ? t("models.vramOptimal")
                          : fit === "tight"
                            ? t("models.vramTight")
                            : t("models.vramCpuOnly")}
                      </span>
                    )}
                  </div>

                  <ModelLanguagesPill languages={entry.capabilities?.languages} />
                  {localQuants.length > 0 && (
                    <StudioSelect
                      value={defaultQuant}
                      options={localQuants.map((q) => ({
                        value: q.id,
                        label: q.id,
                        subtitle: `${q.disk_mb >= 1024 ? `${(q.disk_mb / 1024).toFixed(1)} GB` : `${q.disk_mb} MB`}${entry.installed_quants.includes(q.id) ? " · OK" : ""}`,
                        statusColor: entry.installed_quants.includes(q.id) ? "emerald" : "muted",
                      }))}
                      onChange={(q) => setQuantPick((prev) => ({ ...prev, [entry.id]: q }))}
                      leadingIcon={<Cpu className="w-3.5 h-3.5" />}
                      minMenuWidth={180}
                    />
                  )}

                  {job ? (
                    <div className="flex flex-col gap-1.5 mt-auto">
                      <div className="flex items-center justify-between text-[11px] font-mono">
                        <span className="text-cyan-300">
                          {t("models.downloading")} {job.progress}%
                        </span>
                        <button
                          type="button"
                          onClick={() => void cancelModelDownload(baseUrl, job.job_id).then(onRefresh)}
                          className="text-rose-300"
                        >
                          {t("models.cancel")}
                        </button>
                      </div>
                      <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
                        <div
                          className="h-full bg-gradient-to-r from-purple-500 to-cyan-400 transition-all duration-200"
                          style={{ width: `${job.progress}%` }}
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-1.5 mt-auto pt-1">
                      <div className="flex items-center gap-2">
                        {hasQuant ? (
                          <button
                            type="button"
                            disabled={busyKey === `load-${entry.id}`}
                            onClick={async () => {
                              setBusyKey(`load-${entry.id}`);
                              setError(null);
                              try {
                                await loadBuiltinLlm(baseUrl, {
                                  model_id: entry.id,
                                  quant_id: defaultQuant,
                                  device: settings.llm_device || "gpu",
                                });
                                await onSaveSettings({ ...settings, llm_source: "local", active_llm_model: entry.id });
                                await onRefresh();
                              } catch (err) {
                                setError(err instanceof Error ? err.message : String(err));
                              } finally {
                                setBusyKey(null);
                              }
                            }}
                            className="flex-1 h-8 rounded-full border border-purple-400/50 bg-purple-500/20 text-xs font-medium text-purple-100 disabled:opacity-40"
                          >
                            {isLoaded ? t("models.running") : t("models.load")}
                          </button>
                        ) : (
                          <button type="button" onClick={onOpenHub} className="flex-1 h-8 rounded-full border border-cyan-400/50 bg-cyan-500/15 text-xs text-cyan-200">{t("models.exploreHub")}</button>
                        )}
                        {entry.removable && (
                          <button
                            type="button"
                            onClick={() => onRequestRemove(entry, entry.custom ? undefined : defaultQuant)}
                            className="w-8 h-8 rounded-full border flex items-center justify-center text-rose-300/80 hover:border-rose-500/50"
                            style={{ borderColor: "var(--border-glass)" }}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>

                      {hasQuant && ollamaStatus?.reachable && (
                        <button
                          type="button"
                          disabled={busyKey === `reg-${entry.id}`}
                          onClick={async () => {
                            setBusyKey(`reg-${entry.id}`);
                            setError(null);
                            setNotice(null);
                            try {
                              const tag = `${entry.id}-${defaultQuant}`.toLowerCase();
                              await registerGgufInOllama(baseUrl, {
                                name: tag,
                                model_id: entry.id,
                                quant_id: defaultQuant,
                              });
                              setNotice(`${t("models.ollamaRegisterSuccess")}: ${tag}`);
                              await onRefresh();
                            } catch (err) {
                              setError(err instanceof Error ? err.message : String(err));
                            } finally {
                              setBusyKey(null);
                            }
                          }}
                          className="h-7 rounded-full border border-white/15 bg-white/5 text-[11px] font-medium hover:border-emerald-400/50 text-emerald-300 disabled:opacity-40"
                        >
                          {t("models.ollamaRegisterGguf")}
                        </button>
                      )}
                    </div>
                  )}
                </CatalogModelCard>
              );
            })}

            <button
              type="button"
              onClick={onOpenHub}
              className="model-add-card rounded-2xl border border-dashed p-4 flex flex-col items-center justify-center gap-2 transition-colors hover:border-cyan-400/60 text-cyan-300/85"
              style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-input)" }}
            >
              <div className="w-9 h-9 rounded-full border border-cyan-400/40 bg-cyan-500/10 flex items-center justify-center">
                <Plus className="w-4 h-4" />
              </div>
              <span className="text-xs font-medium">{t("models.exploreHub")}</span>
            </button>
          </div>
        </div>
      )}

      {/* OLLAMA */}
      {activeSource === "ollama" && (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span role="status"
              className={clsx(
                "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-mono border",
                ollamaStatus?.reachable
                  ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-300"
                  : detectingOllama ? "border-white/15 opacity-80" : "border-rose-500/35 bg-rose-500/10 text-rose-300"
              )}
            >
              {detectingOllama && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
              {t(detectingOllama ? "models.ollamaDetecting" : ollamaProbe.phase === "failed" || (ollamaStatus?.installed === undefined && !ollamaStatus?.reachable) ? "models.ollamaDetectionUnavailable" : ollamaStatus?.reachable ? "models.ollamaConnected" : ollamaStatus?.installed ? "models.ollamaStartApp" : "models.ollamaNotDetected")} ·{" "}
              {settings.ollama_base_url || "http://127.0.0.1:11434"}
            </span>
            {showOllamaInstaller && <OllamaInstallLink href={ollamaStatus?.installer_url} />}
            <button type="button" disabled={detectingOllama} onClick={() => { setProbeVersion(v => v + 1); void loadProviderModels(); }} className="rounded-full border border-white/15 px-3 py-1.5 text-xs">{t("models.llmCheckConnection")}</button>
            <button type="button" onClick={onOpenHub} className="rounded-full border border-white/15 px-3 py-1.5 text-xs">{t("models.tabHub")}</button>
            <div className="flex-1 min-w-[200px] flex gap-2">
              <input
                value={pullName}
                onChange={(e) => setPullName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && pullName.trim() && ollamaStatus?.reachable) {
                    void requestOllamaPull();
                  }
                }}
                placeholder={t("models.ollamaVariantPlaceholder")}
                className="flex-1 h-8 rounded-full border px-3 text-xs font-mono outline-none"
                style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-input)" }}
              />
              <button
                type="button"
                disabled={!ollamaStatus?.reachable || !pullName.trim()}
                onClick={async () => {
                  setError(null);
                  try {
                    await requestOllamaPull();
                  } catch (err) {
                    setError(err instanceof Error ? err.message : String(err));
                  }
                }}
                className="h-8 px-3.5 rounded-full border border-cyan-400/50 bg-cyan-500/15 text-xs font-medium text-cyan-200 disabled:opacity-35"
              >
                {t("models.ollamaPullBtn")}
              </button>
            </div>
          </div>

          {ollamaPulls
            .filter((j) => j.status === "queued" || j.status === "downloading")
            .map((j) => (
              <div
                key={j.job_id}
                className="rounded-xl border p-2.5 flex flex-col gap-1"
                style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-input)" }}
              >
                <div className="flex justify-between text-[11px] font-mono">
                  <span className="text-cyan-300">{j.model}</span>
                  <span>
                    {j.detail} · {j.progress}%
                  </span>
                </div>
                <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
                  <div className="h-full bg-cyan-400" style={{ width: `${j.progress}%` }} />
                </div>
              </div>
            ))}

          <div className="models-card-grid grid gap-3">
            {filteredExternal.map((m) => {
              const isSelected = settings.llm_source === "ollama" && settings.active_llm_model === m.id;
              return (
                <CatalogModelCard
                  key={m.id}
                  className={clsx(
                    "transition-colors",
                    isSelected && "ring-1 ring-purple-400/50"
                  )}
                  style={{
                    borderColor: isSelected ? "var(--border-neon)" : "var(--border-glass)",
                    backgroundColor: "var(--bg-input)",
                  }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold truncate">{m.name}</div>
                      <div className="text-[10px] font-mono" style={{ color: "var(--text-muted)" }}>
                        {[m.parameter_size, m.quant, m.size_mb ? `${(m.size_mb / 1024).toFixed(1)} GB` : ""]
                          .filter(Boolean)
                          .join(" · ")}
                      </div>
                    </div>
                    {m.state === "loaded" && (
                      <span className="shrink-0 rounded-full px-2 py-0.5 text-[10px] font-mono border border-emerald-500/35 bg-emerald-500/15 text-emerald-300">
                        {m.vram_mib ? `${m.vram_mib} MiB` : t("models.lmStudioLoaded")}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 mt-auto">
                    <button
                      type="button"
                      onClick={() =>
                        void onSaveSettings({ ...settings, llm_source: "ollama", active_llm_model: m.id })
                      }
                      className={clsx(
                        "flex-1 h-7 rounded-full border text-[11px] font-medium",
                        isSelected
                          ? "border-purple-400/60 bg-purple-500/20 text-purple-200"
                          : "border-white/15 bg-white/5 hover:border-cyan-400/45"
                      )}
                    >
                      {isSelected ? t("models.active") : t("models.select")}
                    </button>
                    {m.state === "loaded" && (
                      <button
                        type="button"
                        onClick={() =>
                          void unloadLlm(baseUrl, { provider: "ollama", model: m.id }).then(() => {
                            void loadProviderModels();
                            void onRefresh();
                          })
                        }
                        className="w-7 h-7 rounded-full border border-amber-500/40 bg-amber-500/10 flex items-center justify-center text-amber-200"
                      >
                        <Power className="w-3 h-3" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        void deleteOllamaModel(baseUrl, m.id).then(() => {
                          void loadProviderModels();
                          void onRefresh();
                        })
                      }
                      className="w-7 h-7 rounded-full border flex items-center justify-center text-rose-300/80 hover:border-rose-500/50"
                      style={{ borderColor: "var(--border-glass)" }}
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </CatalogModelCard>
              );
            })}
            <button type="button" onClick={onOpenHub}
              className="model-add-card min-w-0 rounded-2xl border border-dashed p-3 flex flex-col items-center justify-center gap-2 transition-colors text-cyan-300/85 hover:text-cyan-200 hover:border-cyan-400/60"
              style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-input)" }}>
              <span className="flex h-8 w-8 items-center justify-center rounded-full border border-cyan-400/40 bg-cyan-500/10"><Plus className="h-4 w-4" /></span>
              <span className="text-xs font-medium">{t("models.tabHub")}</span>
            </button>
          </div>
        </div>
      )}

      {/* LM STUDIO */}
      {activeSource === "lmstudio" && (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span
              className={clsx(
                "rounded-full px-2.5 py-1 text-[11px] font-mono border",
                lmStudioStatus?.reachable
                  ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-300"
                  : "border-rose-500/35 bg-rose-500/10 text-rose-300"
              )}
            >
              {lmStudioStatus?.reachable ? t("models.ollamaConnected") : t("models.ollamaOffline")} ·{" "}
              {settings.lmstudio_base_url || "http://127.0.0.1:1234"}
            </span>
            <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>
              <button type="button" onClick={() => { void onRefresh(); void loadProviderModels(); }} className="rounded-full border border-white/15 px-3 py-1.5 text-xs">{t("models.llmCheckConnection")}</button>
            </span>
          </div>

          <LMStudioDownloadPanel baseUrl={baseUrl} connected={!!lmStudioStatus?.reachable} onDone={loadProviderModels} />
          {lmStudioStatus?.reachable && externalModels.length === 0 && <p className="text-xs opacity-70">{t("models.llmOnlineEmpty")}</p>}

          <div className="models-card-grid grid gap-2.5">
            {filteredExternal.map((m) => {
              const isSelected = settings.llm_source === "lmstudio" && settings.active_llm_model === m.id;
              return (
                <CatalogModelCard
                  key={m.id}
                  className={clsx(
                    "transition-colors",
                    isSelected && "ring-1 ring-purple-400/50"
                  )}
                  style={{
                    borderColor: isSelected ? "var(--border-neon)" : "var(--border-glass)",
                    backgroundColor: "var(--bg-input)",
                  }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold truncate">{m.name}</div>
                      <div className="text-[10px] font-mono" style={{ color: "var(--text-muted)" }}>
                        {[m.family, m.quant].filter(Boolean).join(" · ") || "LM Studio"}
                      </div>
                    </div>
                    <span
                      className={clsx(
                        "shrink-0 rounded-full px-2 py-0.5 text-[10px] font-mono border",
                        m.state === "loaded"
                          ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-300"
                          : "border-white/15 text-slate-300"
                      )}
                    >
                      {m.state === "loaded" ? t("models.lmStudioLoaded") : t("models.lmStudioDownloaded")}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      void onSaveSettings({ ...settings, llm_source: "lmstudio", active_llm_model: m.id })
                    }
                    className={clsx(
                      "h-7 rounded-full border text-[11px] font-medium mt-auto",
                      isSelected
                        ? "border-purple-400/60 bg-purple-500/20 text-purple-200"
                        : "border-white/15 bg-white/5 hover:border-cyan-400/45"
                    )}
                  >
                    {isSelected ? t("models.active") : t("models.select")}
                  </button>
                </CatalogModelCard>
              );
            })}
          </div>
        </div>
      )}

      {/* EXTERNAL OPENAI-COMPATIBLE ENDPOINTS */}
      {activeSource === "endpoint" && (
        <div className="models-card-grid grid gap-3">
          {endpoints.map((ep) => {
            const isSelected = settings.active_llm_endpoint_id === ep.id;
            return (
              <CatalogModelCard
                key={ep.id}
                className={clsx(
                  "transition-colors",
                  isSelected && "ring-1 ring-emerald-400/50"
                )}
                style={{
                  borderColor: isSelected ? "rgba(16,185,129,0.5)" : "var(--border-glass)",
                  backgroundColor: "var(--bg-input)",
                }}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <Globe className="w-4 h-4 text-emerald-400 shrink-0" />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold truncate">{ep.name}</div>
                    <div className="text-[10px] font-mono truncate" style={{ color: "var(--text-muted)" }}>
                      {ep.model}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 mt-auto">
                  <button
                    type="button"
                    onClick={() =>
                      void onSaveSettings({ ...settings, llm_source: "endpoint", active_llm_endpoint_id: ep.id })
                    }
                    className={clsx(
                      "flex-1 h-7 rounded-full border text-[11px] font-medium",
                      isSelected
                        ? "border-emerald-400/60 bg-emerald-500/20 text-emerald-200"
                        : "border-white/15 bg-white/5"
                    )}
                  >
                    {isSelected ? t("models.active") : t("models.select")}
                  </button>
                  <button
                    type="button"
                    onClick={() => onEditEndpoint(ep)}
                    className="h-7 px-2.5 rounded-full border text-[11px]"
                    style={{ borderColor: "var(--border-glass)" }}
                  >
                    <Zap className="w-3 h-3" />
                  </button>
                </div>
              </CatalogModelCard>
            );
          })}
          <button
            type="button"
            onClick={onAddEndpoint}
            className="min-h-[112px] rounded-2xl border border-dashed p-3 flex flex-col items-center justify-center gap-1.5 hover:border-emerald-400/50 text-emerald-300/85"
            style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-input)" }}
          >
            <Plus className="w-4 h-4" />
            <span className="text-xs font-medium">{t("models.addEndpoint")}</span>
          </button>
        </div>
      )}
    </GlassCard>
  );
};
