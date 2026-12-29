import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { isTauri } from "../services/api";
import { AppWindow, Captions, ChevronDown, Copy, Monitor, RefreshCw, X } from "lucide-react";
import { clsx } from "clsx";
import { BorderBeamButton } from "./BorderBeamButton";
import { GlassCard } from "./GlassCard";
import { SttModelSelector } from "./SttModelSelector";
import "./subtitlesStudio.css";
import { WindowPickerModal } from "./WindowPickerModal";
import { useI18n } from "../i18n";
import {
  ejectWorkerGroup,
  fetchModelsCatalog,
  listAudioApps,
  loadSttWorker,
  notify,
  setCaptionsLock,
  hideOverlayWindow,
  positionOverlayWindow,
  showOverlayWindow,
  startLiveCaptions,
  stopLiveCaptions,
  toggleOverlayWindow,
  type AudioAppRow,
} from "../services/api";
import type { AppSettings, CatalogModelEntry } from "../types";
import { buildLocalSttOptions } from "../utils/sttOptions";

interface CaptionEvent {
  type: "partial" | "final" | "error" | "status";
  text: string;
}

function rowKey(row: AudioAppRow): string {
  if (!row.pid) return "";
  return row.stream_index == null ? String(row.pid) : `${row.pid}:${row.stream_index}`;
}

/** Arm the caption start gate only after the Tauri listener is attached (avoids missing `started`). */
async function armCaptionStartGate(timeoutMs: number): Promise<{
  wait: Promise<void>;
  cancel: () => void;
}> {
  let settled = false;
  let unlisten: (() => void) | undefined;
  let resolveWait: () => void = () => {};
  let rejectWait: (err: Error) => void = () => {};
  const wait = new Promise<void>((resolve, reject) => {
    resolveWait = resolve;
    rejectWait = reject;
  });

  const timer = window.setTimeout(() => {
    if (settled) return;
    settled = true;
    unlisten?.();
    rejectWait(new Error("Live captions start timed out waiting for capture."));
  }, timeoutMs);

  unlisten = await listen<string>("caption", (ev) => {
    if (settled) return;
    let body: CaptionEvent;
    try {
      body = JSON.parse(ev.payload) as CaptionEvent;
    } catch {
      return;
    }
    if (body.type === "status" && (body.text === "started" || body.text === "ready")) {
      settled = true;
      window.clearTimeout(timer);
      unlisten?.();
      resolveWait();
      return;
    }
    if (body.type === "error") {
      settled = true;
      window.clearTimeout(timer);
      unlisten?.();
      rejectWait(new Error(body.text || "Live captions failed to start."));
    }
  });

  return {
    wait,
    cancel: () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      unlisten?.();
    },
  };
}

interface SubtitlesViewProps {
  baseUrl: string;
  catalog: CatalogModelEntry[];
  settings: AppSettings;
  onSaveSettings: (next: AppSettings) => Promise<void>;
  onAfterGpuAction: () => void;
  liveCaptionsSupported: boolean;
}

export const SubtitlesView: React.FC<SubtitlesViewProps> = ({
  baseUrl,
  catalog,
  settings,
  onSaveSettings,
  onAfterGpuAction,
  liveCaptionsSupported,
}) => {
  const { t } = useI18n();
  const [apps, setApps] = useState<AudioAppRow[]>([]);
  const [selected, setSelected] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [loadingApps, setLoadingApps] = useState(false);
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [live, setLive] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  const runningRef = useRef(false);
  runningRef.current = running;
  const stoppingRef = useRef(false);
  const hwndRef = useRef<number | null>(null);
  /** Overlay was shown by Iniciar — Detener must hide it. */
  const startedViaStartRef = useRef(false);
  /** STT id actually loaded for the active captions session (may differ from settings). */
  const sessionSttModelRef = useRef<string>("");
  const anchorGenRef = useRef(0);
  /** After the user drags the overlay, do not force bottom-center until Start / window change. */
  const userPlacedOverlayRef = useRef(false);

  const selectedRow = apps.find((item) => rowKey(item) === selected) || null;
  hwndRef.current = selectedRow?.hwnd ?? null;

  const stopSession = useCallback(
    async (opts?: { ejectStt?: boolean; notifyOff?: boolean }) => {
      if (stoppingRef.current) return;
      stoppingRef.current = true;
      // Stop re-anchor immediately so position_overlay cannot fight hide.
      anchorGenRef.current += 1;
      runningRef.current = false;
      setRunning(false);
      setBusy(true);
      const mustHideOverlay = startedViaStartRef.current;
      startedViaStartRef.current = false;
      try {
        await stopLiveCaptions().catch(() => {});
        // Iniciar owns the overlay: Detener / overlay-closed / error must hide it.
        if (mustHideOverlay) {
          await hideOverlayWindow().catch(() => {});
        }
        if (baseUrl) {
          await setCaptionsLock(baseUrl, false).catch(() => {});
          if (opts?.ejectStt) {
            await ejectWorkerGroup(baseUrl, "stt").catch(() => {});
          }
        }
        onAfterGpuAction();
        if (opts?.notifyOff !== false) {
          void notify(settings.notifications_enabled, t("toast.title"), t("toast.captionsOff"));
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        void notify(settings.notifications_enabled, t("toast.title"), t("toast.failed"));
      } finally {
        setBusy(false);
        stoppingRef.current = false;
      }
    },
    [baseUrl, onAfterGpuAction, settings.notifications_enabled, t]
  );

  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | undefined;
    let disposed = false;
    listen<string>("caption", (ev) => {
      let body: CaptionEvent;
      try {
        body = JSON.parse(ev.payload) as CaptionEvent;
      } catch {
        return;
      }
      if (body.type === "error") {
        setError(body.text);
        if (runningRef.current) {
          void stopSession({ ejectStt: true, notifyOff: false });
        }
        return;
      }
      if (body.type === "status" && body.text === "no_audio") {
        setError(t("subtitles.noAudio"));
        return;
      }
      if (body.type === "partial") {
        setLive(body.text);
        setError("");
        return;
      }
      if (body.type === "final" && body.text.trim()) {
        const line = body.text.trim();
        setLive("");
        setHistory((prev) => {
          if (prev[prev.length - 1] === line) return prev;
          const next = [...prev, line];
          const cap = settings.captions_max_history || 20;
          return next.slice(-cap);
        });
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [settings.captions_max_history, stopSession, t]);

  // Overlay X / Overlay toggle-off → stop captions and eject STT.
  useEffect(() => {
    if (!liveCaptionsSupported) return;
    let unlisten: (() => void) | undefined;
    listen("overlay-closed", () => {
      if (!runningRef.current) return;
      void stopSession({ ejectStt: true });
    }).then((fn) => {
      unlisten = fn;
    });
    return () => unlisten?.();
  }, [liveCaptionsSupported, stopSession]);

  // User dragged the overlay → keep that screen position (stop fighting with re-anchor).
  useEffect(() => {
    if (!liveCaptionsSupported) return;
    let unlisten: (() => void) | undefined;
    listen("overlay-user-moved", () => {
      userPlacedOverlayRef.current = true;
    }).then((fn) => {
      unlisten = fn;
    });
    return () => unlisten?.();
  }, [liveCaptionsSupported]);

  const refreshApps = async () => {
    setError("");
    setLoadingApps(true);
    try {
      const rows = await listAudioApps();
      setApps(rows);
      setSelected((current) => {
        if (current && rows.some((row) => rowKey(row) === current)) return current;
        return rows[0] ? rowKey(rows[0]) : "";
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingApps(false);
    }
  };

  useEffect(() => {
    if (liveCaptionsSupported) {
      void refreshApps();
    }
  }, [liveCaptionsSupported]);

  const start = async () => {
    if (!baseUrl || !selectedRow) return;
    setBusy(true);
    setError("");
    setRunning(false);
    let armed = false;
    let gate: { wait: Promise<void>; cancel: () => void } | null = null;
    try {
      let chosenModelId = settings.active_stt_model;
      if (settings.stt_source === "local") {
        const cat = await fetchModelsCatalog(baseUrl);
        const options = buildLocalSttOptions(cat.models);
        if (options.length === 0) {
          throw new Error(t("subtitles.noSttInstalled"));
        }
        const activeOpt =
          options.find((m) => m.id === settings.active_stt_model) ||
          options.find((m) => m.baseId === settings.active_stt_model) ||
          options.find(
            (m) =>
              settings.active_stt_model.startsWith(`${m.baseId}-`) ||
              m.id.startsWith(`${settings.active_stt_model}-`)
          ) ||
          options[0];
        chosenModelId = activeOpt.id;
        sessionSttModelRef.current = chosenModelId;
        if (chosenModelId !== settings.active_stt_model) {
          // Persist a runnable selection so Hub/Transcriber/captions stay aligned.
          await onSaveSettings({ ...settings, active_stt_model: chosenModelId });
        }
        await loadSttWorker(baseUrl, chosenModelId, settings.stt_device);
        onAfterGpuAction();
      } else {
        sessionSttModelRef.current = "";
      }
      const query =
        settings.stt_source === "local" && chosenModelId
          ? `?model_id=${encodeURIComponent(chosenModelId)}`
          : "";
      const wsUrl = baseUrl.replace(/^http/i, "ws") + `/api/captions/stream${query}`;

      // Listener must be attached before native capture can emit `started`.
      gate = await armCaptionStartGate(12_000);
      // Fresh session: snap once to the target window; user can drag freely afterwards.
      userPlacedOverlayRef.current = false;
      await showOverlayWindow(selectedRow.hwnd ?? null);
      await startLiveCaptions(selectedRow.pid, wsUrl, "auto", selectedRow.stream_index);
      await gate.wait;
      // Only re-show if still at the default anchor (do not yank a drag that happened during start).
      if (!userPlacedOverlayRef.current) {
        await showOverlayWindow(selectedRow.hwnd ?? null);
      }
      await setCaptionsLock(baseUrl, true);
      armed = true;
      startedViaStartRef.current = true;
      setRunning(true);
      void notify(settings.notifications_enabled, t("toast.title"), t("toast.captionsOn"));
    } catch (err) {
      gate?.cancel();
      startedViaStartRef.current = false;
      setError(err instanceof Error ? err.message : String(err));
      setRunning(false);
      await stopLiveCaptions().catch(() => {});
      await hideOverlayWindow().catch(() => {});
      if (armed || baseUrl) {
        await setCaptionsLock(baseUrl, false).catch(() => {});
      }
      void notify(settings.notifications_enabled, t("toast.title"), t("toast.failed"));
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    // Detener after Iniciar: always hide the captions overlay.
    startedViaStartRef.current = true;
    await stopSession({ ejectStt: true });
  };

  const snapOverlayToSelection = useCallback(async (hwnd?: number | null) => {
    if (hwnd == null || !Number.isFinite(hwnd) || hwnd === 0) return;
    // Explicit snap (Start / window change) resets free-drag placement.
    userPlacedOverlayRef.current = false;
    await showOverlayWindow(hwnd).catch(() => {});
  }, []);

  const onSelectWindow = useCallback(
    (row: AudioAppRow) => {
      const key = rowKey(row);
      const prev = apps.find((item) => rowKey(item) === selected) || null;
      setSelected(key);
      // Keep the clicked row (incl. hwnd/capture pid) even if a later refresh reshuffles apps[].
      setApps((list) => {
        const idx = list.findIndex((item) => rowKey(item) === key);
        if (idx < 0) return [row, ...list];
        const next = list.slice();
        next[idx] = { ...next[idx], ...row };
        return next;
      });
      const hwnd = row.hwnd ?? null;
      const windowChanged = !prev || rowKey(prev) !== key || prev.pid !== row.pid;
      if (hwnd != null && windowChanged) {
        // Changing the source window re-snaps once; afterwards the user may drag again.
        if (runningRef.current || startedViaStartRef.current) {
          void snapOverlayToSelection(hwnd);
        } else {
          userPlacedOverlayRef.current = false;
          void positionOverlayWindow(hwnd);
        }
      }
      // Hot-swap capture when the selected process changes mid-session.
      // Overlay-only moves left audio stuck on the previous PID (Edge siblings).
      if (runningRef.current && baseUrl && row.pid && row.pid !== prev?.pid) {
        void (async () => {
          try {
            const sessionModel =
              sessionSttModelRef.current || settings.active_stt_model || "";
            let modelQuery = "";
            if (settings.stt_source === "local" && sessionModel) {
              modelQuery = `?model_id=${encodeURIComponent(sessionModel)}`;
            }
            const wsUrl = baseUrl.replace(/^http/i, "ws") + `/api/captions/stream${modelQuery}`;
            await stopLiveCaptions().catch(() => {});
            await startLiveCaptions(row.pid, wsUrl, "auto", row.stream_index);
            if (hwnd != null) await snapOverlayToSelection(hwnd);
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
          }
        })();
      }
    },
    [apps, baseUrl, selected, settings.active_stt_model, settings.stt_source, snapOverlayToSelection]
  );

  // Do NOT re-anchor on an interval: that fights free drag every ~500ms.
  // Snap only on Start and when the selected window changes (see onSelectWindow).
  useEffect(() => {
    if (!running || selectedRow?.hwnd == null) return;
    if (userPlacedOverlayRef.current) return;
    void positionOverlayWindow(selectedRow.hwnd);
  }, [running, selectedRow?.hwnd]);

  const sessionText = [...history, live.trim()].filter(Boolean).join("\n");

  const copySession = async () => {
    const text = sessionText.trim();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setError(t("toast.failed"));
    }
  };

  return (
    <>
      <GlassCard translucent className="subtitles-studio flex min-w-0 flex-col gap-2.5 p-3">
      <div className="subtitles-toolbar flex items-center justify-between flex-wrap gap-2">
        <div className="subtitles-model flex min-w-0 flex-wrap items-center gap-2">
          <span className="text-xs" style={{ color: "var(--text-secondary)" }}>
            {t("subtitles.activeStt")}
          </span>
          <SttModelSelector
            catalog={catalog}
            settings={settings}
            onSaveSettings={onSaveSettings}
            disabled={running || busy}
          />
        </div>
        <BorderBeamButton
          onClick={() => void toggleOverlayWindow(selectedRow?.hwnd ?? null)}
        >
          <Captions className="w-4 h-4" />
          {t("subtitles.overlay")}
        </BorderBeamButton>
      </div>

      {!liveCaptionsSupported && (
        <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
          {t("subtitles.unsupportedPlatform")}
        </p>
      )}

      {/* Discord-style Selected Source Trigger + Preview Strip */}
      <div className="subtitles-sources flex min-w-0 flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => {
            void refreshApps();
            setPickerOpen(true);
          }}
          disabled={!liveCaptionsSupported}
          className="subtitles-source flex min-w-0 grow basis-56 items-center gap-2 rounded-2xl border px-3 py-2 text-left hover:border-cyan-400/60 transition-colors disabled:opacity-50"
          style={{
            backgroundColor: "var(--bg-input)",
            borderColor: "var(--border-glass)",
            color: "var(--text-primary)",
          }}
        >
          <div className="w-12 h-7 rounded-lg bg-black/80 border border-white/10 overflow-hidden flex items-center justify-center shrink-0">
            {selectedRow?.thumbnail ? (
              <img
                src={selectedRow.thumbnail}
                alt=""
                className="w-full h-full object-cover"
              />
            ) : selectedRow?.icon ? (
              <img src={selectedRow.icon} alt="" className="w-4 h-4" />
            ) : (
              <Monitor className="w-3.5 h-3.5 opacity-60" />
            )}
          </div>

          <div className="min-w-0 flex-1 flex items-center gap-2">
            {selectedRow?.icon && (
              <img src={selectedRow.icon} alt="" className="w-4 h-4 rounded-sm shrink-0" />
            )}
            {!selectedRow?.icon && selectedRow && (
              <AppWindow className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
            )}
            <span className="text-xs font-medium truncate">
              {selectedRow ? selectedRow.name : t("subtitles.chooseWindow")}
            </span>
          </div>

          <span className="subtitles-source-label inline-flex max-w-[45%] items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-mono border border-cyan-400/35 text-cyan-300">
            {t("subtitles.chooseWindow")}
            <ChevronDown className="w-3 h-3" />
          </span>
        </button>

        <button
          type="button"
          onClick={() => void refreshApps()}
          disabled={!liveCaptionsSupported || loadingApps}
          className="p-2.5 rounded-xl border disabled:opacity-50 hover:border-cyan-400/50"
          style={{ borderColor: "var(--border-glass)", color: "var(--text-secondary)" }}
          title={t("subtitles.refreshApps")}
        >
          <RefreshCw className={clsx("w-3.5 h-3.5", loadingApps && "animate-spin")} />
        </button>

        {selected && !running && (
          <button
            type="button"
            onClick={() => setSelected("")}
            disabled={!liveCaptionsSupported}
            className="p-2.5 rounded-xl border hover:border-rose-400/50 text-rose-300"
            style={{ borderColor: "var(--border-glass)" }}
            title={t("subtitles.clearWindow")}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}

        {running ? (
          <BorderBeamButton onClick={() => void stop()} disabled={busy || !liveCaptionsSupported}>
            {t("subtitles.stop")}
          </BorderBeamButton>
        ) : (
          <BorderBeamButton
            onClick={() => void start()}
            disabled={busy || !selectedRow || !liveCaptionsSupported}
          >
            {busy ? t("subtitles.working") : t("subtitles.start")}
          </BorderBeamButton>
        )}
      </div>

      <div
        className="subtitles-output min-h-[48px] min-w-0 break-words rounded-2xl border p-3 text-sm select-text cursor-text"
        style={{
          borderColor: "var(--border-glass)",
          backgroundColor: "var(--bg-input)",
          color: "var(--text-primary)",
          userSelect: "text",
        }}
      >
        {live || t("subtitles.waiting")}
      </div>

      {history.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <span className="text-xs" style={{ color: "var(--text-secondary)" }}>
            {t("subtitles.history")}
          </span>
          <div
            className="rounded-2xl border p-3 flex flex-col gap-1.5 max-h-[220px] overflow-y-auto select-text cursor-text"
            style={{
              borderColor: "var(--border-glass)",
              backgroundColor: "var(--bg-input)",
              userSelect: "text",
            }}
          >
            {history.map((line, index) => (
              <p
                key={`${index}-${line.slice(0, 12)}`}
                className="min-w-0 break-words text-xs leading-snug select-text"
                style={{ color: "var(--text-primary)", userSelect: "text" }}
              >
                {line}
              </p>
            ))}
          </div>
        </div>
      )}

      <div className="subtitles-session-actions flex flex-wrap justify-end gap-2">
        <button
          type="button"
          onClick={() => void copySession()}
          disabled={!sessionText.trim()}
          className="inline-flex items-center gap-1 rounded-full border border-[var(--border-glass)] bg-[var(--bg-surface-strong)] px-3 py-1.5 text-xs disabled:opacity-40 hover:border-cyan-400/50"
          style={{ color: "var(--text-secondary)" }}
          title={t("subtitles.copySession")}
        >
          <Copy className="w-3.5 h-3.5" />
          {copied ? t("subtitles.copied") : t("subtitles.copySession")}
        </button>
        <button
          type="button"
          onClick={() => {
            setHistory([]);
            setLive("");
          }}
          className="rounded-full border border-[var(--border-glass)] bg-[var(--bg-surface-strong)] px-3 py-1.5 text-xs hover:border-rose-400/50"
          style={{ color: "var(--text-secondary)" }}
        >
          {t("subtitles.clear")}
        </button>
      </div>

      {error && <p className="text-xs text-rose-300">{error}</p>}
      </GlassCard>

      <WindowPickerModal
        open={pickerOpen}
        apps={apps}
        selectedKey={selected}
        loading={loadingApps}
        rowKeyFn={rowKey}
        onRefresh={() => void refreshApps()}
        onSelect={onSelectWindow}
        onClose={() => setPickerOpen(false)}
      />
    </>
  );
};
