import React, { useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n";
import { microphoneConstraints } from "../lib/microphoneAudio";

/** Explicit, local microphone monitoring. The caller unmounts this during calls. */
export const MicrophoneMonitor: React.FC<{ deviceId: string }> = ({ deviceId }) => {
  const { t } = useI18n();
  const [enabled, setEnabled] = useState(false);
  const [volume, setVolume] = useState(0.3);
  const [error, setError] = useState("");
  const gainRef = useRef<GainNode | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let stream: MediaStream | null = null;
    let context: AudioContext | null = null;
    let source: MediaStreamAudioSourceNode | null = null;
    let gain: GainNode | null = null;
    const start = async () => {
      try {
        const acquired = await navigator.mediaDevices.getUserMedia({ audio: microphoneConstraints(deviceId) });
        if (disposed) { acquired.getTracks().forEach(track => track.stop()); return; }
        stream = acquired;
        context = new AudioContext();
        source = context.createMediaStreamSource(stream);
        gain = context.createGain();
        gain.gain.value = volume;
        gainRef.current = gain;
        source.connect(gain);
        gain.connect(context.destination);
        await context.resume();
      } catch (err) {
        if (!disposed) {
          setError(`${t("live.micMonitorError")} ${err instanceof Error ? err.message : ""}`);
          setEnabled(false);
        }
      }
    };
    void start();
    return () => {
      disposed = true;
      source?.disconnect();
      gain?.disconnect();
      if (gainRef.current === gain) gainRef.current = null;
      stream?.getTracks().forEach(track => track.stop());
      if (context) void context.close().catch(() => {});
    };
    // Volume is updated directly on the existing gain node.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, deviceId]);

  return <div className="flex flex-wrap items-center gap-2 text-xs">
    <button type="button" aria-pressed={enabled} className="rounded-full border border-cyan-400/40 px-3 py-1.5 hover:bg-cyan-400/10"
      onClick={() => { setError(""); setEnabled(value => !value); }}>
      {t(enabled ? "live.micMonitorStop" : "live.micMonitorStart")}
    </button>
    {enabled && <label className="flex items-center gap-2">
      <span>{t("live.micMonitorVolume")}</span>
      <input type="range" min={0} max={1} step={0.05} value={volume} className="w-20 accent-cyan-400"
        onChange={event => { const next = Number(event.target.value); setVolume(next); if (gainRef.current) gainRef.current.gain.value = next; }} />
    </label>}
    <span className="text-[11px] opacity-70">{t("live.micMonitorHint")}</span>
    {error && <span role="alert" className="text-rose-300">{error}</span>}
  </div>;
};
