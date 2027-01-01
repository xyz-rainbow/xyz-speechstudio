import React, { useEffect, useRef, useState } from "react";
import {
  Check,
  Copy,
  Eraser,
  BookOpen,
  FileAudio,
  Loader2,
  Sparkles,
  X,
} from "lucide-react";
import { useI18n } from "../i18n";
import { cancelSttTranscription, notify, transcribeAudioFile, transcribeLiveCallAudio } from "../services/api";
import { microphoneConstraints } from "../lib/microphoneAudio";
import { encodeMonoFloat32Wav } from "../lib/wav";
import { SpeechSegments } from "../lib/speechSegments";
import { playInterfaceSound } from "../lib/interfaceSounds";
import { pickFile } from "../services/fileDialog";
import type { AppSettings, CatalogModelEntry, TranscriptSegment } from "../types";
import { BorderBeamButton } from "./BorderBeamButton";
import { GlassCard } from "./GlassCard";
import { SttModelSelector } from "./SttModelSelector";
import "./transcriberStudio.css";

interface TranscriberViewProps {
  active: boolean;
  baseUrl: string;
  catalog: CatalogModelEntry[];
  settings: AppSettings;
  onSaveSettings: (next: AppSettings) => Promise<void>;
  onAfterGpuAction: () => void;
  onSendToSynthesize: (text: string) => void;
  onSendToReader?: (text: string) => void;
}

const STT_LANGS = [
  { code: "auto", label: "Auto" },
  { code: "es", label: "Spanish (es)" },
  { code: "en", label: "English (en)" },
  { code: "fr", label: "French (fr)" },
  { code: "de", label: "German (de)" },
  { code: "it", label: "Italian (it)" },
  { code: "pt", label: "Portuguese (pt)" },
  { code: "ja", label: "Japanese (ja)" },
  { code: "ko", label: "Korean (ko)" },
  { code: "zh", label: "Chinese (zh)" },
  { code: "ru", label: "Russian (ru)" },
];

export const TranscriberView: React.FC<TranscriberViewProps> = ({
  active,
  baseUrl,
  catalog,
  settings,
  onSaveSettings,
  onAfterGpuAction,
  onSendToSynthesize,
  onSendToReader,
}) => {
  const { t } = useI18n();
  const [audioPath, setAudioPath] = useState("");
  const [language, setLanguage] = useState("auto");
  const [outputText, setOutputText] = useState("");
  const [segments, setSegments] = useState<TranscriptSegment[]>([]);
  const [stats, setStats] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [inputMode, setInputMode] = useState<"file" | "mic">("file");
  const [recording, setRecording] = useState(false);
  const [starting, setStarting] = useState(false);
  const [pending, setPending] = useState(0);
  const [micId, setMicId] = useState("");
  const [micDevices, setMicDevices] = useState<MediaDeviceInfo[]>([]);
  const stopRef = useRef<(() => void) | null>(null);
  const mountedRef = useRef(true);
  const generationRef = useRef(0);
  useEffect(() => {
    if (active) return;
    if (stopRef.current) stopRef.current();
    generationRef.current++;
    setPending(0);
    setStarting(false);
  }, [active]);
  useEffect(() => {
    if (inputMode !== "mic" || !navigator.mediaDevices?.enumerateDevices) return;
    let active = true;
    const refresh = () => void navigator.mediaDevices.enumerateDevices().then(devices => {
      if (active) setMicDevices(devices.filter(d => d.kind === "audioinput" && d.deviceId && d.deviceId !== "default"));
    }).catch(() => {});
    refresh(); navigator.mediaDevices.addEventListener("devicechange", refresh);
    return () => { active = false; navigator.mediaDevices.removeEventListener("devicechange", refresh); };
  }, [inputMode, recording]);
  useEffect(() => { mountedRef.current = true; return () => {
    mountedRef.current = false;
    generationRef.current++;
    stopRef.current?.();
    abortRef.current?.abort();
  }; }, []);

  const startMic = async () => {
    if (starting || recording || pending || !baseUrl) return;
    setStarting(true);
    setError(null);
    const generation = ++generationRef.current;
    let stream: MediaStream | undefined;
    let context: AudioContext | undefined;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: microphoneConstraints(micId) });
      if (!mountedRef.current || generation !== generationRef.current) { stream.getTracks().forEach(track => track.stop()); return; }
      context = new AudioContext({ sampleRate: 16000 });
      await context.resume();
      if (!mountedRef.current || generation !== generationRef.current) { stream.getTracks().forEach(track => track.stop()); await context.close(); return; }
      const source = context.createMediaStreamSource(stream);
      const processor = context.createScriptProcessor(2048, 1, 1);
      const sink = context.createGain(); sink.gain.value = 0;
      source.connect(processor); processor.connect(sink); sink.connect(context.destination);
      const rate = context.sampleRate;
      let queue = Promise.resolve();
      const segmenter = new SpeechSegments(rate, batch => {
        const wav = encodeMonoFloat32Wav(batch, rate);
        if (mountedRef.current) setPending(n => n + 1);
        queue = queue.then(async () => {
          if (!mountedRef.current || generation !== generationRef.current) return;
          const result = await transcribeLiveCallAudio(baseUrl, wav, language, settings.active_stt_model || "");
          if (mountedRef.current && generation === generationRef.current && result.text.trim())
            setOutputText(previous => [previous.trim(), result.text.trim()].filter(Boolean).join(" "));
        }).catch(err => {
          if (mountedRef.current && generation === generationRef.current) setError(err instanceof Error ? err.message : String(err));
        }).finally(() => { if (mountedRef.current && generation === generationRef.current) setPending(n => Math.max(0, n - 1)); });
      });
      processor.onaudioprocess = ev => {
        segmenter.push(ev.inputBuffer.getChannelData(0));
      };
      stopRef.current = () => {
        processor.onaudioprocess = null; segmenter.flush(); processor.disconnect(); source.disconnect(); sink.disconnect();
        stream?.getTracks().forEach(track => track.stop()); void context?.close().catch(() => {});
        stopRef.current = null;
        if (mountedRef.current) { setRecording(false); onAfterGpuAction(); }
      };
      setRecording(true);
    } catch (err) {
      stream?.getTracks().forEach(track => track.stop()); if (context) void context.close().catch(() => {});
      if (mountedRef.current) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (mountedRef.current) setStarting(false);
    }
  };

  const pickAudio = async () => {
    setError(null);
    try {
      const selected = await pickFile({
        title: t("transcriber.selectAudio"),
        filters: [{ name: "Audio", extensions: ["wav", "mp3", "m4a", "flac", "opus", "ogg"] }],
      });
      if (selected) {
        setAudioPath(selected);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleTranscribe = async () => {
    if (!baseUrl || !audioPath.trim()) return;
    abortRef.current?.abort();
    const abort = new AbortController();
    abortRef.current = abort;
    setBusy(true);
    setError(null);
    try {
      const res = await transcribeAudioFile(
        baseUrl,
        {
          audio_path: audioPath.trim(),
          language: language === "auto" ? undefined : language,
        },
        abort.signal
      );
      setOutputText(res.text);
      setSegments(res.segments || []);
      setStats(`${res.language} · ${res.duration_s.toFixed(1)}s in ${res.elapsed_s.toFixed(2)}s`);
      playInterfaceSound("success");
      onAfterGpuAction();
      void notify(settings.notifications_enabled, t("toast.title"), t("toast.transcribed"));
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        setError(t("transcriber.cancelled"));
        return;
      }
      setError(err instanceof Error ? err.message : String(err));
      playInterfaceSound("error");
      void notify(settings.notifications_enabled, t("toast.title"), t("toast.failed"));
    } finally {
      if (abortRef.current === abort) abortRef.current = null;
      setBusy(false);
    }
  };

  const handleCancel = () => {
    abortRef.current?.abort();
    if (baseUrl) void cancelSttTranscription(baseUrl);
  };

  const handleCopy = async () => {
    if (!outputText) return;
    await navigator.clipboard.writeText(outputText);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="transcriber-studio flex-1 min-h-0 flex flex-col">
      <GlassCard translucent className="transcriber-shell flex-1 min-h-0 p-3 flex flex-col gap-2 overflow-hidden">
        <div className="transcriber-toolbar flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="transcriber-options flex min-w-0 flex-wrap items-center gap-1.5">
            <div className="transcriber-model min-w-0">
              <SttModelSelector
                catalog={catalog}
                settings={settings}
                onSaveSettings={onSaveSettings}
                disabled={busy || recording || starting || pending > 0}
              />
            </div>
            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              disabled={inputMode === "mic" && (recording || pending > 0)}
              aria-label={t("synthesize.language")}
              className="transcriber-language h-9 min-w-0 max-w-full rounded-xl border px-2.5 py-1.5 text-xs disabled:opacity-40"
              style={{
                backgroundColor: "var(--bg-input)",
                borderColor: "var(--border-glass)",
                color: "var(--text-primary)",
              }}
            >
              {STT_LANGS.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.code === "auto" ? t("transcriber.autoLang") : l.label}
                </option>
              ))}
            </select>
          </div>
          <div className="transcriber-mode inline-flex shrink-0 rounded-full border border-[var(--border-glass)] bg-[var(--bg-input)] p-0.5" role="group" aria-label={t("transcriber.inputMode")}>
            {(["file", "mic"] as const).map(mode => <button key={mode} type="button" disabled={busy || recording || starting || pending > 0}
              onClick={() => setInputMode(mode)} aria-pressed={inputMode === mode}
              className={`rounded-full px-3 py-1.5 text-xs ${inputMode === mode ? "bg-cyan-500/25 text-cyan-100" : "opacity-70"} disabled:opacity-40`}>
              {t(mode === "file" ? "transcriber.modeFile" : "transcriber.modeMic")}
            </button>)}
          </div>
        </div>

        {inputMode === "file" ? <div className="flex flex-wrap items-center gap-2 shrink-0">
          <input
            value={audioPath}
            onChange={(e) => setAudioPath(e.target.value)}
            placeholder={t("transcriber.audioPlaceholder")}
            className="min-w-0 grow basis-40 rounded-xl border px-3 py-1.5 text-xs font-mono"
            style={{ backgroundColor: "var(--bg-input)", borderColor: "var(--border-glass)" }}
          />
          {audioPath && (
            <button
              type="button"
              disabled={busy}
              onClick={() => setAudioPath("")}
              title={t("transcriber.clearAudio")}
              aria-label={t("transcriber.clearAudio")}
              className="p-1.5 rounded-xl border hover:border-rose-400/50 text-rose-300 disabled:opacity-40"
              style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-elevated)" }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={pickAudio}
            className="inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium hover:border-cyan-400/50"
            style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-elevated)" }}
          >
            <FileAudio className="w-3.5 h-3.5" />
            {t("transcriber.selectAudio")}
          </button>
        </div> : <div className="flex flex-wrap items-center gap-2 text-xs shrink-0">
          <select value={micId} onChange={e => setMicId(e.target.value)} disabled={recording || starting || pending > 0}
            aria-label={t("transcriber.micDevice")} className="min-w-0 w-full sm:w-auto sm:max-w-[240px] rounded-xl border px-2 py-1.5"
            style={{backgroundColor:"var(--bg-input)",color:"var(--text-primary)"}}>
            <option value="">{t("transcriber.defaultMic")}</option>
            {micDevices.map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `Mic ${i + 1}`}</option>)}
          </select>
          <button type="button" disabled={starting || (!recording && pending > 0) || !baseUrl} onClick={() => recording ? stopRef.current?.() : void startMic()}
            className="shrink-0 rounded-full border border-cyan-400/40 px-3 py-2">
            {t(recording ? "transcriber.stopMic" : "transcriber.startMic")}
          </button>
          <span role="status" className="min-w-0 flex-1 opacity-70">{t(pending ? "transcriber.micProcessing" : "transcriber.micHint")}</span>
        </div>}

        {error && (
          <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300 shrink-0">
            {error}
          </div>
        )}

        <textarea
          value={outputText}
          onChange={(e) => setOutputText(e.target.value)}
          aria-label={t("transcriber.outputPlaceholder")}
          placeholder={t("transcriber.outputPlaceholder")}
          className="transcriber-output flex-1 min-h-[110px] w-full rounded-2xl border p-3 text-sm resize-none"
          style={{
            backgroundColor: "var(--bg-input)",
            borderColor: "var(--border-glass)",
            color: "var(--text-primary)",
          }}
        />

        {segments.length > 0 && (
          <div
            className="transcriber-segments max-h-[110px] overflow-y-auto rounded-xl border p-2.5 flex flex-col gap-1 text-xs shrink-0"
            style={{ backgroundColor: "var(--bg-input)", borderColor: "var(--border-glass)" }}
          >
            <span className="text-[10px] font-mono uppercase tracking-wide" style={{ color: "var(--text-muted)" }}>
              {t("transcriber.segments")}
            </span>
            {segments.map((s, i) => (
              <div key={i} className="flex gap-2">
                <span className="font-mono text-[11px] text-cyan-400 shrink-0">
                  [{s.start.toFixed(1)}s–{s.end.toFixed(1)}s]
                </span>
                <span className="min-w-0 break-words" style={{ color: "var(--text-secondary)" }}>{s.text}</span>
              </div>
            ))}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 shrink-0 pt-0.5">
          <div className="flex flex-wrap items-center gap-2">
            {inputMode === "file" && <BorderBeamButton disabled={busy || !audioPath.trim()} onClick={handleTranscribe}>
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
              {busy ? t("transcriber.transcribing") : t("transcriber.transcribe")}
            </BorderBeamButton>}

            <button type="button" disabled={!outputText.trim() || recording || starting || pending > 0}
              onClick={() => onSendToSynthesize(outputText)}
              className="inline-flex items-center gap-1.5 rounded-full border px-3.5 py-2 text-xs font-medium disabled:opacity-40 hover:border-cyan-400/50"
              style={{ backgroundColor: "var(--bg-surface-strong)", borderColor: "var(--border-glass)" }}>
              <Sparkles className="w-3.5 h-3.5" /> {t("transcriber.sendSynthesize")}
            </button>
            {onSendToReader && (
              <button type="button" disabled={!outputText.trim() || recording || starting || pending > 0}
                onClick={() => onSendToReader(outputText)}
                className="inline-flex items-center gap-1.5 rounded-full border px-3.5 py-2 text-xs font-medium disabled:opacity-40 hover:border-purple-400/50"
                style={{ backgroundColor: "var(--bg-surface-strong)", borderColor: "var(--border-glass)" }}>
                <BookOpen className="w-3.5 h-3.5" /> {t("transcriber.sendReader")}
              </button>
            )}

            {busy && (
              <button
                type="button"
                onClick={handleCancel}
                className="inline-flex items-center gap-1.5 rounded-full border border-rose-500/45 bg-rose-500/15 px-3.5 py-2 text-xs font-medium text-rose-200 hover:bg-rose-500/25"
              >
                <X className="w-3.5 h-3.5" />
                {t("transcriber.cancel")}
              </button>
            )}

          </div>
          <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              disabled={!outputText}
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 rounded-full border px-3.5 py-2 text-xs font-medium disabled:opacity-40 hover:border-cyan-400/50"
              style={{ backgroundColor: "var(--bg-surface-strong)", borderColor: "var(--border-glass)" }}
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? t("transcriber.copied") : t("transcriber.copy")}
            </button>

            <button
              type="button"
              disabled={!outputText && segments.length === 0}
              onClick={() => {
                setOutputText("");
                setSegments([]);
                setStats(null);
              }}
              className="inline-flex items-center gap-1.5 rounded-full border px-3.5 py-2 text-xs font-medium disabled:opacity-40 hover:border-rose-400/50"
              style={{
                backgroundColor: "var(--bg-surface-strong)",
                borderColor: "var(--border-glass)",
                color: "var(--text-secondary)",
              }}
            >
              <Eraser className="w-3.5 h-3.5" />
              {t("transcriber.erase")}
            </button>
          </div>

          {stats && (
            <span className="basis-full text-right text-[11px] font-mono" style={{ color: "var(--text-secondary)" }}>
              {stats}
            </span>
          )}
        </div>
      </GlassCard>
    </div>
  );
};
