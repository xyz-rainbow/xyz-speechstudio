import { History, Archive, ChevronDown } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useI18n } from "../i18n";
import {
  activeHistoryTurn,
  confirmRetentionReduction,
  historyTime,
  parseRetentionLimit,
  type HistoryTurn,
} from "./liveHistoryTimeline";

export type HistoryTake = {
  id: string;
  title?: string;
  pinned?: boolean;
  createdAt: string;
  durationSeconds?: number;
  userAudioUrl?: string;
  assistantAudioUrl?: string;
  transcript: HistoryTurn[];
  model?: string;
  quant?: string;
  mode?: string;
  parameters?: Record<string, string | number | boolean>;
  backchannel?: string;
  eop?: number;
};

export type LiveHistoryProps = {
  takes: HistoryTake[];
  selectedId?: string;
  onSelectId?: (id: string | undefined) => void;
  selectedActions?: React.ReactNode;
  retentionLimit?: number | null;
  onTogglePin?: (id: string, pinned: boolean) => void | Promise<void>;
  onSetRetentionLimit?: (limit: number | null) => void | Promise<void>;
  onClearUnpinned?: () => void | Promise<void>;
  onExport: (id: string) => void | Promise<void>;
  onDelete: (id: string) => void | Promise<void>;
};

const control =
  "rounded-lg border border-[var(--border-glass)] bg-[var(--bg-input)] text-[var(--text-primary)] px-3 py-2 disabled:opacity-40";

const samplingKeys = new Set([
  "temperature",
  "top_p",
  "top_k",
  "min_p",
  "typical_p",
  "max_tokens",
  "max_new_tokens",
  "seed",
  "repetition_penalty",
  "repeat_penalty",
  "presence_penalty",
  "frequency_penalty",
  "do_sample",
  "mirostat",
  "mirostat_tau",
  "mirostat_eta",
  "num_predict",
]);

export function LiveHistory({
  takes,
  selectedId,
  onSelectId,
  selectedActions,
  onExport,
  onDelete,
  retentionLimit,
  onTogglePin,
  onSetRetentionLimit,
  onClearUnpinned,
}: LiveHistoryProps) {
  const { t } = useI18n();
  const [internalSelected, setInternalSelected] = useState<string>();
  const [confirm, setConfirm] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [limitDraft, setLimitDraft] = useState<string>();
  const [storageConfirm, setStorageConfirm] = useState<"clear" | "limit">();

  const listId = useId();
  const effectiveSelectedId = onSelectId ? selectedId : internalSelected;
  const selectTake = (id: string | undefined) => {
    if (onSelectId) onSelectId(id);
    else setInternalSelected(id);
    setConfirm(undefined);
    setError("");
  };

  const unpinned = takes.filter((item) => !item.pinned).length;
  const limitText = limitDraft ?? (retentionLimit == null ? "" : String(retentionLimit));
  const nextLimit = parseRetentionLimit(limitText);
  const validLimit = nextLimit !== undefined;
  const needsLimitConfirm =
    validLimit && confirmRetentionReduction(nextLimit, retentionLimit, unpinned);
  const take = takes.find((item) => item.id === effectiveSelectedId);
  const params = Object.entries(take?.parameters ?? {}).filter(
    ([key, value]) =>
      samplingKeys.has(key.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase())) &&
      (typeof value === "boolean" ||
        (typeof value === "number" && Number.isFinite(value)) ||
        (typeof value === "string" && /^-?\d{1,12}(\.\d{1,12})?$/.test(value)))
  );

  async function run(action: (id: string) => void | Promise<void>, id: string) {
    setBusy(true);
    setError("");
    try {
      await action(id);
      setConfirm(undefined);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("liveHistory.actionFailed"));
    } finally {
      setBusy(false);
    }
  }

  const detail = take && (
        <div className="min-w-0 space-y-3">
          <dl className="flex flex-wrap gap-4 text-sm">
            <div>
              <dt>{t("liveHistory.model")}</dt>
              <dd>{take.model ?? t("liveHistory.noneRecorded")}</dd>
            </div>
            <div>
              <dt>{t("liveHistory.quant")}</dt>
              <dd>{take.quant ?? t("liveHistory.noneRecorded")}</dd>
            </div>
            <div>
              <dt>{t("liveHistory.mode")}</dt>
              <dd>{take.mode ?? t("liveHistory.noneRecorded")}</dd>
            </div>
            <div>
              <dt>{t("liveHistory.backchannel")}</dt>
              <dd>{take.backchannel ?? t("liveHistory.noneRecorded")}</dd>
            </div>
            <div>
              <dt>{t("liveHistory.eop")}</dt>
              <dd>{take.eop ?? t("liveHistory.noneRecorded")}</dd>
            </div>
          </dl>
          <HistoryPlayer key={take.id} take={take} />
          {selectedActions}
          {params.length > 0 && (
            <details className="rounded-lg border border-[var(--border-glass)] p-3">
              <summary>{t("liveHistory.effectiveParams")}</summary>
              <dl className="mt-2 grid grid-cols-2 gap-2 text-sm">
                {params.map(([name, value]) => (
                  <div key={name}>
                    <dt>{name}</dt>
                    <dd>{String(value)}</dd>
                  </div>
                ))}
              </dl>
            </details>
          )}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={control}
              disabled={busy}
              onClick={() => void run(onExport, take.id)}
            >
              {t("liveHistory.download")}
            </button>
            {onTogglePin && (
              <button
                type="button"
                className={control}
                disabled={busy}
                aria-pressed={!!take.pinned}
                onClick={() => void run((id) => onTogglePin(id, !take.pinned), take.id)}
              >
                {take.pinned ? t("liveHistory.unpin") : t("liveHistory.pin")}
              </button>
            )}
            {take.pinned ? (
              <span className="self-center text-sm opacity-75">
                {t("liveHistory.unpinToDelete")}
              </span>
            ) : confirm !== take.id ? (
              <button
                type="button"
                className={control}
                disabled={busy}
                onClick={() => setConfirm(take.id)}
              >
                {t("liveHistory.delete")}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className={control}
                  disabled={busy}
                  onClick={() => void run(onDelete, take.id)}
                >
                  {t("liveHistory.confirmDelete")}
                </button>
                <button
                  type="button"
                  className={control}
                  disabled={busy}
                  onClick={() => setConfirm(undefined)}
                >
                  {t("liveHistory.cancel")}
                </button>
              </>
            )}
          </div>
        </div>
      );

  return (
    <section
      className="min-w-0 space-y-3"
      aria-label={t("liveHistory.ariaLabel")}
    >
      <div className="space-y-2">
        <h2 className="text-lg font-semibold">{t("liveHistory.title")}</h2>
        {(onSetRetentionLimit || onClearUnpinned) && (
          <details className="space-y-2">
            <summary className="w-fit cursor-pointer rounded-full border border-[var(--border-glass)] bg-[var(--bg-input)] px-3 py-1.5 text-xs text-[var(--text-primary)] hover:border-violet-400/50">
              {t("liveHistory.retention")}
            </summary>
            <p className="text-sm opacity-75">{t("liveHistory.pinnedProtected")}</p>
            {onSetRetentionLimit && (
              <div className="space-y-2">
                <label className="block">
                  {t("liveHistory.maxUnpinned")}
                  <input
                    className={control + " w-full"}
                    type="number"
                    min="1"
                    max="1000"
                    step="1"
                    placeholder={t("liveHistory.noLimit")}
                    value={limitText}
                    onChange={(event) => {
                      setLimitDraft(event.target.value);
                      setStorageConfirm(undefined);
                    }}
                  />
                </label>
                {!validLimit && <p role="alert">{t("liveHistory.invalidLimit")}</p>}
                {storageConfirm === "limit" && (
                  <p role="status">{t("liveHistory.limitWarning")}</p>
                )}
                <button
                  type="button"
                  className={control}
                  disabled={busy || !validLimit || nextLimit === (retentionLimit ?? null)}
                  onClick={() => {
                    if (nextLimit === undefined) return;
                    if (needsLimitConfirm && storageConfirm !== "limit") {
                      setStorageConfirm("limit");
                      return;
                    }
                    void run(async () => {
                      await onSetRetentionLimit(nextLimit);
                      setLimitDraft(undefined);
                      setStorageConfirm(undefined);
                    }, "");
                  }}
                >
                  {storageConfirm === "limit"
                    ? t("liveHistory.confirmLimit")
                    : t("liveHistory.saveLimit")}
                </button>
              </div>
            )}
            {onClearUnpinned && (
              <div className="space-y-2">
                {storageConfirm === "clear" && (
                  <p role="status">
                    {t("liveHistory.clearWarning").replace("{count}", String(unpinned))}
                  </p>
                )}
                <button
                  type="button"
                  className={control}
                  disabled={busy || !unpinned}
                  onClick={() => {
                    if (storageConfirm !== "clear") {
                      setStorageConfirm("clear");
                      return;
                    }
                    void run(async () => {
                      await onClearUnpinned();
                      setStorageConfirm(undefined);
                    }, "");
                  }}
                >
                  {storageConfirm === "clear"
                    ? t("liveHistory.confirmClear")
                    : t("liveHistory.clearUnpinned")}
                </button>
              </div>
            )}
            {storageConfirm && (
              <button
                type="button"
                className={control}
                disabled={busy}
                onClick={() => setStorageConfirm(undefined)}
              >
                {t("liveHistory.cancel")}
              </button>
            )}
          </details>
        )}
      </div>
      <div className="space-y-2">
        {takes.map((item, index) => {
          const expanded = take?.id === item.id;
          const panelId = listId + "-take-" + index;
          return <article key={item.id} className="rounded-xl border border-[var(--border-glass)] bg-[var(--bg-input)]">
            <button type="button" aria-expanded={expanded} aria-controls={expanded ? panelId : undefined}
              className="flex w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-xl px-3 py-2.5 text-left text-[var(--text-primary)] hover:bg-white/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-500"
              onClick={() => selectTake(expanded ? undefined : item.id)}>
              <span className="min-w-0 grow basis-32 truncate text-sm font-semibold">{item.title || new Date(item.createdAt).toLocaleString()}</span>
              <time dateTime={item.createdAt} className="text-xs text-[var(--text-secondary)]">{new Date(item.createdAt).toLocaleString()}</time>
              {typeof item.durationSeconds === "number" && Number.isFinite(item.durationSeconds) && (
                <span className="text-xs tabular-nums text-[var(--text-secondary)]">{historyTime(item.durationSeconds)}</span>
              )}
              {item.pinned && <span className="rounded-full border border-[var(--border-glass)] px-2 py-0.5 text-xs">{t("liveHistory.pinnedBadge")}</span>}
              <ChevronDown aria-hidden="true" className={"ml-auto h-4 w-4 shrink-0 transition-transform motion-reduce:transition-none" + (expanded ? " rotate-180" : "")} />
            </button>
            {expanded && <div id={panelId} className="border-t border-[var(--border-glass)] p-3 sm:p-4">{detail}</div>}
          </article>;
        })}
      </div>
      {!takes.length && (
        <div className="flex flex-1 items-center justify-center">
          <div className="w-full max-w-sm rounded-[1.75rem] border border-violet-300/25 bg-gradient-to-br from-violet-500/10 to-cyan-400/5 px-6 py-8 text-center shadow-xl shadow-violet-950/10">
            <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-2xl border border-violet-300/30 bg-violet-400/15 text-violet-500 dark:text-violet-200">
              <Archive className="h-5 w-5" aria-hidden="true" />
            </div>
            <p className="font-medium">{t("liveHistory.emptyTitle")}</p>
            <p className="mx-auto mt-1.5 max-w-[25ch] text-sm opacity-70">
              {t("liveHistory.emptyHint")}
            </p>
            <p className="mt-4 inline-flex items-center gap-1.5 rounded-full border border-[var(--border-glass)] px-2.5 py-1 text-xs opacity-80">
              <History className="h-3 w-3" aria-hidden="true" /> {t("liveHistory.deviceOnly")}
            </p>
          </div>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

function HistoryPlayer({ take }: { take: HistoryTake }) {
  const { t } = useI18n();
  const assistantName = take.title?.trim() || t("liveHistory.assistant");
  const user = useRef<HTMLAudioElement>(null);
  const assistant = useRef<HTMLAudioElement>(null);
  const playing = useRef(false);
  const [active, setActive] = useState(false);
  const [duration, setDuration] = useState(0);
  const [position, setPosition] = useState(0);
  const [mode, setMode] = useState<"both" | "user" | "assistant">("both");
  const [error, setError] = useState("");
  const turns = useMemo(
    () => [...take.transcript].sort((a, b) => a.startSeconds - b.startSeconds),
    [take.transcript]
  );
  const tracks = () =>
    [user.current, assistant.current].filter(
      (audio): audio is HTMLAudioElement => audio !== null
    );
  const clock = () =>
    tracks().reduce<HTMLAudioElement | null>(
      (best, audio) => (!best || (audio.duration || 0) > (best.duration || 0) ? audio : best),
      null
    );

  function pause() {
    playing.current = false;
    tracks().forEach((audio) => audio.pause());
    setActive(false);
  }

  function seek(value: number) {
    tracks().forEach((audio) => {
      audio.currentTime = Math.min(value, Number.isFinite(audio.duration) ? audio.duration : value);
      if (playing.current && audio.paused && !audio.ended) {
        void audio.play().catch(() => pause());
      }
    });
    setPosition(value);
  }

  async function toggle() {
    if (playing.current) {
      pause();
      return;
    }
    if (position >= duration) seek(0);
    setError("");
    playing.current = true;
    try {
      await Promise.all(
        tracks()
          .filter((audio) => !audio.ended)
          .map((audio) => audio.play())
      );
      setActive(playing.current);
    } catch {
      pause();
      setError(t("liveHistory.playbackError"));
    }
  }

  useEffect(() => {
    if (!active) return;
    let frame = 0;
    const tick = () => {
      const lead = clock();
      if (!lead || lead.ended) {
        pause();
        return;
      }
      const time = lead.currentTime;
      for (const track of tracks()) {
        if (
          track !== lead &&
          !track.ended &&
          Math.abs(track.currentTime - time) > 0.1 &&
          Number.isFinite(track.duration) &&
          time < track.duration
        ) {
          track.currentTime = time;
        }
      }
      setPosition(time);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [active]);

  function metadata() {
    setDuration(
      Math.max(0, ...tracks().map((audio) => (Number.isFinite(audio.duration) ? audio.duration : 0)))
    );
  }

  const highlighted = activeHistoryTurn(turns, position);
  return (
    <div className="space-y-3 rounded-xl border border-[var(--border-glass)] p-3">
      {take.userAudioUrl && (
        <audio
          ref={user}
          src={take.userAudioUrl}
          preload="metadata"
          muted={mode === "assistant"}
          onLoadedMetadata={metadata}
        />
      )}
      {take.assistantAudioUrl && (
        <audio
          ref={assistant}
          src={take.assistantAudioUrl}
          preload="metadata"
          muted={mode === "user"}
          onLoadedMetadata={metadata}
        />
      )}
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={control} disabled={!duration} onClick={() => void toggle()}>
          {active ? t("liveHistory.pause") : t("liveHistory.play")}
        </button>
        <label>
          {t("liveHistory.channels")}{" "}
          <select
            className={control}
            value={mode}
            onChange={(event) => setMode(event.target.value as typeof mode)}
          >
            <option value="both">{t("liveHistory.allChannels")}</option>
            <option value="user" disabled={!take.userAudioUrl}>
              {t("liveHistory.onlyYou")}
            </option>
            <option value="assistant" disabled={!take.assistantAudioUrl}>
              {t("liveHistory.onlyAssistant").replace("{name}", assistantName)}
            </option>
          </select>
        </label>
        <span>
          {historyTime(position)} / {historyTime(duration)}
        </span>
        <input
          className="w-full"
          aria-label={t("liveHistory.playbackPosition")}
          type="range"
          min={0}
          max={duration || 1}
          step={0.01}
          value={Math.min(position, duration)}
          disabled={!duration}
          onChange={(event) => seek(Number(event.target.value))}
        />
      </div>
      {error && <p role="alert">{error}</p>}
      {!take.userAudioUrl && !take.assistantAudioUrl && <p>{t("liveHistory.noAudio")}</p>}
      <h3 className="font-semibold">{t("liveHistory.transcript")}</h3>
      {!turns.length && <p className="opacity-70">{t("liveHistory.noTranscript")}</p>}
      <ol className="max-h-80 space-y-1 overflow-auto">
        {turns.map((turn, i) => (
          <li key={i}>
            <button
              type="button"
              className={
                control + " w-full text-left aria-[current=true]:border-cyan-400/60 aria-[current=true]:bg-cyan-500/15"
              }
              aria-current={highlighted === i}
              disabled={!duration}
              onClick={() => seek(Math.min(turn.startSeconds, duration))}
            >
              <span className="mr-2 font-mono">{historyTime(turn.startSeconds)}</span>
              <strong className="mr-2">
                {turn.speaker === "user" ? t("liveHistory.you") : assistantName}
              </strong>
              {turn.text}
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}
