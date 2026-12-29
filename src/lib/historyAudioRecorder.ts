
import { encodeMonoInt16Wav } from "./wav";

export type RecordedHistory = { microphone: Blob; assistant: Blob; sampleRate: number; frames: number; limitReached: boolean; partial?: boolean };

export function monoPcmWav(chunks: readonly Int16Array[], sampleRate: number): Blob {
  return encodeMonoInt16Wav(chunks, sampleRate);
}

const processorName = 'speech-history-tracks';
const worklet = `
class HistoryTracks extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.pos = 0; this.frames = 0; this.active = true; this.limit = options.processorOptions.maxFrames;
    this.mic = new Int16Array(4096); this.assistant = new Int16Array(4096);
    this.port.onmessage = ({data}) => {
      if (!this.active) return;
      if (data === 'stop') { this.finish(false); return; }
      // A stalled Web Audio clock must not collapse a gap between segments.
      if (!Number.isInteger(data.sync) || data.sync <= this.frames + sampleRate * 0.12) return;
      const target = Math.min(data.sync, this.limit);
      this.flush();
      this.port.postMessage({ silence: target - this.frames });
      this.frames = target;
      if (this.frames >= this.limit) this.finish(true);
    };
  }
  flush() {
    if (!this.pos) return;
    const microphone = this.mic.slice(0, this.pos), assistant = this.assistant.slice(0, this.pos);
    this.port.postMessage({microphone, assistant}, [microphone.buffer, assistant.buffer]);
    this.pos = 0;
  }
  finish(limitReached) {
    this.active = false; this.flush();
    this.port.postMessage({frames: this.frames, limitReached});
  }
  process(inputs, outputs) {
    if (!this.active) return false;
    const microphone = inputs[0][0], assistant = inputs[1][0];
    const count = Math.min(outputs[0][0].length, this.limit - this.frames);
    for (let i = 0; i < count; i++) {
      const m = Math.max(-1, Math.min(1, microphone?.[i] || 0));
      const a = Math.max(-1, Math.min(1, assistant?.[i] || 0));
      this.mic[this.pos] = m * (m < 0 ? 32768 : 32767);
      this.assistant[this.pos++] = a * (a < 0 ? 32768 : 32767);
      if (this.pos === 4096) this.flush();
    }
    this.frames += count;
    if (this.frames >= this.limit) this.finish(true);
    return this.active;
  }
}
registerProcessor('${processorName}', HistoryTracks);
`;
const modules = new WeakMap<AudioContext, Promise<void>>();
function install(context: AudioContext) {
  let loaded = modules.get(context);
  if (!loaded) {
    const url = URL.createObjectURL(new Blob([worklet], { type: 'text/javascript' }));
    loaded = context.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url));
    modules.set(context, loaded);
    void loaded.catch(() => modules.delete(context));
  }
  return loaded;
}

/** Creates no microphone or playback source. Call only after explicit recording opt-in. */
export async function startHistoryRecording(
  context: AudioContext,
  microphone: AudioNode,
  assistantAfterMuteAndVolume: AudioNode,
  { maxSeconds = 300, microphoneMuted = false, wallClock = false }: { maxSeconds?: number; microphoneMuted?: boolean; wallClock?: boolean } = {},
) {
  if (microphone.context !== context || assistantAfterMuteAndVolume.context !== context) throw new Error('Recording taps must share one audio context');
  if (!context.audioWorklet || context.state !== 'running') throw new Error('Recording requires a running AudioWorklet context');
  if (!Number.isFinite(maxSeconds) || maxSeconds < 1 || maxSeconds > 300) throw new RangeError('Recording duration must be 1–300 seconds');
  await install(context);
  if (context.state !== 'running') throw new Error('Audio context stopped before recording');
  const micGate = context.createGain();
  micGate.gain.value = microphoneMuted ? 0 : 1;
  const node = new AudioWorkletNode(context, processorName, {
    numberOfInputs: 2, numberOfOutputs: 1, outputChannelCount: [1],
    channelCount: 1, channelCountMode: 'explicit',
    processorOptions: { maxFrames: Math.floor(context.sampleRate * maxSeconds) },
  });
  const startedAt = performance.now();
  const sync = () => node.port.postMessage({ sync: Math.floor((performance.now() - startedAt) * context.sampleRate / 1000) });
  const ticker = wallClock ? setInterval(sync, 250) : undefined;
  const mic: Int16Array[] = [], assistant: Int16Array[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let done = false; let partial = false;
  let resolve!: (recording: RecordedHistory) => void;
  let reject!: (error: Error) => void;
  const completed = new Promise<RecordedHistory>((ok, fail) => { resolve = ok; reject = fail; });
  void completed.catch(() => {});
  const disconnect = () => {
    if (done) return;
    done = true; clearTimeout(timer); clearInterval(ticker);
    context.removeEventListener('statechange', stateChange);
    try { microphone.disconnect(micGate); } catch { /* already detached */ }
    try { assistantAfterMuteAndVolume.disconnect(node); } catch { /* already detached */ }
    micGate.disconnect(); node.disconnect(); node.port.close();
  };
  const fail = (message: string) => { if (!done) { disconnect(); reject(new Error(message)); } };
  const stateChange = () => { if (context.state === 'closed') fail('Audio context closed before recording finished'); };
  context.addEventListener('statechange', stateChange);
  node.onprocessorerror = () => fail('Audio recording processor failed');
  node.port.onmessage = ({ data }) => {
    if (done) return;
    if (wallClock && Number.isInteger(data.silence) && data.silence > 0) {
      const gap = new Int16Array(data.silence);
      mic.push(gap);
      assistant.push(gap);
      return;
    }
    if (data.microphone instanceof Int16Array && data.assistant instanceof Int16Array) {
      mic.push(data.microphone); assistant.push(data.assistant); return;
    }
    if (typeof data.frames === 'number') {
      disconnect();
      try {
        resolve({ microphone: monoPcmWav(mic, context.sampleRate), assistant: monoPcmWav(assistant, context.sampleRate),
          sampleRate: context.sampleRate, frames: data.frames, limitReached: data.limitReached === true, partial });
      } catch (e) { reject(e instanceof Error ? e : new Error(String(e))); }
      mic.length = assistant.length = 0;
    }
  };
  try {
    microphone.connect(micGate);
    micGate.connect(node, 0, 0);
    assistantAfterMuteAndVolume.connect(node, 0, 1);
    node.connect(context.destination); // Processor output is silent; existing playback remains unchanged.
  } catch (e) { fail('Cannot connect recording taps'); throw e; }
  return {
    completed,
    setMicrophoneMuted(muted: boolean) { if (!done) micGate.gain.setValueAtTime(muted ? 0 : 1, context.currentTime); },
    stop() {
      if (!done && timer === undefined) {
        if (wallClock) sync();
        node.port.postMessage('stop');
        timer = setTimeout(() => fail('Audio recording stop timed out'), 1500);
      }
      return completed;
    },
    stopPartial() { if (!done) partial = true; return this.stop(); },
    discard() { fail('Audio recording discarded'); mic.length = assistant.length = 0; },
  };
}
