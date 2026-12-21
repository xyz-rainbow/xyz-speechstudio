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
  onModelText?: (text: string) => void;
  onLevels?: (inputRms: number | null, outputRms: number | null) => void;
  onProgress?: (lagSeconds: number, silentSeconds: number, waitingSeconds: number) => void;
  onError?: (message: string) => void;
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
      const recording = await startHistoryRecording(context, bus, output, { ...options, microphoneMuted: this.muted });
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

  async connect(options: Record<string, unknown>, deviceId?: string): Promise<void> {
    this.closed = false;
    this.callbacks.onStateChange?.("connecting");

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
              this.callbacks.onError?.(errMsg);
            }
          } else if (msg.type === "end") {
            this.callbacks.onStateChange?.("closed");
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
          this.callbacks.onStateChange?.("closed");
        }
      });

      socket.addEventListener("error", () => {
        if (!settled) {
          settled = true;
          reject(new Error("Could not connect to Live dialogue socket."));
        }
      });
    });

    try {
      await this.startAudioCapture(deviceId);
    } catch (err) {
      await this.hangUp();
      throw err;
    }
    if (this.closed) return;
    this.progressTimer = setInterval(() => {
      this.callbacks.onProgress?.(
        Math.max(0, (this.sentSamples - this.receivedSamples) / this.sampleRate),
        this.silentSamples / this.sampleRate,
        this.lastInputEnd < 0 ? 0 : Math.max(0, this.receivedSamples - this.lastInputEnd) / this.sampleRate,
      );
    }, 1000);
    this.callbacks.onStateChange?.("listening");
  }

  private async startAudioCapture(deviceId?: string): Promise<void> {
    if (!this.audioCtx) {
      this.audioCtx = new AudioContext({ sampleRate: this.sampleRate });
      this.gainNode = this.audioCtx.createGain();
      this.gainNode.gain.value = this.outputVolume;
      this.gainNode.connect(this.audioCtx.destination);
    }
    await this.audioCtx.resume();

    const audioConstraints = microphoneConstraints(deviceId);

    const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
    if (this.closed || !this.audioCtx) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    this.micStream = stream;
    this.sourceNode = this.audioCtx.createMediaStreamSource(this.micStream);
    this.processor = this.audioCtx.createScriptProcessor(2048, 1, 1);

    this.processor.onaudioprocess = (ev) => {
      if (this.closed || !this.socket || this.socket.readyState !== WebSocket.OPEN) return;
      const input = ev.inputBuffer.getChannelData(0);
      const resampled = resampleLinear(input, this.audioCtx?.sampleRate || this.sampleRate, this.sampleRate);
      const inRms = this.muted ? 0 : rmsOf(resampled);
      this.callbacks.onLevels?.(inRms, null);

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
        // Meter only. Never gate the audio sent to the model.
        if (!this.muted && rmsOf(frame) >= 0.005) {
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
    node.start(at);
    this.nextPlayTime = at + buf.duration;

    this.receivedSamples += samples.length;
    this.silentSamples = outRms < 0.001 / 3.5 ? this.silentSamples + samples.length : 0;
    if (!this.silentSamples) this.lastInputEnd = -1;
    this.callbacks.onLevels?.(null, outRms);
    if (outRms > 0.02 / 3.5) {
      this.callbacks.onStateChange?.("speaking");
    } else {
      this.callbacks.onStateChange?.("listening");
    }
    if (this.pendingText) {
      this.callbacks.onModelText?.(this.pendingText);
      this.pendingText = "";
    }
  }

  async hangUp(): Promise<void> {
    clearInterval(this.progressTimer);
    this.sentSamples = this.receivedSamples = this.silentSamples = 0;
    this.activeInputSamples = 0;
    this.lastInputEnd = -1;
    this.closed = true;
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
