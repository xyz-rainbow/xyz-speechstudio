import React, { useCallback, useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { Download, ExternalLink, RefreshCw } from "lucide-react";
import { clsx } from "clsx";
import { useI18n } from "../i18n";
import { GlassCard } from "./GlassCard";
import "./updatesStudio.css";
import {
  checkForUpdate,
  fetchUpdateProgress,
  cancelUpdate,
  installUpdate,
  isTauri,
  openUpdateRelease,
  quitApp,
  type UpdateCheck,
  type UpdateProgress,
} from "../services/api";

const SIX_HOURS_MS = 6 * 60 * 60 * 1000;

interface UpdateBadgeProps {
  baseUrl: string;
  collapsed: boolean;
  active?: boolean;
  onOpen: () => void;
}

export const UpdateBadge: React.FC<UpdateBadgeProps> = ({
  baseUrl,
  collapsed,
  active = false,
  onOpen,
}) => {
  const { t } = useI18n();
  const [version, setVersion] = useState(t("app.phaseBadge").replace(/^v/i, ""));
  const [info, setInfo] = useState<UpdateCheck | null>(null);

  useEffect(() => {
    if (!isTauri()) return;
    getVersion()
      .then((value) => setVersion(value))
      .catch(() => {});
  }, []);

  const refresh = useCallback(async () => {
    if (!baseUrl) return;
    try {
      const next = await checkForUpdate(baseUrl, version, false);
      setInfo(next);
    } catch {
      // Background check is silent on the sidebar badge.
    }
  }, [baseUrl, version]);

  useEffect(() => {
    if (!baseUrl) return;
    void refresh();
    const soon = window.setTimeout(() => void refresh(), 4000);
    const timer = window.setInterval(() => void refresh(), SIX_HOURS_MS);
    return () => {
      window.clearTimeout(soon);
      window.clearInterval(timer);
    };
  }, [baseUrl, refresh]);

  const available = Boolean(info?.update_available);

  const label = available ? t("update.badge") : `v${version}`;

  return (
    <button
      type="button"
      onClick={onOpen}
      title={available ? t("update.available") : collapsed ? t("update.title") + " · " + label : label}
      aria-label={collapsed ? t("update.title") + " · " + (available ? t("update.available") : label) : undefined}
      className={clsx(
        "ss-update-badge text-center",
        collapsed ? "mx-auto block h-9 w-9" : "w-full",
        available && "is-available",
        active && "ring-1 ring-purple-400/60",
      )}
    >
      {available && <span className="ss-update-spin" aria-hidden />}
      <span
        className={clsx(
          "ss-update-face",
          collapsed ? "flex h-full w-full items-center justify-center" : "block truncate px-2 py-2 text-[11px] font-mono",
          available && "font-sans font-bold text-white",
        )}
      >
        {collapsed ? <Download aria-hidden="true" className="h-4 w-4 shrink-0" /> : label}
      </span>
    </button>
  );
};

interface UpdatesViewProps {
  baseUrl: string;
}

export const UpdatesView: React.FC<UpdatesViewProps> = ({ baseUrl }) => {
  const { t, lang } = useI18n();
  const [version, setVersion] = useState(t("app.phaseBadge").replace(/^v/i, ""));
  const [info, setInfo] = useState<UpdateCheck | null>(null);
  const [checking, setChecking] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState<UpdateProgress | null>(null);
  const [launchedNotice, setLaunchedNotice] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!installing) return;
    let disposed = false;
    const poll = async () => {
      try {
        const next = await fetchUpdateProgress(baseUrl);
        if (!disposed) setProgress(next);
      } catch { /* The install request reports terminal errors. */ }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 500);
    return () => { disposed = true; window.clearInterval(timer); };
  }, [installing, baseUrl]);

  useEffect(() => {
    if (!isTauri()) return;
    getVersion()
      .then((value) => setVersion(value))
      .catch(() => {});
  }, []);

  const refresh = useCallback(
    async (force: boolean) => {
      if (!baseUrl) return;
      setChecking(true);
      setError("");
      setLaunchedNotice("");
      try {
        const next = await checkForUpdate(baseUrl, version, force);
        setInfo(next);
      } catch {
        setError(t("update.error"));
      } finally {
        setChecking(false);
      }
    },
    [baseUrl, t, version],
  );

  useEffect(() => {
    if (!baseUrl) return;
    void refresh(false);
  }, [baseUrl, refresh]);

  const available = Boolean(info?.update_available);
  const dateLabel = formatReleaseDate(info?.published_at, lang);
  const canInstall = available && Boolean(info?.asset) && !installing;

  const formatInstallError = (code: string): string => {
    if (code === "no-asset") return t("update.noAsset");
    if (code === "cancelled") return t("update.cancelled");
    if (code === "digest-mismatch" || code === "size-mismatch" || code === "bad-digest") {
      return t("update.integrityError");
    }
    if (code === "busy") return t("update.busy");
    if (code === "already-current") return t("update.alreadyCurrent");
    return t("update.installError");
  };

  const onInstall = async () => {
    if (!canInstall) return;
    setInstalling(true);
    setProgress(null);
    setLaunchedNotice("");
    setError("");
    try {
      const result = await installUpdate(baseUrl, version);
      const assetLabel = result.asset_name || info?.asset?.name || "";
      if (result.quits_app) {
        setLaunchedNotice(t("update.installerOpenedQuitting").replace("{{asset}}", assetLabel));
        setProgress({ phase: "launched", downloaded: 1, total: 1 });
        window.setTimeout(() => {
          void quitApp();
        }, 200);
        if (!isTauri()) {
          setInstalling(false);
        }
        return;
      }
      setLaunchedNotice(t("update.installerOpened").replace("{{asset}}", assetLabel));
      setInstalling(false);
    } catch (err) {
      const code = err instanceof Error ? err.message : "";
      setError(formatInstallError(code));
      setInstalling(false);
    }
  };

  const progressLabel =
    progress?.phase === "verifying"
      ? t("update.verifying")
      : progress?.phase === "launched"
        ? launchedNotice || t("update.installing")
        : t("update.installing");

  return (
    <GlassCard translucent className="updates-studio flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
      <div className="updates-heading flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-base font-semibold">{t("update.title")}</h1>
        <p className="updates-status inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium"
          data-available={available} role="status">
          <span className="updates-status-dot h-1.5 w-1.5 rounded-full" aria-hidden="true" />
          {available ? t("update.available") : info ? t("update.upToDate") : t("update.checking")}
        </p>
      </div>

      <dl className="updates-versions grid gap-2 text-xs">
        <div>
          <dt>{t("update.installed")}</dt>
          <dd className="font-mono">v{version}</dd>
        </div>
        <div>
          <dt>{t("update.latest")}</dt>
          <dd className="font-mono">{info?.latest ? `v${info.latest}` : "-"}</dd>
        </div>
        <div>
          <dt>{t("update.released")}</dt>
          <dd>{dateLabel}</dd>
        </div>
      </dl>

      {available && info?.platform === "win32" && info.asset && (
        <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
          {t("update.willQuit")}
        </p>
      )}
      {available && !info?.asset && (
        <p className="text-xs text-amber-300">{t("update.noAsset")}</p>
      )}
      {launchedNotice && (
        <p className="rounded-xl border border-cyan-400/40 bg-cyan-500/10 px-3 py-2 text-xs text-cyan-200">
          {launchedNotice}
        </p>
      )}
      {error && <p className="text-xs text-rose-300">{error}</p>}

      <div className="updates-actions flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={!canInstall}
          onClick={() => void onInstall()}
          className="inline-flex items-center justify-center gap-2 rounded-xl border border-lime-500/70 bg-lime-500/15 hover:bg-lime-500/25 disabled:opacity-40 px-4 py-2 text-xs font-semibold text-[var(--text-primary)] transition-colors"
        >
          <Download className="h-3.5 w-3.5" aria-hidden="true" />
          {installing ? progressLabel : error && canInstall ? t("update.retry") : t("update.install")}
        </button>
        <button
          type="button"
          disabled={checking || !baseUrl}
          onClick={() => void refresh(true)}
          className="inline-flex items-center justify-center gap-2 rounded-xl border px-4 py-2 text-xs font-medium transition-colors disabled:opacity-40"
          style={{ borderColor: "var(--border-glass)", color: "var(--text-primary)" }}
        >
          <RefreshCw className={clsx("w-3.5 h-3.5", checking && "animate-spin")} />
          {checking ? t("update.checking") : t("update.check")}
        </button>
        <button
          type="button"
          disabled={!baseUrl}
          onClick={() => void openUpdateRelease(baseUrl, version).catch(() => setError(t("update.error")))}
          className="inline-flex items-center justify-center gap-2 rounded-xl border px-4 py-2 text-xs font-medium transition-colors disabled:opacity-40"
          style={{ borderColor: "var(--border-glass)", color: "var(--text-secondary)" }}
        >
          <ExternalLink className="w-3.5 h-3.5" />
          {t("update.github")}
        </button>
      </div>

      {installing && (
        <div className="updates-progress flex flex-col gap-1.5 rounded-xl border p-2.5 text-xs">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <progress className="updates-progress-meter min-w-0 grow basis-28" aria-label={progressLabel}
              value={progress?.total ? progress.downloaded : undefined}
              max={progress?.total || 1} />
            {progress && progress.total > 0 && <span>{Math.min(100, Math.round(progress.downloaded / progress.total * 100))}%</span>}
            {progress?.phase !== "launched" && (
              <button type="button" className="rounded-full border border-rose-400/45 bg-rose-500/10 px-2.5 py-1 hover:bg-rose-500/20" onClick={() => void cancelUpdate(baseUrl).catch(() => setError(t("update.installError")))}>
                {t("update.cancel")}
              </button>
            )}
          </div>
          <span style={{ color: "var(--text-secondary)" }}>{progressLabel}</span>
        </div>
      )}

      <div className="updates-notes flex min-w-0 flex-col gap-1.5">
        <span className="text-sm font-semibold" style={{ color: "var(--text-primary)" }}>
          {t("update.notes")}
        </span>
        <div
          className="updates-notes-copy min-h-[110px] max-h-72 overflow-auto rounded-xl border px-3 py-2.5 text-xs leading-relaxed whitespace-pre-wrap"
          style={{
            borderColor: "var(--border-glass)",
            backgroundColor: "var(--bg-input)",
            color: "var(--text-secondary)",
          }}
        >
          {info?.notes || t("update.noNotes")}
        </div>
      </div>

    </GlassCard>
  );
};

function formatReleaseDate(value: string | null | undefined, lang: string): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString(lang === "es" ? "es-ES" : "en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
  });
}
