import { ChevronDown } from "lucide-react";
import { historyTime } from "../components/liveHistoryTimeline";
import { transcribeLocalTake } from "./liveHistoryLocalTranscription";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LiveHistory, type HistoryTake } from "../components/LiveHistory";
import { useI18n } from "../i18n";
import type { RecordedHistory } from "./historyAudioRecorder";
import {
  clearUnpinnedLiveTakes, deleteLiveRecord, listLiveRecords, saveLiveRecord, type LiveRecord,
  deleteLiveTake,
  listLiveTakes,
  readLiveTakeLimit,
  saveLiveTake, saveLiveTranscript,
  setLiveTakeLimit,
  setLiveTakePinned,
  type LiveHistoryParameter,
  type StoredLiveTake,
} from "./liveHistoryStore";
import { downloadLiveTake, exportLiveTake } from "./liveHistoryExport";

type Handle = {
  completed: Promise<RecordedHistory>;
  stop: () => Promise<RecordedHistory>;
  discard: () => void;
};
type Meta = Pick<StoredLiveTake, "title" | "mode" | "model" | "backchannel" | "eop"> & {
  parameters: Record<string, LiveHistoryParameter>;
};
type Pending = { handle: Handle; saved: Promise<void> };

export function useCallRecording() {
  const { t } = useI18n();
  const pending = useRef<Pending | null>(null);
  const request = useRef(0);
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState(false);
  const [recordingNotice, setNotice] = useState("");
  const mounted = useRef(true);
  const tRef = useRef(t);
  tRef.current = t;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      request.current++;
      pending.current?.handle.discard();
      pending.current = null;
    };
  }, []);

  const stop = useCallback(async () => {
    request.current++;
    const current = pending.current;
    if (!current) return;
    try {
      await current.handle.stop();
      await current.saved;
    } catch {
      /* reported by completion */
    }
  }, []);

  const start = useCallback(
    async (open: () => Promise<Handle>, meta: Meta, mixed = false) => {
      if (pending.current || busy) return;
      const token = ++request.current;
      setNotice("");
      setBusy(true);
      try {
        const handle = await open();
        if (token !== request.current || !mounted.current) {
          handle.discard();
          return;
        }
        const createdAt = new Date().toISOString();
        const id = crypto.randomUUID();
        setRecording(true);
        const saved = handle.completed
          .then(async (result) => {
            if (!result.frames) return;
            if (mixed) {
              const audio = await exportLiveTake({ userAudio: result.microphone, assistantAudio: result.assistant });
              await saveLiveRecord({ id, title: meta.title, createdAt, durationSeconds: result.frames / result.sampleRate, audio });
            } else await saveLiveTake({
              ...meta,
              ...(result.partial ? { title: meta.title + tRef.current("liveHistory.partialTitle") } : {}),
              id,
              createdAt,
              durationSeconds: result.frames / result.sampleRate,
              userAudio: result.microphone,
              assistantAudio: result.assistant,
              transcript: [],
            });
            if (mounted.current) {
              setNotice(
                result.partial
                  ? tRef.current("liveHistory.savedPartial")
                  : result.limitReached
                    ? tRef.current("liveHistory.savedLimit")
                    : tRef.current(mixed ? "live.savedRecord" : "liveHistory.savedOk")
              );
            }
          })
          .catch(() => {
            if (mounted.current) setNotice(tRef.current("liveHistory.saveFailed"));
          })
          .finally(() => {
            if (pending.current?.handle === handle) pending.current = null;
            if (mounted.current) setRecording(false);
          });
        pending.current = { handle, saved };
      } catch {
        if (mounted.current && token === request.current) {
          setNotice(tRef.current("liveHistory.startFailed"));
        }
      } finally {
        if (mounted.current) setBusy(false);
      }
    },
    [busy]
  );

  return { start, stop, recording, busy, recordingNotice };
}

export function LocalHistoryPanel({ baseUrl }: { baseUrl: string }) {
  const { t } = useI18n();
  const [rows, setRows] = useState<StoredLiveTake[]>([]);
  const [selectedId, setSelectedId] = useState<string | undefined>();
  const [limit, setLimit] = useState<number | null>(null);
  const [readError, setReadError] = useState(false);

  const reload = useCallback(async () => {
    const [next, nextLimit] = await Promise.all([listLiveTakes(), readLiveTakeLimit()]);
    setRows(next);
    setLimit(nextLimit);
    setReadError(false);
  }, []);

  useEffect(() => {
    void reload().catch(() => setReadError(true));
  }, [reload]);

  const activeId = useMemo(() => {
    if (selectedId && rows.some((row) => row.id === selectedId)) return selectedId;
    return undefined;
  }, [rows, selectedId]);

  const [transcribing, setTranscribing] = useState(false);
  const [transcriptionStatus, setTranscriptionStatus] = useState("");
  const transcriptionRequest = useRef<AbortController | null>(null);
  useEffect(() => () => transcriptionRequest.current?.abort(), []);
  const activeTake = rows.find(row => row.id === activeId);
  async function transcribe() {
    if (!activeTake?.userAudio || !activeTake.assistantAudio || transcriptionRequest.current) return;
    const controller = new AbortController();
    transcriptionRequest.current = controller;
    const timeout = setTimeout(() => controller.abort(), 510000);
    setTranscribing(true);
    setTranscriptionStatus("");
    try {
      const segments = await transcribeLocalTake(baseUrl, activeTake.userAudio, activeTake.assistantAudio, controller.signal);
      if (!segments.length) { setTranscriptionStatus(t("liveHistory.transcribeEmpty")); return; }
      await saveLiveTranscript(activeTake.id, segments, controller.signal);
      setRows(current => current.map(row => row.id === activeTake.id ? { ...row, transcript: segments, transcriptTiming: "window" } : row));
    } catch {
      setTranscriptionStatus(t(controller.signal.aborted ? "liveHistory.transcribeCanceled" : "liveHistory.transcribeFailed"));
    } finally {
      clearTimeout(timeout);
      transcriptionRequest.current = null;
      setTranscribing(false);
    }
  }

  const [activeUrls, setActiveUrls] = useState<{
    id?: string;
    userAudioUrl?: string;
    assistantAudioUrl?: string;
  }>({});

  useEffect(() => {
    const target = rows.find((row) => row.id === activeId);
    if (!target) {
      setActiveUrls({});
      return;
    }
    const urls: string[] = [];
    const makeUrl = (blob?: Blob) => {
      if (!blob) return undefined;
      const value = URL.createObjectURL(blob);
      urls.push(value);
      return value;
    };
    setActiveUrls({
      id: target.id,
      userAudioUrl: makeUrl(target.userAudio),
      assistantAudioUrl: makeUrl(target.assistantAudio),
    });
    return () => urls.forEach((value) => URL.revokeObjectURL(value));
  }, [activeId, activeTake?.userAudio, activeTake?.assistantAudio]);

  const takes: HistoryTake[] = useMemo(
    () =>
      rows.map(({ userAudio: _u, assistantAudio: _a, stereoAudio: _s, ...row }) => ({
        ...row,
        quant: typeof row.parameters.quant === "string" ? row.parameters.quant : undefined,
        userAudioUrl: activeUrls.id === row.id ? activeUrls.userAudioUrl : undefined,
        assistantAudioUrl: activeUrls.id === row.id ? activeUrls.assistantAudioUrl : undefined,
      })),
    [rows, activeUrls]
  );

  return (
    <div className="w-full">
      {readError && <p role="alert">{t("liveHistory.openFailed")}</p>}
      <LiveHistory
        takes={takes}
        selectedId={activeId}
        selectedActions={activeTake?.userAudio && activeTake.assistantAudio && (
        <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
          <button type="button" disabled={transcribing} onClick={() => void transcribe()} className="rounded-lg border border-white/15 px-3 py-2 disabled:opacity-50">
            {t(transcribing ? "liveHistory.transcribing" : "liveHistory.transcribeLocal")}
          </button>
          {transcribing && <button type="button" onClick={() => transcriptionRequest.current?.abort()} className="rounded-lg px-3 py-2">{t("liveHistory.transcribeCancel")}</button>}
          {activeTake.transcriptTiming === "window" && <span>{t("liveHistory.transcribeApprox")}</span>}
          {transcriptionStatus && <span role="status">{transcriptionStatus}</span>}
        </div>
      )}
        onSelectId={setSelectedId}
        retentionLimit={limit}
        onTogglePin={async (id, pinned) => {
          await setLiveTakePinned(id, pinned);
          await reload();
        }}
        onSetRetentionLimit={async (n) => {
          await setLiveTakeLimit(n);
          await reload();
        }}
        onClearUnpinned={async () => {
          await clearUnpinnedLiveTakes();
          await reload();
        }}
        onDelete={async (id) => {
          await deleteLiveTake(id);
          await reload();
        }}
        onExport={async (id) => {
          const take = rows.find((row) => row.id === id);
          if (take) await downloadLiveTake(take);
        }}
      />
    </div>
  );
}

function RecordRow({ row, remove, expanded, toggle }: { row: LiveRecord; remove: () => void; expanded: boolean; toggle: () => void }) {
  const { t } = useI18n();
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (!expanded) { setUrl(""); return; }
    const value = URL.createObjectURL(row.audio);
    setUrl(value);
    return () => URL.revokeObjectURL(value);
  }, [expanded, row.audio]);
  return (
    <li className="rounded-xl border border-[var(--border-glass)] bg-[var(--bg-input)]">
      <button type="button" aria-expanded={expanded} onClick={toggle}
        className="flex w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-xl px-3 py-2.5 text-left text-[var(--text-primary)] hover:bg-white/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-500">
        <span className="min-w-0 grow basis-32 truncate text-sm font-semibold">{row.title}</span>
        <time dateTime={row.createdAt} className="text-xs text-[var(--text-secondary)]">{new Date(row.createdAt).toLocaleString()}</time>
        <span className="text-xs tabular-nums text-[var(--text-secondary)]">{historyTime(row.durationSeconds)}</span>
        <ChevronDown aria-hidden="true" className={"ml-auto h-4 w-4 shrink-0 transition-transform motion-reduce:transition-none" + (expanded ? " rotate-180" : "")} />
      </button>
      {expanded && <div className="space-y-2 border-t border-[var(--border-glass)] p-3 sm:p-4">
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <strong>{row.title}</strong>
        <time className="mr-auto">{new Date(row.createdAt).toLocaleString()}</time>
        <a className="text-cyan-400" href={url} download={`Speech-Studio-${row.createdAt.replace(/[:.]/g, "-")}.wav`}>
          {t("live.downloadRecord")}
        </a>
        <button type="button" onClick={() => { if (window.confirm(t("live.removeRecord"))) remove(); }}>
          {t("live.deleteRecord")}
        </button>
      </div>
      {url && <audio controls preload="none" className="w-full" src={url} />}
      </div>}
    </li>
  );
}

export function RecordsPanel() {
  const { t } = useI18n();
  const [rows, setRows] = useState<LiveRecord[]>([]);
  const [failed, setFailed] = useState(false);
  const [expandedId, setExpandedId] = useState<string>();
  useEffect(() => { void listLiveRecords().then(setRows).catch(() => setFailed(true)); }, []);
  return <section>
    <h2 className="font-semibold">{t("live.records")}</h2>
    <p className="text-sm opacity-75">{t("live.recordLimit")}</p>
    {failed && <p role="alert">{t("liveHistory.openFailed")}</p>}
    {!failed && !rows.length && <p className="py-5">{t("live.emptyRecords")}</p>}
    <ul className="mt-3 space-y-2">{rows.map(row => <RecordRow key={row.id} row={row} expanded={expandedId === row.id} toggle={() => setExpandedId(id => id === row.id ? undefined : row.id)} remove={() => {
      void deleteLiveRecord(row.id).then(() => setRows(list => list.filter(item => item.id !== row.id)))
        .catch(() => setFailed(true));
    }} />)}</ul>
  </section>;
}
