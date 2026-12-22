import { haruContext, introducedName, rememberFacts, type HaruMemory } from "./haruContext";
import { HaruTurn } from "./haruTurn";
import { ContinuousCall } from "./continuousCall";
import { SpeechSegments } from "./speechSegments";
import { encodeMonoFloat32Wav } from "./wav";
import { startHistoryRecording } from "./historyAudioRecorder";
/**
 * Full-duplex Web Audio client for speech.cpp's `/v1/dialogue` WebSocket protocol,
 * proxied cleanly through Speech Studio's `/api/live/session/ws`.
 *
 * Wire format (verified against speech.cpp 0.19.0):
 *   Client -> {"type":"start", ...steeringOptions}
 *   Server -> {"type":"started", "sample_rate":24000, "frame_samples":3200}
 *   Client -> binary Int16LE PCM frames (frame_samples each)
 *   Server -> {"type":"text", "text":"..."} followed by binary Int16LE PCM frame
 *   Client -> {"type":"hang_up"}
 *   Server -> {"type":"end", ...}
 */

import { microphoneConstraints } from "./microphoneAudio";

export interface LiveDialogueCallbacks {
  onStateChange?: (state: "connecting" | "listening" | "speaking" | "closed") => void;
  onMemory?: (memory: HaruMemory) => void;
  onTranscriptUnavailable?: () => void;
  onModelText?: (text: string) => void;
  onLevels?: (inputRms: number | null, outputRms: number | null) => void;
  onProgress?: (silentSeconds: number, waitingSeconds: number) => void;
  onError?: (message: string) => void;
  onContinuityFailure?: (reason: "retries" | "shortSegments" | "unsafeContinuation") => void;
}

function floatToPcm16(input: Float32Array): ArrayBuffer {
  const out = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out.buffer;
}

function pcm16ToFloat(buffer: ArrayBuffer): Float32Array<ArrayBuffer> {
  const view = new Int16Array(buffer);
  const out = new Float32Array(view.length);
  for (let i = 0; i < view.length; i++) {
    out[i] = view[i] / 32768;
  }
  return out;
}

function resampleLinear(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate || input.length === 0) return input;
  const ratio = fromRate / toRate;
  const outLen = Math.max(1, Math.round(input.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = input[idx] ?? 0;
    const b = input[idx + 1] ?? a;
    out[i] = a + (b - a) * frac;
  }
  return out;
}

function rmsOf(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    sum += samples[i] * samples[i];
  }
  return Math.sqrt(sum / samples.length);
}

export class LiveDialogueClient {
  private baseUrl: string;
  private callbacks: LiveDialogueCallbacks;
  private socket: WebSocket | null = null;
  private audioCtx: AudioContext | null = null;
  private gainNode: GainNode | null = null;
  private micStream: MediaStream | null = null;
  private micRequest = 0;

  async switchMicrophone(deviceId: string): Promise<boolean> {
    const request = ++this.micRequest;
    const context = this.audioCtx;
    const processor = this.processor;
    if (!context || !processor) return false;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: microphoneConstraints(deviceId) });
    try {
      if (request !== this.micRequest || processor !== this.processor) return false;
      const source = context.createMediaStreamSource(stream);
      source.connect(processor);
      if (this.historyMicBus) source.connect(this.historyMicBus);
      this.sourceNode?.disconnect();
      this.micStream?.getTracks().forEach(track => track.stop());
      this.micStream = stream;
      this.sourceNode = source;
      return true;
    } finally {
      if (this.micStream !== stream) stream.getTracks().forEach(track => track.stop());
    }
  }

  private processor: ScriptProcessorNode | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;

  private sampleRate = 24000;
  private frameSamples = 3200;
  private sendBuffer: Float32Array = new Float32Array(0);
  private nextPlayTime = 0;
  private sentSamples = 0;
  private receivedSamples = 0;
  private silentSamples = 0;
  private activeInputSamples = 0;
  private lastInputEnd = -1;
  private progressTimer?: ReturnType<typeof setInterval>;
  private pendingText = "";
  private historyRecorder: Awaited<ReturnType<typeof startHistoryRecording>> | null = null;
  private historyMicBus: GainNode | null = null;
  private historyStarting = false;

  async startRecording(options: { maxSeconds?: number } = {}) {
    const context = this.audioCtx, source = this.sourceNode;
    if (!context || !source || this.closed || this.historyStarting || this.historyRecorder) throw new Error('Recording unavailable');
    const output = this.gainNode; if (!output) throw new Error("Assistant output is not ready");
    this.historyStarting = true;
    const bus = context.createGain();
    this.historyMicBus = bus;
    source.connect(bus);
    try {
      const recording = await startHistoryRecording(context, bus, output, { ...options, microphoneMuted: this.muted, wallClock: !!this.runner });
      if (this.closed || context !== this.audioCtx) { recording.discard(); throw new Error('Call closed before recording started'); }
      recording.setMicrophoneMuted(this.muted);
      this.historyRecorder = recording;
      void recording.completed.finally(() => {
        if (this.historyRecorder === recording) this.historyRecorder = null;
        if (this.historyMicBus === bus) this.historyMicBus = null;
        try { this.sourceNode?.disconnect(bus); } catch { /* already detached */ }
        bus.disconnect();
      }).catch(() => {});
      return recording;
    } catch (error) {
      if (this.historyMicBus === bus) this.historyMicBus = null;
      try { this.sourceNode?.disconnect(bus); } catch { /* already detached */ }
      bus.disconnect();
      throw error;
    } finally { this.historyStarting = false; }
  }

  private muted = false;
  private outputVolume = 1;
  private closed = false;

  constructor(baseUrl: string, callbacks: LiveDialogueCallbacks) {
    this.baseUrl = baseUrl;
    this.callbacks = callbacks;
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    this.historyRecorder?.setMicrophoneMuted(muted);
    if (muted) {
      if (this.runner) this.sendBuffer = new Float32Array(0);
      this.activeInputSamples = 0;
      this.lastInputEnd = -1;
    }
  }

  setOutputVolume(volume: number) {
    this.outputVolume = Math.max(0, Math.min(1, volume));
    if (this.gainNode) {
      this.gainNode.gain.value = this.outputVolume;
    }
  }

  private runner?: ContinuousCall;
  private readonly turn = new HaruTurn();
  private readonly playing = new Set<AudioBufferSourceNode>();

  private interruptPlayback() {
    const ctx = this.audioCtx;
    if (!ctx || !this.gainNode) return;
    const gain = this.gainNode.gain;
    const now = ctx.currentTime;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(gain.value, now);
    gain.linearRampToValueAtTime(0, now + .018);
    for (const source of this.playing) source.stop(now + .018);
    this.playing.clear();
    gain.setValueAtTime(this.outputVolume, now + .022);
    this.nextPlayTime = now + .022;
    this.pendingText = "";
    this.callbacks.onLevels?.(null, 0);
    this.callbacks.onStateChange?.("listening");
  }
  private chunks?: SpeechSegments;
  private lastVoice = 0;
  private ready = false;
  private waitForVoice = false;
  private endSegment?: () => void;

  async connectContinuous(options: Record<string, unknown>, deviceId: string | undefined,
    onReconnect: (active: boolean) => void,
    initialMemory: HaruMemory = { name: String(options.other_name ?? ""), notes: "", learn: false }) {
    const memory = { ...initialMemory, name: initialMemory.name.trim() };
    const base = new URL(this.baseUrl);
    if (!["http:", "https:"].includes(base.protocol) || !["127.0.0.1", "localhost", "[::1]"].includes(base.hostname))
      throw new Error("Continuous mode requires a local server");
    let assistant = "";
    let pending = 0;
    let transcription = Promise.resolve();
    const flush = () => {
      if (/\p{L}/u.test(assistant) && !/^\s*(hola|buen[oa]s? (días|tardes|noches)|hello|hi)\b/i.test(assistant)) runner.appendTurn({ role: "assistant", text: assistant });
      assistant = "";
    };
    const runner: ContinuousCall = new ContinuousCall({
      segmentMs: Math.floor(Number(options.max_seconds ?? 120) * 1000) - 500,
      capabilities: { reconnect: true, transcriptContext: true },
      speakFirst: options.speak_first === true,
      afterCloseMs: 0,
      quiet: () => performance.now() - this.lastVoice > 750 && pending === 0 &&
        this.scheduledPlaybackSeconds() <= 2 * this.frameSamples / this.sampleRate,
      onChange: snapshot => {
        if (snapshot.state === "reconnecting") {
          flush();
          onReconnect(true);
        }
        if (snapshot.state === "active") onReconnect(false);
        if (snapshot.state === "failed") this.callbacks.onError?.(snapshot.reason ?? "Connection failed");
      },
      connect: async ({ signal, resume, speakFirst, summary, context }) => {
        const next = haruContext(options, memory, resume ? [...summary, ...context] : undefined);
        this.turn.reset(resume);
        this.waitForVoice = resume;
        let end!: () => void;
        const ended = new Promise<void>(resolve => { end = resolve; });
        this.endSegment = end;
        if (signal.aborted) throw new Error("Call stopped");
        const cancel = () => this.socket?.close();
        signal.addEventListener("abort", cancel, { once: true });
        const timeout = setTimeout(cancel, 20000);
        try {
          await this.openSocket({ ...next, speak_first: speakFirst });
        } catch (error) {
          await this.closeSegment();
          throw error;
        } finally {
          clearTimeout(timeout);
          signal.removeEventListener("abort", cancel);
        }
        if (this.processor && this.audioCtx?.state === "closed") {
          await this.closeSegment();
          throw new Error("Audio device closed");
        }
        if (!this.processor && !signal.aborted) {
          try {
            await this.startAudioCapture(deviceId);
          } catch (error) {
            await this.closeSegment();
            throw error;
          }
          this.chunks = new SpeechSegments(this.sampleRate, batch => {
            if (pending >= 2 || signal.aborted) return;
            pending++;
            transcription = transcription.then(async () => {
              if (signal.aborted) return;
              const data = new FormData();
              data.set("file", encodeMonoFloat32Wav(batch, this.sampleRate), "turn.wav");
              data.set("language", String(options.language || "auto"));
              const response = await fetch(new URL("/api/live/session/local-transcript", base), {
                method: "POST", body: data, redirect: "error", signal,
              });
              if (!response.ok) throw new Error("Local transcription unavailable");
              const result = await response.json();
              if (typeof result.text === "string" && !signal.aborted) {
                runner.appendTurn({ role: "user", text: result.text });
                const name = memory.name || introducedName(result.text);
                const notes = memory.learn ? rememberFacts(memory.notes, result.text) : memory.notes;
                if (name !== memory.name || notes !== memory.notes) {
                  memory.name = name;
                  memory.notes = notes;
                  this.callbacks.onMemory?.({ ...memory });
                }
              }
            }).catch(() => {
              if (!signal.aborted) this.callbacks.onTranscriptUnavailable?.();
            }).finally(() => { pending--; });
          });
          this.startProgress();
        }
        this.ready = !signal.aborted;
        this.lastVoice = performance.now();
        return { ended, close: () => this.closeSegment() };
      },
    });
    this.runner = runner;
    this.collectText = text => {
      assistant = (assistant + text).slice(-400);
      if (/[.!?]\s*$/.test(text)) flush();
    };
    await runner.start();
    if (this.runner === runner && !this.closed) {
      const { state, reason } = runner.snapshot();
      if (state === "failed") {
        try {
          this.callbacks.onContinuityFailure?.(
            reason === "Reconnect attempts exhausted" ? "retries" :
            reason === "Connection repeatedly ended immediately" ? "shortSegments" : "unsafeContinuation"
          );
        } finally {
          await this.hangUp();
        }
      }
    }
  }

  private scheduledPlaybackSeconds(): number {
    return this.audioCtx ? Math.max(0, this.nextPlayTime - this.audioCtx.currentTime) : 0;
  }

  private collectText?: (text: string) => void;

  private async closeSegment() {
    this.ready = false;
    this.chunks?.flush();
    const socket = this.socket;
    this.socket = null;
    this.pendingText = "";
    this.sendBuffer = new Float32Array(0);
    this.sentSamples = this.receivedSamples = this.silentSamples = this.activeInputSamples = 0;
    this.lastInputEnd = -1;
    if (!socket || socket.readyState === WebSocket.CLOSED) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Session close timed out")), 3000);
      socket.addEventListener("close", () => { clearTimeout(timer); resolve(); }, { once: true });
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "hang_up" }));
      socket.close();
    });
  }

  async connect(options: Record<string, unknown>, deviceId?: string): Promise<void> {
    this.closed = false;
    this.callbacks.onStateChange?.("connecting");

    await this.openSocket(options);
    try {
      await this.startAudioCapture(deviceId);
    } catch (err) {
      await this.hangUp();
      throw err;
    }
    if (this.closed) return;
    this.startProgress();
    this.callbacks.onStateChange?.("listening");
  }

  private startProgress() {
    this.progressTimer = setInterval(() => {
      this.callbacks.onProgress?.(
        this.silentSamples / this.sampleRate,
        this.lastInputEnd < 0 ? 0 : Math.max(0, this.receivedSamples - this.lastInputEnd) / this.sampleRate,
      );
    }, 1000);

  }

  private async openSocket(options: Record<string, unknown>) {
    const wsBase = this.baseUrl.replace(/^http/i, "ws").replace(/\/+$/, "");
    const socket = new WebSocket(`${wsBase}/api/live/session/ws`);
    socket.binaryType = "arraybuffer";
    this.socket = socket;

    await new Promise<void>((resolve, reject) => {
      let settled = false;

      socket.addEventListener("open", () => {
        const cleanOpts: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(options)) {
          if (v !== undefined && v !== null && v !== "") {
            cleanOpts[k] = v;
          }
        }
        socket.send(JSON.stringify({ type: "start", ...cleanOpts }));
      });

      socket.addEventListener("message", (ev) => {
        if (socket !== this.socket || this.closed) return;
        if (typeof ev.data !== "string") {
          this.handleAudioFrame(ev.data as ArrayBuffer);
          return;
        }
        try {
          const msg = JSON.parse(ev.data) as {
            type?: string;
            sample_rate?: number;
            frame_samples?: number;
            text?: string;
            error?: string | { message?: string; detail?: string };
            detail?: string;
          };
          if (msg.type === "started") {
            this.sampleRate = msg.sample_rate || 24000;
            this.frameSamples = msg.frame_samples || 3200;
            if (!settled) {
              settled = true;
              resolve();
            }
          } else if (msg.type === "text") {
            this.pendingText += msg.text || "";

          } else if (msg.type === "error") {
            const errMsg = (typeof msg.error === "string" ? msg.error : msg.error?.message || msg.error?.detail)
              || msg.detail || (msg.error && JSON.stringify(msg.error)) || "Dialogue session error";
            if (!settled) {
              settled = true;
              reject(new Error(errMsg));
            } else {
              if (this.endSegment) this.endSegment();
              else this.callbacks.onError?.(errMsg);
            }
          } else if (msg.type === "end") {
            if (this.endSegment) this.endSegment();
            else this.callbacks.onStateChange?.("closed");
          }
        } catch {
          // ignore malformed frame
        }
      });

      socket.addEventListener("close", () => {
        if (!settled) {
          settled = true;
          reject(new Error("Dialogue WebSocket closed before starting."));
        } else if (!this.closed && this.socket === socket) {
          if (this.endSegment) this.endSegment();
          else this.callbacks.onStateChange?.("closed");
        }
      });

      socket.addEventListener("error", () => {
        if (!settled) {
          settled = true;
          reject(new Error("Could not connect to Live dialogue socket."));
        }
      });
    });

  }

  private async startAudioCapture(deviceId?: string): Promise<void> {
    if (!this.audioCtx) {
      this.audioCtx = new AudioContext({ sampleRate: this.sampleRate });
      this.gainNode = this.audioCtx.createGain();
      this.gainNode.gain.value = this.outputVolume;
      this.gainNode.connect(this.audioCtx.destination);
    }
    const context = this.audioCtx;
    await context.resume();
    if (this.closed || context !== this.audioCtx) return;

    const audioConstraints = microphoneConstraints(deviceId);

    const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
    if (this.closed || context !== this.audioCtx) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    this.micStream = stream;
    this.sourceNode = this.audioCtx.createMediaStreamSource(this.micStream);
    this.processor = this.audioCtx.createScriptProcessor(2048, 1, 1);

    this.processor.onaudioprocess = (ev) => {
      if ((this.runner && !this.ready) || this.closed || !this.socket || this.socket.readyState !== WebSocket.OPEN) return;
      const input = ev.inputBuffer.getChannelData(0);
      const resampled = resampleLinear(input, this.audioCtx?.sampleRate || this.sampleRate, this.sampleRate);
      const inRms = this.muted ? 0 : rmsOf(resampled);
      this.callbacks.onLevels?.(inRms, null);
      if (this.runner && this.turn.input(inRms, resampled.length / this.sampleRate)) {
        this.interruptPlayback();
      }

      // Do not prime a fresh dialogue with silence: it can trigger a new greeting.
      // Retain the previous audio callback for soft initial consonants.
      if (this.waitForVoice && this.turn.waitingForInput && inRms < this.turn.threshold) {
        this.sendBuffer = this.muted ? new Float32Array(0)
          : resampled.slice();
        return;
      }
      this.waitForVoice = false;
      const merged = new Float32Array(this.sendBuffer.length + resampled.length);
      merged.set(this.sendBuffer, 0);
      merged.set(resampled, this.sendBuffer.length);
      this.sendBuffer = merged;

      while (this.sendBuffer.length >= this.frameSamples) {
        const frame = this.sendBuffer.subarray(0, this.frameSamples);
        this.sendBuffer = this.sendBuffer.slice(this.frameSamples);
        if (this.muted) {
          this.socket.send(new ArrayBuffer(this.frameSamples * 2));
        } else {
          this.socket.send(floatToPcm16(frame));
        }
        this.sentSamples += frame.length;
        if (this.runner) {
          this.chunks?.push(this.muted ? new Float32Array(frame.length) : frame, this.turn.threshold);
          if (!this.muted && rmsOf(frame) >= this.turn.threshold) this.lastVoice = performance.now();
        }
        // Meter only. Never gate the audio sent to the model.
        if (!this.muted && rmsOf(frame) >= (this.runner ? this.turn.threshold : 0.005)) {
          this.activeInputSamples += frame.length;
          if (this.activeInputSamples >= this.sampleRate * 0.25) this.lastInputEnd = this.sentSamples;
        } else {
          this.activeInputSamples = 0;
        }
      }
    };

    // Connect through a zero-gain sink so onaudioprocess ticks without echoing mic audio
    const silentGain = this.audioCtx.createGain();
    silentGain.gain.value = 0;
    this.sourceNode.connect(this.processor);
    this.processor.connect(silentGain);
    silentGain.connect(this.audioCtx.destination);
  }

  private handleAudioFrame(raw: ArrayBuffer) {
    if (!this.audioCtx || !this.gainNode || this.closed) return;
    const samples = pcm16ToFloat(raw);
    const outRms = rmsOf(samples);
    if (this.runner && this.turn.output(outRms, samples.length / this.sampleRate, this.pendingText)) {
      this.receivedSamples += samples.length;
      this.pendingText = "";
      this.callbacks.onLevels?.(null, 0);
      this.callbacks.onStateChange?.("listening");
      return;
    }
    const buf = this.audioCtx.createBuffer(1, samples.length, this.sampleRate);
    buf.copyToChannel(samples, 0);
    const node = this.audioCtx.createBufferSource();
    node.buffer = buf;
    node.connect(this.gainNode);
    // Keep consecutive PCM blocks sample-contiguous. Only prime on startup
    // or underrun, allowing one capture callback of scheduling jitter.
    const now = this.audioCtx.currentTime;
    const lead = Math.min(buf.duration, 2048 / this.audioCtx.sampleRate + 0.02);
    const at = this.nextPlayTime > now ? this.nextPlayTime : now + lead;
    if (this.runner) {
      this.playing.add(node);
      node.onended = () => { this.playing.delete(node); };
    }
    node.start(at);
    this.nextPlayTime = at + buf.duration;

    this.receivedSamples += samples.length;
    this.silentSamples = outRms < 0.001 / 3.5 ? this.silentSamples + samples.length : 0;
    if (!this.silentSamples) this.lastInputEnd = -1;
    this.callbacks.onLevels?.(null, outRms);
    if (outRms > 0.02 / 3.5) {
      this.lastVoice = performance.now() + (this.nextPlayTime - now) * 1000;
      this.callbacks.onStateChange?.("speaking");
    } else {
      this.callbacks.onStateChange?.("listening");
    }
    if (this.pendingText) {
      this.collectText?.(this.pendingText);
      this.callbacks.onModelText?.(this.pendingText);
      this.pendingText = "";
    }
  }

  private closing?: Promise<void>;

  hangUp(): Promise<void> {
    this.closed = true;
    return this.closing ??= Promise.resolve().then(() => this.releaseCall());
  }

  private async releaseCall(): Promise<void> {
    if (this.runner) await this.runner.stop().catch(() => {});
    for (const node of this.playing) { try { node.stop(); } catch { /* already ended */ } }
    this.playing.clear();
    clearInterval(this.progressTimer);
    this.sentSamples = this.receivedSamples = this.silentSamples = 0;
    this.activeInputSamples = 0;
    this.lastInputEnd = -1;
    const sock = this.socket;
    this.socket = null;
    if (sock && (sock.readyState === WebSocket.OPEN || sock.readyState === WebSocket.CONNECTING)) {
      if (sock.readyState === WebSocket.OPEN) {
        try {
          sock.send(JSON.stringify({ type: "hang_up" }));
        } catch {
          // ignore
        }
      }
      sock.close();
    }
    await this.historyRecorder?.stop().catch(() => {});
    try {
      this.processor?.disconnect();
      this.sourceNode?.disconnect();
    } catch {
      // ignore
    }
    this.processor = null;
    this.sourceNode = null;
    this.micStream?.getTracks().forEach((t) => t.stop());
    this.micStream = null;
    if (this.audioCtx) {
      await this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
      this.gainNode = null;
    }
    this.nextPlayTime = 0;
    this.sendBuffer = new Float32Array(0);
    this.pendingText = "";
    this.callbacks.onStateChange?.("closed");
  }
}
