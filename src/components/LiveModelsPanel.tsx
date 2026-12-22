import { CatalogModelCard } from "./CatalogModelCard";
import { liveFit, liveQuantOptions } from "../utils/liveQuants";
import React, { useMemo } from "react";
import { Cpu, Download, Loader2, Plus, Power, Radio, Trash2 } from "lucide-react";
import { clsx } from "clsx";
import { useI18n } from "../i18n";
import {
  cancelModelDownload,
  ejectWorker,
  installManagedRuntime,
  startModelDownload,
  uninstallSpeechCpp,
} from "../services/api";
import type {
  AppSettings,
  CatalogModelEntry,
  DownloadJob,
  ManagedRuntimeStatus,
  VramStatus,
} from "../types";
import { GlassCard } from "./GlassCard";
import { StudioSelect } from "./StudioSelect";

interface LiveModelsPanelProps {
  baseUrl: string;
  settings: AppSettings;
  models: CatalogModelEntry[];
  downloads: DownloadJob[];
  vram: VramStatus | null;
  speechCpp: ManagedRuntimeStatus | null;
  searchQuery: string;
  filterMode: "all" | "installed";
  onSaveSettings: (next: AppSettings) => Promise<void>;
  onRefresh: () => Promise<void>;
  onOpenHub: () => void;
  onRequestRemove: (entry: CatalogModelEntry, quantId?: string) => void;
}

export const LiveModelsPanel: React.FC<LiveModelsPanelProps> = ({
  baseUrl,
  settings,
  models,
  downloads,
  vram,
  speechCpp,
  searchQuery,
  filterMode,
  onSaveSettings,
  onRefresh,
  onOpenHub,
  onRequestRemove,
}) => {
  const { t } = useI18n();
  const [quantPick, setQuantPick] = React.useState<Record<string, string>>({});
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [confirmEngineRemoval, setConfirmEngineRemoval] = React.useState(false);

  const activeJobFor = (modelId: string) =>
    downloads.find(
      (d) => d.model_id === modelId && (d.status === "queued" || d.status === "downloading")
    );

  const visibleModels = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return models.filter((m) => {
      if (filterMode === "installed" && !m.installed && !activeJobFor(m.id)) return false;
      if (!q) return true;
      return (
        m.name.toLowerCase().includes(q) ||
        m.family_name.toLowerCase().includes(q) ||
        m.repo_id.toLowerCase().includes(q)
      );
    });
  }, [models, searchQuery, filterMode, downloads]); // eslint-disable-line react-hooks/exhaustive-deps

  const installJob = speechCpp?.install_job;
  const runtimeBusy =
    busyId === "runtime" ||
    (installJob && ["queued", "downloading", "verifying", "extracting"].includes(installJob.status));

  const canRemoveEngine = speechCpp?.can_uninstall === true && speechCpp.binary_source === "user_data";
  const removeEngineDisabled = !canRemoveEngine || !!runtimeBusy || speechCpp?.running || !!busyId;
  const handleRemoveEngine = async () => {
    if (!baseUrl || removeEngineDisabled) return;
    setBusyId("remove-runtime");
    setError(null);
    try {
      await uninstallSpeechCpp(baseUrl);
      setConfirmEngineRemoval(false);
      await onRefresh();
    } catch (err) {
      setConfirmEngineRemoval(false);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleInstallRuntime = async () => {
    if (!baseUrl) return;
    setBusyId("runtime");
    setError(null);
    try {
      await installManagedRuntime(baseUrl, "speech.cpp");
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleEject = async () => {
    if (!baseUrl) return;
    setBusyId("eject");
    setError(null);
    try {
      await ejectWorker(baseUrl, "speech_cpp");
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <GlassCard translucent className="models-section-shell p-4 flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Radio className="h-4 w-4 text-cyan-400" />
          <h2 className="text-sm font-semibold">{t("models.liveSection")}</h2>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onOpenHub}
            title={t("models.tabHub")}
            aria-label={t("models.tabHub")}
            className="inline-flex h-7 w-7 items-center justify-center rounded-full border text-cyan-300 transition-colors hover:border-cyan-400/60"
            style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-elevated)" }}
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={!speechCpp?.running || busyId === "eject"}
            onClick={handleEject}
            className="inline-flex items-center gap-1 rounded-full border px-3 py-1.5 text-xs font-medium text-rose-300 hover:border-rose-400/60 disabled:opacity-40"
            style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-elevated)" }}
          >
            <Power className="h-3.5 w-3.5" />
            {t("models.ejectLive")}
          </button>
        </div>
      </div>
      {/* Managed speech.cpp runtime strip */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border px-3.5 py-2.5"
        style={{
          borderColor: "var(--border-glass)",
          backgroundColor: "var(--bg-input)",
        }}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <Cpu className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <span className="text-xs font-semibold">speech.cpp</span>
            {speechCpp?.binary_ready ? (
              <span className="rounded-full px-2 py-0.5 text-[10px] font-mono bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
                {t("models.runtimeReady")}
                {speechCpp.binary_tag ? ` · ${speechCpp.binary_tag}` : ""}
              </span>
            ) : (
              <span className="rounded-full px-2 py-0.5 text-[10px] font-mono bg-amber-500/15 text-amber-300 border border-amber-500/35">
                {t("models.runtimeMissing")}
              </span>
            )}
            {speechCpp?.running && speechCpp.model_id && (
              <span className="rounded-full px-2 py-0.5 text-[10px] font-mono bg-purple-500/20 text-purple-200 border border-purple-500/35">
                {speechCpp.model_id} · {speechCpp.device?.toUpperCase()}
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2">
          {canRemoveEngine && (
            <button type="button" disabled={removeEngineDisabled} onClick={() => setConfirmEngineRemoval(true)}
              className="inline-flex items-center gap-1.5 rounded-full border border-rose-500/40 bg-rose-500/10 px-3 py-1 text-[11px] font-medium text-rose-200 disabled:opacity-40"
              title={speechCpp?.running ? t("models.runtimeRemoveStopFirst") : undefined}>
              <Trash2 className="h-3 w-3" />{t("models.runtimeRemove")}
            </button>
          )}
          {!speechCpp?.binary_ready && (
            <button
              type="button"
              disabled={!!runtimeBusy}
              onClick={handleInstallRuntime}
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

      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          {error}
        </div>
      )}

      {confirmEngineRemoval && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4" role="dialog" aria-modal="true" aria-label={t("models.runtimeRemove")}>
          <GlassCard className="flex w-full max-w-sm flex-col gap-3 p-4">
            <h3 className="text-sm font-semibold">{t("models.runtimeRemove")}</h3>
            <p className="text-xs" style={{ color: "var(--text-secondary)" }}>{t("models.runtimeRemoveBody")}</p>
            <div className="flex justify-end gap-2">
              <button type="button" autoFocus disabled={busyId === "remove-runtime"} onClick={() => setConfirmEngineRemoval(false)}
                className="rounded-full border border-white/15 px-3 py-1.5 text-xs">{t("models.cancel")}</button>
              <button type="button" disabled={removeEngineDisabled} onClick={handleRemoveEngine}
                className="rounded-full border border-rose-500/60 bg-rose-500/20 px-3 py-1.5 text-xs text-rose-200 disabled:opacity-40">
                {t("models.confirmRemove")}
              </button>
            </div>
          </GlassCard>
        </div>
      )}

      {/* Cards grid */}
      <div className="models-card-grid grid gap-3">
        {visibleModels.map((entry) => {
          const job = activeJobFor(entry.id);
          const defaultQuant =
            quantPick[entry.id] ||
            entry.installed_quant ||
            entry.quants.find((q) => q.recommended)?.id ||
            entry.quants[0]?.id ||
            "";
          const chosenQ = entry.quants.find((q) => q.id === defaultQuant) || entry.quants[0];
          const isSelected = (settings.live_source ?? "local") === "local" && settings.active_live_model === entry.id && entry.installed;
          const isRunning = speechCpp?.running === true && speechCpp.model_id === entry.id;
          const isSelectedVariant = isSelected && defaultQuant === (settings.active_live_quant || entry.installed_quant || defaultQuant);
          const quantOptions = liveQuantOptions(entry, vram, t);
          const fit = liveFit(chosenQ?.vram_mib ?? entry.vram_mib, vram);

          return (
            <CatalogModelCard
              key={entry.id}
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
                  <div className="text-sm font-semibold truncate">{entry.name}</div>
                  {(isRunning || entry.installed) && (
                    <div className="mt-1 text-[11px] font-medium text-emerald-400">
                      {t(isRunning ? "models.liveEngineRunning" : "models.installedBadge")}
                    </div>
                  )}
                  <div className="text-[11px] font-mono truncate" style={{ color: "var(--text-muted)" }}>
                    {entry.repo_id}
                  </div>
                </div>
                {fit !== "busy" && (
                  <span className={clsx("rounded-full px-2 py-0.5 text-[11px] border border-current/20",
                    fit === "fits" ? "text-emerald-400" : fit === "exceeds" ? "text-rose-400" :
                    fit === "unknown" ? "text-slate-400" : "text-amber-400")}>
                    {t("live.gpuFit." + fit)}
                  </span>
                )}
              </div>

              {/* Capability chips */}
              <div className="flex flex-wrap gap-1">
                {entry.capabilities.live_duplex && (
                  <span className="rounded-full px-2 py-0.5 text-[10px] font-mono border border-cyan-500/30 bg-cyan-500/10 text-cyan-300">
                    {t("models.liveCapabilitiesDuplex")}
                  </span>
                )}
                <span
                  className="rounded-full px-2 py-0.5 text-[10px] font-mono border"
                  style={{
                    borderColor: "var(--border-glass)",
                    color: "var(--text-secondary)",
                  }}
                >
                  {entry.capabilities.live_text_injection
                    ? t("models.liveCapabilitiesText")
                    : t("models.liveCapabilitiesAudioOnly")}
                </span>
                {entry.capabilities.languages.length > 0 && (
                  <span
                    className="rounded-full px-2 py-0.5 text-[10px] font-mono border"
                    style={{
                      borderColor: "var(--border-glass)",
                      color: "var(--text-muted)",
                    }}
                  >
                    {entry.capabilities.languages.slice(0, 4).join(" · ").toUpperCase()}
                    {entry.capabilities.languages.length > 4
                      ? ` +${entry.capabilities.languages.length - 4}`
                      : ""}
                  </span>
                )}
              </div>

              {chosenQ?.speech_quality_warning && (
                <p className="text-xs text-amber-400">{t("live.quality." + chosenQ.speech_quality_warning)}</p>
              )}
              {!entry.custom && !entry.installed_quants.includes(defaultQuant) && (
                <div className="text-xs break-words" style={{ color: "var(--text-secondary)" }}>
                  {t("live.downloadDetails").replace("{{repo}}", entry.repo_id)
                    .replace("{{size}}", ((entry.quants.find(q => q.id === defaultQuant)?.disk_mb ?? entry.disk_mb) / 1024).toFixed(1))}
                </div>
              )}
              {entry.quants.length > 0 && (
                <StudioSelect
                  value={defaultQuant}
                  options={quantOptions}
                  onChange={(q) => setQuantPick((prev) => ({ ...prev, [entry.id]: q }))}
                  leadingIcon={<Cpu className="w-3.5 h-3.5" />}
                  minMenuWidth={310}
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
                      className="text-rose-300 hover:text-rose-200"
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
                <div className="flex items-center gap-2 mt-auto pt-1">
                  {entry.installed_quants.includes(defaultQuant) || (entry.installed && entry.custom) ? (
                    <button
                      type="button"
                      disabled={isSelectedVariant}
                      onClick={() =>
                        void onSaveSettings({
                          ...settings,
                          live_source: "local",
                          active_live_model: entry.id,
                          active_live_quant: defaultQuant,
                        })
                      }
                      className={clsx(
                        "flex-1 h-8 rounded-full border text-xs font-medium transition-colors",
                        isSelectedVariant
                          ? "border-purple-400/60 bg-purple-500/20 text-purple-200"
                          : "border-white/15 bg-white/5 hover:border-cyan-400/45"
                      )}
                    >
                      {t(isSelectedVariant ? "models.liveModelSelected" : "models.select")}
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={busyId === entry.id}
                      onClick={async () => {
                        setBusyId(entry.id);
                        setError(null);
                        try {
                          await startModelDownload(baseUrl, entry.id, defaultQuant);
                          await onRefresh();
                        } catch (err) {
                          setError(err instanceof Error ? err.message : String(err));
                        } finally {
                          setBusyId(null);
                        }
                      }}
                      className="flex-1 h-8 inline-flex items-center justify-center gap-1.5 rounded-full border border-cyan-400/50 bg-cyan-500/15 text-xs font-medium text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-40"
                    >
                      {busyId === entry.id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Download className="w-3.5 h-3.5" />
                      )}
                      {t("models.download")}
                    </button>
                  )}

                  {entry.removable && (
                    <button
                      type="button"
                      onClick={() => onRequestRemove(entry, entry.custom ? undefined : defaultQuant)}
                      className="w-8 h-8 rounded-full border flex items-center justify-center text-rose-300/80 hover:border-rose-500/50 hover:bg-rose-500/10"
                      style={{ borderColor: "var(--border-glass)" }}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              )}
            </CatalogModelCard>
          );
        })}

        {/* Add / Explore Hugging Face / Import local card */}
        <button
          type="button"
          onClick={onOpenHub}
          className="model-add-card min-w-0 rounded-2xl border border-dashed p-3 flex flex-col items-center justify-center gap-2 transition-colors hover:border-cyan-400/60 text-cyan-300/85 hover:text-cyan-200"
          style={{
            borderColor: "var(--border-glass)",
            backgroundColor: "var(--bg-input)",
          }}
        >
          <div className="w-8 h-8 rounded-full border border-cyan-400/40 bg-cyan-500/10 flex items-center justify-center">
            <Plus className="w-4 h-4" />
          </div>
          <span className="text-xs font-medium">{t("models.tabHub")}</span>
        </button>
      </div>

      {visibleModels.length === 0 && (
        <div
          className="rounded-2xl border border-dashed px-4 py-3 text-xs"
          style={{
            borderColor: "var(--border-glass)",
            color: "var(--text-muted)",
          }}
        >
          {t("models.liveEmptyHint")}
        </div>
      )}
    </GlassCard>
  );
};


