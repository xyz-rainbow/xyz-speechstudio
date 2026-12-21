import { startHistoryRecording } from "./historyAudioRecorder";
/**
 * Turn-based streaming Live Call controller (STT -> LLM SSE clauses -> TTS queue)
 * with energy-based VAD, barge-in interruption, speak-first greetings, and emoji reactions.
 */

import {
  cancelTtsSynthesis,
  streamLiveCallChat,
  synthesizeTts,
  transcribeLiveCallAudio,
} from "../services/api";
import type { LlmSourceMode } from "../types";
import { microphoneConstraints } from "./microphoneAudio";

export interface LiveCallConfig {
  baseUrl: string;
  language: string;
  sttModelId: string;
  llmProvider: LlmSourceMode;
  llmModel: string;
  ttsProfileId: string;
  ttsVoice?: string;
  systemPrompt: string;
  temperature: number;
  topP: number;
  maxTokens: number;
  speakFirst: boolean;
  vadThreshold: number;
  micDeviceId?: string;
}

export interface LiveCallCallbacks {
  onStateChange?: (state: "listening" | "thinking" | "speaking" | "closed") => void;
  onUserTranscript?: (text: string) => void;
  onModelText?: (text: string) => void;
  onLevels?: (inputRms: number, outputRms: number) => void;
  onError?: (msg: string) => void;
}

function encodeWav16(samples: Float32Array, sampleRate: number): Blob {
  const numSamples = samples.length;
  const buf = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buf);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + numSamples * 2, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, numSamples * 2, true);
  let off = 44;
  for (let i = 0; i < numSamples; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    off += 2;
  }
  return new Blob([buf], { type: "audio/wav" });
}

function concatFloatChunks(chunks: Float32Array[]): Float32Array {
  const total = chunks.reduce((acc, c) => acc + c.length, 0);
  const out = new Float32Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

export class LiveCallController {
  private cfg: LiveCallConfig;
  private cb: LiveCallCallbacks;
  private history: Array<{ role: string; content: string }> = [];
  private audioCtx: AudioContext | null = null;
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

  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private historyOutput: GainNode | null = null;
  private historyOutputConnected = false;
  private historyRouted = false;
  private historyMediaFetch: AbortController | null = null;
  private historyPlaybackDone: (() => void) | null = null;
  private currentAudio: HTMLAudioElement | null = null;
  private chatAbort: AbortController | null = null;

  private historyRecorder: Awaited<ReturnType<typeof startHistoryRecording>> | null = null;
  private historyMicBus: GainNode | null = null;
  private historyStarting = false;

  async startRecording(options: { maxSeconds?: number } = {}) {
    const context = this.audioCtx, source = this.sourceNode;
    if (!context || !source || this.closed || this.historyStarting || this.historyRecorder) throw new Error('Recording unavailable');
    if (this.currentAudio) throw new Error("Start recording between assistant turns");
    const output = this.historyOutput ??= context.createGain();
    if (!this.historyOutputConnected) { output.connect(context.destination); this.historyOutputConnected = true; }
    output.gain.value = this.outputVolume;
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
  private busyState: "listening" | "thinking" | "speaking" = "listening";
  private turnSeq = 0;

  // VAD state
  private inSpeech = false;
  private speechStartMs = 0;
  private lastVoiceMs = 0;
  private bargeInStartMs = 0;
  private uttChunks: Float32Array[] = [];

  constructor(cfg: LiveCallConfig, cb: LiveCallCallbacks) {
    this.cfg = cfg;
    this.cb = cb;
  }

  updateConfig(partial: Partial<LiveCallConfig>) {
    this.cfg = { ...this.cfg, ...partial };
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    this.historyRecorder?.setMicrophoneMuted(muted);
    if (muted) {
      this.inSpeech = false;
      this.uttChunks = [];
    }
  }

  setOutputVolume(vol: number) {
    this.outputVolume = Math.max(0, Math.min(1, vol));
    if (this.historyOutput) this.historyOutput.gain.value = this.outputVolume;
    if (this.currentAudio && !this.historyRouted) this.currentAudio.volume = this.outputVolume;
  }

  async start(): Promise<void> {
    this.closed = false;
    try {
      this.audioCtx = new AudioContext({ sampleRate: 16000 });
      await this.audioCtx.resume();
      if (this.closed) {
        await this.stop();
        return;
      }

      const constraints = microphoneConstraints(this.cfg.micDeviceId);
      const stream = await navigator.mediaDevices.getUserMedia({ audio: constraints });
      if (this.closed || !this.audioCtx) {
        stream.getTracks().forEach((t) => t.stop());
        await this.stop();
        return;
      }
      this.micStream = stream;
      this.sourceNode = this.audioCtx.createMediaStreamSource(this.micStream);
      this.processor = this.audioCtx.createScriptProcessor(2048, 1, 1);

      this.processor.onaudioprocess = (ev) => {
        if (this.closed) return;
        const input = ev.inputBuffer.getChannelData(0);
        const copy = new Float32Array(input);
        let sum = 0;
        for (let i = 0; i < copy.length; i++) sum += copy[i] * copy[i];
        const rms = Math.sqrt(sum / copy.length);
        this.cb.onLevels?.(this.muted ? 0 : Math.min(1, rms * 5), 0);

        if (this.muted) return;
        const now = performance.now();
        const above = rms >= this.cfg.vadThreshold;

        // Barge-in: interrupt AI response when user speaks continuously >= 220ms
        if (this.busyState === "thinking" || this.busyState === "speaking") {
          if (above) {
            if (!this.bargeInStartMs) this.bargeInStartMs = now;
            else if (now - this.bargeInStartMs >= 220) {
              this.bargeInStartMs = 0;
              this.interruptTurn();
              this.inSpeech = true;
              this.speechStartMs = now;
              this.lastVoiceMs = now;
              this.uttChunks = [copy];
            }
          } else {
            this.bargeInStartMs = 0;
          }
          return;
        }

        if (above) {
          if (!this.inSpeech) {
            this.inSpeech = true;
            this.speechStartMs = now;
            this.uttChunks = [];
          }
          this.lastVoiceMs = now;
          this.uttChunks.push(copy);
        } else if (this.inSpeech) {
          this.uttChunks.push(copy);
          if (now - this.lastVoiceMs >= 580) {
            const dur = now - this.speechStartMs;
            const chunks = this.uttChunks;
            this.inSpeech = false;
            this.uttChunks = [];
            if (dur >= 280) {
              void this.handleUtterance(chunks, this.audioCtx?.sampleRate || 16000);
            }
          }
        }
      };

      const silentGain = this.audioCtx.createGain();
      silentGain.gain.value = 0;
      this.sourceNode.connect(this.processor);
      this.processor.connect(silentGain);
      silentGain.connect(this.audioCtx.destination);

      this.setState("listening");
      if (this.cfg.speakFirst) {
        void this.runAssistantTurn({ speakFirst: true });
      }
    } catch (err) {
      await this.stop();
      throw err;
    }
  }

  private setState(next: "listening" | "thinking" | "speaking") {
    this.busyState = next;
    this.cb.onStateChange?.(next);
  }

  interruptTurn() {
    this.turnSeq += 1;
    this.chatAbort?.abort();
    this.chatAbort = null;
    this.historyMediaFetch?.abort();
    if (this.currentAudio) {
      this.currentAudio.pause();
      this.historyPlaybackDone?.();
      this.currentAudio = null;
    }
    void cancelTtsSynthesis(this.cfg.baseUrl).catch(() => {});
    this.setState("listening");
  }

  async sendReactionOrMessage(text: string, isEmojiReaction: boolean): Promise<void> {
    if (this.closed || !text.trim()) return;
    if (isEmojiReaction) {
      await this.runAssistantTurn({ reaction: text.trim() });
    } else {
      this.history.push({ role: "user", content: text.trim() });
      this.cb.onUserTranscript?.(text.trim());
      await this.runAssistantTurn({});
    }
  }

  private async handleUtterance(chunks: Float32Array[], sampleRate: number): Promise<void> {
    const seq = ++this.turnSeq;
    this.setState("thinking");
    try {
      const wav = encodeWav16(concatFloatChunks(chunks), sampleRate);
      const stt = await transcribeLiveCallAudio(
        this.cfg.baseUrl,
        wav,
        this.cfg.language || "auto",
        this.cfg.sttModelId
      );
      if (this.closed || seq !== this.turnSeq) return;
      const text = (stt.text || "").trim();
      if (!text) {
        this.setState("listening");
        return;
      }
      this.history.push({ role: "user", content: text });
      this.cb.onUserTranscript?.(text);
      await this.runAssistantTurn({});
    } catch (err) {
      if (this.closed || seq !== this.turnSeq) return;
      this.cb.onError?.(err instanceof Error ? err.message : String(err));
      this.setState("listening");
    }
  }

  private async runAssistantTurn(opts: { reaction?: string; speakFirst?: boolean }): Promise<void> {
    const seq = ++this.turnSeq;
    this.chatAbort?.abort();
    const abort = new AbortController();
    this.chatAbort = abort;
    this.setState("thinking");

    const sentenceQueue: string[] = [];
    let playing = false;
    let streamDone = false;
    let fullReply = "";
    let silent = false;

    const drainPlayback = async () => {
      if (playing) return;
      playing = true;
      try {
        while (sentenceQueue.length > 0) {
          if (this.closed || seq !== this.turnSeq) return;
          const clause = sentenceQueue.shift()!;
          this.setState("speaking");
          this.cb.onLevels?.(0, 0.55);
          const synth = await synthesizeTts(this.cfg.baseUrl, {
            profile_id: this.cfg.ttsProfileId || "builtin",
            text: clause,
            language: this.cfg.language === "auto" ? "auto" : this.cfg.language,
            mode: "play",
            voice: this.cfg.ttsVoice,
          });
          if (this.closed || seq !== this.turnSeq) return;
          await this.playUrl(`${this.cfg.baseUrl}${synth.audio_url}`, seq);
        }
      } catch (err) {
        if (!this.closed && seq === this.turnSeq) {
          this.cb.onError?.(err instanceof Error ? err.message : String(err));
        }
      } finally {
        playing = false;
        this.cb.onLevels?.(0, 0);
        if (streamDone && sentenceQueue.length === 0 && !this.closed && seq === this.turnSeq) {
          this.setState("listening");
        }
      }
    };

    try {
      await streamLiveCallChat(
        this.cfg.baseUrl,
        {
          messages: this.history.slice(-12),
          system_prompt: this.cfg.systemPrompt,
          language: this.cfg.language,
          reaction: opts.reaction,
          speak_first: opts.speakFirst,
          provider: this.cfg.llmProvider,
          model: this.cfg.llmModel,
          temperature: this.cfg.temperature,
          top_p: this.cfg.topP,
          max_tokens: this.cfg.maxTokens,
        },
        abort.signal,
        (ev) => {
          if (this.closed || seq !== this.turnSeq) return;
          if (ev.type === "silent") {
            silent = true;
          } else if (ev.type === "sentence") {
            fullReply += (fullReply ? " " : "") + ev.text;
            this.cb.onModelText?.(fullReply);
            sentenceQueue.push(ev.text);
            void drainPlayback();
          } else if (ev.type === "error") {
            this.cb.onError?.(ev.detail);
          }
        }
      );
      streamDone = true;
      if (this.closed || seq !== this.turnSeq) return;
      if (silent || !fullReply.trim()) {
        this.setState("listening");
        return;
      }
      this.history.push({ role: "assistant", content: fullReply.trim() });
      if (!playing && sentenceQueue.length === 0) {
        this.setState("listening");
      }
    } catch (err) {
      if (abort.signal.aborted || this.closed || seq !== this.turnSeq) return;
      this.cb.onError?.(err instanceof Error ? err.message : String(err));
      this.setState("listening");
    }
  }

  private async playUrl(url: string, seq: number, retried = false): Promise<void> {
    if (this.closed || seq !== this.turnSeq) return;
    const recording = this.historyRecorder;
    const context = this.audioCtx, output = this.historyOutput;
    let blobUrl: string | null = null;
    if (recording && context && output) {
      const abort = new AbortController();
      this.historyMediaFetch = abort;
      try {
        const response = await fetch(url, { mode: 'cors', signal: abort.signal });
        if (!response.ok || response.type === 'opaque') throw new Error('Assistant audio is not readable');
        const blob = await response.blob();
        if (!this.closed && seq === this.turnSeq && this.historyRecorder === recording) blobUrl = URL.createObjectURL(blob);
      } catch {
        if (!abort.signal.aborted) void recording.stopPartial().catch(() => {});
      } finally {
        if (this.historyMediaFetch === abort) this.historyMediaFetch = null;
      }
    } else if (this.historyStarting) {
      // Never start an untracked assistant turn while the recording tap is being established.
      while (this.historyStarting && !this.closed && seq === this.turnSeq) await new Promise(resolve => setTimeout(resolve, 10));
      return this.playUrl(url, seq);
    }
    if (this.closed || seq !== this.turnSeq) { if (blobUrl) URL.revokeObjectURL(blobUrl); return; }
    return new Promise((resolve) => {
      let audio = new Audio(blobUrl ?? url), media: MediaElementAudioSourceNode | null = null;
      if (blobUrl && context && output && this.historyRecorder === recording) {
        try {
          media = context.createMediaElementSource(audio);
          media.connect(output);
        } catch {
          media?.disconnect(); media = null; void recording?.stopPartial().catch(() => {});
          URL.revokeObjectURL(blobUrl); blobUrl = null; audio = new Audio(url);
        }
      }
      audio.volume = media ? 1 : this.outputVolume;
      this.currentAudio = audio;
      this.historyRouted = Boolean(media);
      let finished = false;
      const cleanup = () => {
        if (finished) return;
        finished = true;
        media?.disconnect();
        if (blobUrl) URL.revokeObjectURL(blobUrl);
        if (this.currentAudio === audio) { this.currentAudio = null; this.historyRouted = false; }
        if (this.historyPlaybackDone === done) this.historyPlaybackDone = null;
      };
      const done = () => { cleanup(); resolve(); };
      const failed = () => {
        if (finished) return;
        if (media && !retried && !this.closed && seq === this.turnSeq) {
          this.historyRecorder = null;
          recording?.discard();
          cleanup();
          // Preserve sequential sentence playback even when retrying the original URL.
          void this.playUrl(url, seq, true).then(resolve, resolve);
        } else done();
      };
      this.historyPlaybackDone = done;
      audio.addEventListener("ended", done, { once: true });
      audio.addEventListener("error", failed, { once: true });
      void audio.play().catch(failed);
    });
  }

  async stop(): Promise<void> {
    this.closed = true;
    this.turnSeq += 1;
    this.chatAbort?.abort();
    this.chatAbort = null;
    this.historyMediaFetch?.abort();
    if (this.currentAudio) {
      this.currentAudio.pause();
      this.historyPlaybackDone?.();
      this.currentAudio = null;
    }
    await this.historyRecorder?.stop().catch(() => {});
    this.historyOutput?.disconnect();
    this.historyOutput = null;
    this.historyOutputConnected = false;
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
    }
    void cancelTtsSynthesis(this.cfg.baseUrl).catch(() => {});
    this.cb.onStateChange?.("closed");
  }
}
