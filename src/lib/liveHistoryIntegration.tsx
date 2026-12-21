import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LiveHistory, type HistoryTake } from "../components/LiveHistory";
import { useI18n } from "../i18n";
import type { RecordedHistory } from "./historyAudioRecorder";
import {
  clearUnpinnedLiveTakes,
  deleteLiveTake,
  listLiveTakes,
  readLiveTakeLimit,
  saveLiveTake,
  setLiveTakeLimit,
  setLiveTakePinned,
  type LiveHistoryParameter,
  type StoredLiveTake,
} from "./liveHistoryStore";
import { downloadLiveTake } from "./liveHistoryExport";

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
    async (open: () => Promise<Handle>, meta: Meta) => {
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
            await saveLiveTake({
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
                    : tRef.current("liveHistory.savedOk")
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

export function LocalHistoryPanel() {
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
    return rows[0]?.id;
  }, [rows, selectedId]);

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
  }, [rows, activeId]);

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
