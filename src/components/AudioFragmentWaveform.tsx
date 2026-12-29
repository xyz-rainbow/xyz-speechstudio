import React, { useCallback, useEffect, useRef, useState } from "react";
import { clsx } from "clsx";

const MIN_CLIP_S = 0.2;
const MIN_VIEW_S = 0.5;
const PEAK_BINS = 240;

type DragMode = "start" | "end" | "move" | "seek" | null;

export interface AudioFragmentWaveformProps {
  audioUrl: string | null;
  durationS: number;
  startS: number;
  endS: number;
  /** Absolute time on the full clip while playing the selection; null when idle. */
  playheadS?: number | null;
  onRangeChange: (startS: number, endS: number) => void;
  /** Fired when the user finishes adjusting the selection (pointer up). */
  onRangeCommit?: (startS: number, endS: number) => void;
  /** Click inside the selection (without dragging) → seek playhead to that time. */
  onSeek?: (timeS: number) => void;
  /** Space while focused → play/pause the selected fragment. */
  onTogglePlayback?: () => void;
  className?: string;
  height?: number;
}

function buildGenericPeaks(bins: number): Float32Array {
  const peaks = new Float32Array(bins);
  for (let i = 0; i < bins; i++) {
    const t = i / bins;
    peaks[i] =
      0.25 +
      0.55 * Math.abs(Math.sin(t * Math.PI * 7.5)) * (0.65 + 0.35 * Math.sin(t * Math.PI * 2.2));
  }
  return peaks;
}

function peaksFromBuffer(buffer: AudioBuffer, bins: number): Float32Array {
  const channel = buffer.getChannelData(0);
  const peaks = new Float32Array(bins);
  const block = Math.max(1, Math.floor(channel.length / bins));
  for (let i = 0; i < bins; i++) {
    const from = i * block;
    const to = Math.min(channel.length, from + block);
    let peak = 0;
    for (let j = from; j < to; j++) {
      const v = Math.abs(channel[j]);
      if (v > peak) peak = v;
    }
    peaks[i] = peak;
  }
  let max = 0.0001;
  for (let i = 0; i < bins; i++) if (peaks[i] > max) max = peaks[i];
  for (let i = 0; i < bins; i++) peaks[i] = peaks[i] / max;
  return peaks;
}

function clampRange(start: number, end: number, duration: number): [number, number] {
  const dur = Math.max(MIN_CLIP_S, duration || MIN_CLIP_S);
  let s = Math.max(0, Math.min(start, dur - MIN_CLIP_S));
  let e = Math.max(s + MIN_CLIP_S, Math.min(end, dur));
  if (e - s < MIN_CLIP_S) {
    e = Math.min(dur, s + MIN_CLIP_S);
    s = Math.max(0, e - MIN_CLIP_S);
  }
  return [s, e];
}

function clampView(start: number, end: number, duration: number): [number, number] {
  const dur = Math.max(MIN_VIEW_S, duration || MIN_VIEW_S);
  let s = Math.max(0, start);
  let e = Math.min(dur, end);
  if (e - s < MIN_VIEW_S) {
    e = Math.min(dur, s + MIN_VIEW_S);
    s = Math.max(0, e - MIN_VIEW_S);
  }
  return [s, e];
}

export const AudioFragmentWaveform: React.FC<AudioFragmentWaveformProps> = ({
  audioUrl,
  durationS,
  startS,
  endS,
  playheadS = null,
  onRangeChange,
  onRangeCommit,
  onSeek,
  onTogglePlayback,
  className,
  height = 58,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const peaksRef = useRef<Float32Array>(buildGenericPeaks(PEAK_BINS));
  const [ready, setReady] = useState(false);
  const [generic, setGeneric] = useState(true);
  const [viewStartS, setViewStartS] = useState(0);
  const [viewEndS, setViewEndS] = useState(Math.max(MIN_VIEW_S, durationS || MIN_VIEW_S));
  const themeRef = useRef({
    wave: "rgba(148, 163, 184, 0.35)",
    waveSel: "rgba(163, 230, 53, 0.85)",
    dim: "rgba(2, 4, 10, 0.45)",
    handle: "rgba(163, 230, 53, 0.95)",
    bg: "rgba(8, 10, 18, 0.55)",
  });

  useEffect(() => {
    const cs = getComputedStyle(document.documentElement);
    const thumb = cs.getPropertyValue("--scrollbar-thumb").trim() || "rgba(163, 230, 53, 0.55)";
    const hover = cs.getPropertyValue("--scrollbar-thumb-hover").trim() || thumb;
    const elevated = cs.getPropertyValue("--bg-elevated").trim() || "rgba(24, 26, 38, 0.78)";
    themeRef.current = {
      wave: "rgba(148, 163, 184, 0.32)",
      waveSel: hover || thumb,
      dim: "rgba(2, 4, 10, 0.42)",
      handle: thumb,
      bg: elevated,
    };
  });

  const dragRef = useRef<{
    mode: DragMode;
    originX: number;
    start0: number;
    end0: number;
    moved: boolean;
  }>({
    mode: null,
    originX: 0,
    start0: 0,
    end0: 0,
    moved: false,
  });
  const rangeRef = useRef({
    startS,
    endS,
    durationS,
    playheadS,
    viewStartS,
    viewEndS,
  });
  rangeRef.current = { startS, endS, durationS, playheadS, viewStartS, viewEndS };

  useEffect(() => {
    const dur = Math.max(MIN_VIEW_S, durationS || MIN_VIEW_S);
    setViewStartS(0);
    setViewEndS(dur);
  }, [audioUrl, durationS]);

  useEffect(() => {
    let cancelled = false;
    let ctx: AudioContext | null = null;
    setReady(false);

    const applyGeneric = () => {
      if (cancelled) return;
      peaksRef.current = buildGenericPeaks(PEAK_BINS);
      setGeneric(true);
      setReady(true);
    };

    if (!audioUrl) {
      applyGeneric();
      return;
    }

    (async () => {
      try {
        const res = await fetch(audioUrl);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const buf = await res.arrayBuffer();
        const AC =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        ctx = new AC();
        const decoded = await ctx.decodeAudioData(buf.slice(0));
        if (cancelled) return;
        peaksRef.current = peaksFromBuffer(decoded, PEAK_BINS);
        setGeneric(false);
        setReady(true);
      } catch {
        applyGeneric();
      } finally {
        void ctx?.close().catch(() => undefined);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [audioUrl]);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, wrap.clientWidth);
    const h = height;
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    const g = canvas.getContext("2d");
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);

    const peaks = peaksRef.current;
    const dur = Math.max(MIN_CLIP_S, rangeRef.current.durationS || MIN_CLIP_S);
    const [v0, v1] = clampView(
      rangeRef.current.viewStartS,
      rangeRef.current.viewEndS,
      dur,
    );
    const viewDur = Math.max(MIN_VIEW_S, v1 - v0);
    const [selStart, selEnd] = clampRange(rangeRef.current.startS, rangeRef.current.endS, dur);
    const timeToX = (t: number) => ((t - v0) / viewDur) * w;
    const x0 = timeToX(selStart);
    const x1 = timeToX(selEnd);

    const theme = themeRef.current;
    g.clearRect(0, 0, w, h);
    g.fillStyle = theme.bg;
    g.fillRect(0, 0, w, h);

    const mid = h / 2;
    const i0 = Math.max(0, Math.floor((v0 / dur) * peaks.length));
    const i1 = Math.min(peaks.length, Math.ceil((v1 / dur) * peaks.length));
    const span = Math.max(1, i1 - i0);
    const barW = Math.max(1, w / span - 0.55);
    for (let i = i0; i < i1; i++) {
      const x = ((i - i0) / span) * w;
      const amp = Math.max(1.5, peaks[i] * (h * 0.38));
      const tMid = ((i + 0.5) / peaks.length) * dur;
      const inSel = tMid >= selStart && tMid <= selEnd;
      g.fillStyle = inSel ? theme.waveSel : theme.wave;
      g.fillRect(x, mid - amp, barW, amp * 2);
    }

    g.fillStyle = theme.dim;
    if (x0 > 0) g.fillRect(0, 0, Math.max(0, x0), h);
    if (x1 < w) g.fillRect(x1, 0, Math.max(0, w - x1), h);

    g.strokeStyle = theme.handle;
    g.lineWidth = 1.25;
    g.strokeRect(x0 + 0.75, 1, Math.max(2, x1 - x0 - 1.5), h - 2);

    const drawHandle = (x: number) => {
      g.fillStyle = theme.handle;
      g.fillRect(x - 2.5, 3, 5, h - 6);
      g.fillStyle = "rgba(8, 12, 20, 0.85)";
      g.fillRect(x - 0.75, mid - 6, 1.5, 12);
    };
    drawHandle(x0);
    drawHandle(x1);

    const ph = rangeRef.current.playheadS;
    if (ph != null && Number.isFinite(ph) && viewDur > 0) {
      const px = timeToX(Math.max(selStart, Math.min(selEnd, ph)));
      if (px >= 0 && px <= w) {
        g.strokeStyle = "rgba(255, 255, 255, 0.92)";
        g.lineWidth = 1.5;
        g.beginPath();
        g.moveTo(px + 0.5, 0);
        g.lineTo(px + 0.5, h);
        g.stroke();
        g.fillStyle = "rgba(255, 255, 255, 0.95)";
        g.beginPath();
        g.moveTo(px, 0);
        g.lineTo(px + 5, 0);
        g.lineTo(px, 6);
        g.closePath();
        g.fill();
        g.beginPath();
        g.moveTo(px, h);
        g.lineTo(px + 5, h);
        g.lineTo(px, h - 6);
        g.closePath();
        g.fill();
      }
    }

    if (!ready) {
      g.fillStyle = "rgba(15, 23, 42, 0.35)";
      g.fillRect(0, 0, w, h);
    }
  }, [generic, height, ready, startS, endS, durationS, playheadS, viewStartS, viewEndS]);

  useEffect(() => {
    draw();
    const wrap = wrapRef.current;
    if (!wrap || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => draw());
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [draw]);

  const xToTime = (clientX: number) => {
    const wrap = wrapRef.current;
    const dur = Math.max(MIN_CLIP_S, rangeRef.current.durationS || MIN_CLIP_S);
    const [v0, v1] = clampView(
      rangeRef.current.viewStartS,
      rangeRef.current.viewEndS,
      dur,
    );
    if (!wrap) return v0;
    const rect = wrap.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    return v0 + ratio * Math.max(MIN_VIEW_S, v1 - v0);
  };

  const hitTest = (clientX: number): DragMode => {
    const wrap = wrapRef.current;
    const dur = Math.max(MIN_CLIP_S, rangeRef.current.durationS || MIN_CLIP_S);
    if (!wrap) return "move";
    const rect = wrap.getBoundingClientRect();
    const [v0, v1] = clampView(
      rangeRef.current.viewStartS,
      rangeRef.current.viewEndS,
      dur,
    );
    const viewDur = Math.max(MIN_VIEW_S, v1 - v0);
    const x = clientX - rect.left;
    const x0 = ((rangeRef.current.startS - v0) / viewDur) * rect.width;
    const x1 = ((rangeRef.current.endS - v0) / viewDur) * rect.width;
    if (Math.abs(x - x0) <= 8) return "start";
    if (Math.abs(x - x1) <= 8) return "end";
    if (x > x0 && x < x1) return "move";
    return "move";
  };

  const onPointerDown = (ev: React.PointerEvent) => {
    if (ev.button !== 0) return;
    ev.currentTarget.setPointerCapture(ev.pointerId);
    wrapRef.current?.focus();
    const mode = hitTest(ev.clientX);
    const t = xToTime(ev.clientX);
    const { startS: s0, endS: e0, durationS: dur } = rangeRef.current;
    if (mode === "move" && (t < s0 || t > e0)) {
      const win = Math.min(12, Math.max(MIN_CLIP_S, e0 - s0 || 12));
      const half = win / 2;
      const [ns, ne] = clampRange(t - half, t + half, dur);
      onRangeChange(ns, ne);
      dragRef.current = { mode: "move", originX: ev.clientX, start0: ns, end0: ne, moved: false };
    } else if (mode === "move" && t >= s0 && t <= e0) {
      dragRef.current = { mode: "seek", originX: ev.clientX, start0: s0, end0: e0, moved: false };
    } else {
      dragRef.current = { mode, originX: ev.clientX, start0: s0, end0: e0, moved: false };
    }
  };

  const onPointerMove = (ev: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag.mode) return;
    const wrap = wrapRef.current;
    const dur = Math.max(MIN_CLIP_S, rangeRef.current.durationS || MIN_CLIP_S);
    if (!wrap) return;
    const [v0, v1] = clampView(
      rangeRef.current.viewStartS,
      rangeRef.current.viewEndS,
      dur,
    );
    const viewDur = Math.max(MIN_VIEW_S, v1 - v0);
    const width = Math.max(1, wrap.getBoundingClientRect().width);
    const dxPx = Math.abs(ev.clientX - drag.originX);
    if (drag.mode === "seek") {
      if (dxPx < 5) return;
      drag.mode = "move";
      drag.moved = true;
    }
    if (dxPx >= 3) drag.moved = true;
    const dt = ((ev.clientX - drag.originX) / width) * viewDur;
    if (drag.mode === "start") {
      const [ns, ne] = clampRange(drag.start0 + dt, drag.end0, dur);
      onRangeChange(ns, ne);
    } else if (drag.mode === "end") {
      const [ns, ne] = clampRange(drag.start0, drag.end0 + dt, dur);
      onRangeChange(ns, ne);
    } else if (drag.mode === "move") {
      const len = drag.end0 - drag.start0;
      let ns = drag.start0 + dt;
      let ne = ns + len;
      if (ns < 0) {
        ns = 0;
        ne = len;
      }
      if (ne > dur) {
        ne = dur;
        ns = dur - len;
      }
      onRangeChange(ns, ne);
    }
  };

  const onPointerUp = (ev: React.PointerEvent) => {
    const drag = dragRef.current;
    const mode = drag.mode;
    const moved = drag.moved;
    dragRef.current.mode = null;
    dragRef.current.moved = false;
    try {
      ev.currentTarget.releasePointerCapture(ev.pointerId);
    } catch {
      /* ignore */
    }
    if (mode === "seek" && !moved) {
      const t = xToTime(ev.clientX);
      const { startS: s, endS: e } = rangeRef.current;
      onSeek?.(Math.max(s, Math.min(e, t)));
      return;
    }
    if (mode && mode !== "seek" && onRangeCommit) {
      const { startS: s, endS: e } = rangeRef.current;
      onRangeCommit(s, e);
    }
  };

  const onWheel = (ev: React.WheelEvent) => {
    ev.preventDefault();
    ev.stopPropagation();
    const dur = Math.max(MIN_VIEW_S, rangeRef.current.durationS || MIN_VIEW_S);
    if (dur <= MIN_VIEW_S + 0.05) return;
    const [v0, v1] = clampView(rangeRef.current.viewStartS, rangeRef.current.viewEndS, dur);
    const viewDur = Math.max(MIN_VIEW_S, v1 - v0);
    const pivot = xToTime(ev.clientX);
    const zoomIn = ev.deltaY < 0;
    const factor = zoomIn ? 0.82 : 1.22;
    let nextDur = Math.min(dur, Math.max(MIN_VIEW_S, viewDur * factor));
    // Prefer keeping the selection visible when zooming in hard
    if (zoomIn) {
      const selLen = Math.max(MIN_CLIP_S, rangeRef.current.endS - rangeRef.current.startS);
      nextDur = Math.max(nextDur, Math.min(dur, selLen * 1.35));
    }
    const ratio = viewDur > 0 ? (pivot - v0) / viewDur : 0.5;
    let ns = pivot - ratio * nextDur;
    let ne = ns + nextDur;
    [ns, ne] = clampView(ns, ne, dur);
    setViewStartS(ns);
    setViewEndS(ne);
  };

  const nudgeRange = (deltaStart: number, deltaEnd: number) => {
    const dur = Math.max(MIN_CLIP_S, rangeRef.current.durationS || MIN_CLIP_S);
    const [ns, ne] = clampRange(
      rangeRef.current.startS + deltaStart,
      rangeRef.current.endS + deltaEnd,
      dur,
    );
    onRangeChange(ns, ne);
    onRangeCommit?.(ns, ne);
  };

  const isSpaceKey = (ev: { key: string; code: string }) =>
    ev.code === "Space" || ev.key === " " || ev.key === "Spacebar";

  const onKeyDown = (ev: React.KeyboardEvent) => {
    const step = ev.shiftKey ? 0.5 : 0.1;
    if (isSpaceKey(ev)) {
      ev.preventDefault();
      ev.stopPropagation();
      onTogglePlayback?.();
      return;
    }
    if (ev.key === "ArrowLeft") {
      ev.preventDefault();
      if (ev.altKey) nudgeRange(-step, 0);
      else if (ev.shiftKey) nudgeRange(0, -step);
      else nudgeRange(-step, -step);
    } else if (ev.key === "ArrowRight") {
      ev.preventDefault();
      if (ev.altKey) nudgeRange(step, 0);
      else if (ev.shiftKey) nudgeRange(0, step);
      else nudgeRange(step, step);
    } else if (ev.key === "Home") {
      ev.preventDefault();
      const dur = Math.max(MIN_VIEW_S, rangeRef.current.durationS || MIN_VIEW_S);
      setViewStartS(0);
      setViewEndS(dur);
    } else if (ev.key === "Enter") {
      ev.preventDefault();
      // Fit view to selection with padding
      const dur = Math.max(MIN_VIEW_S, rangeRef.current.durationS || MIN_VIEW_S);
      const pad = Math.max(0.3, (rangeRef.current.endS - rangeRef.current.startS) * 0.2);
      const [ns, ne] = clampView(
        rangeRef.current.startS - pad,
        rangeRef.current.endS + pad,
        dur,
      );
      setViewStartS(ns);
      setViewEndS(ne);
    }
  };

  const blockSpaceScroll = (ev: React.KeyboardEvent) => {
    // preventDefault in capture stops page scroll; do not stopPropagation so onKeyDown still runs.
    if (isSpaceKey(ev)) ev.preventDefault();
  };

  const zoomed =
    viewEndS - viewStartS < Math.max(MIN_VIEW_S, durationS || MIN_VIEW_S) - 0.05;

  return (
    <div
      ref={wrapRef}
      className={clsx(
        "relative w-full select-none touch-none rounded-xl overflow-hidden border cursor-ew-resize outline-hidden focus-visible:ring-1 focus-visible:ring-cyan-400/50",
        className,
      )}
      style={{ borderColor: "var(--border-glass)", height }}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onWheel={onWheel}
      onKeyDown={onKeyDown}
      onKeyDownCapture={blockSpaceScroll}
      onKeyUp={blockSpaceScroll}
      onKeyUpCapture={blockSpaceScroll}
      role="slider"
      aria-valuemin={0}
      aria-valuemax={durationS || 0}
      aria-valuenow={startS}
      aria-valuetext={`${startS.toFixed(1)}s – ${endS.toFixed(1)}s`}
      aria-label="Audio fragment selection. Space plays or pauses selection; Arrow keys nudge; Alt adjusts start; Shift adjusts end; wheel zooms; Enter fits selection."
    >
      <canvas ref={canvasRef} className="block w-full h-full" />
      {(generic && ready) || zoomed ? (
        <span className="pointer-events-none absolute right-2 top-1 text-[9px] font-mono opacity-50">
          {generic && ready ? "approx" : null}
          {generic && ready && zoomed ? " · " : null}
          {zoomed ? `${viewStartS.toFixed(1)}–${viewEndS.toFixed(1)}s` : null}
        </span>
      ) : null}
    </div>
  );
};
