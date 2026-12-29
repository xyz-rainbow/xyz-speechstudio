
export type TranscriptTurn = { role: 'user' | 'assistant'; text: string };
export type ContinuityState = 'connecting' | 'active' | 'reconnecting' | 'stopped' | 'failed';
export type ContinuitySnapshot = {
  state: ContinuityState; elapsedMs: number; segment: number; retries: number;
  gapSinceMs: number | null; context: 'none' | 'partial'; reason?: string;
};
export type ContinuousConnection = { close(): Promise<void>; ended?: Promise<unknown> };
export type ContinuityOptions = {
  connect(input: { signal: AbortSignal; resume: boolean; speakFirst: boolean; summary: readonly TranscriptTurn[]; context: readonly TranscriptTurn[] }): Promise<ContinuousConnection>;
  capabilities: { reconnect: boolean; transcriptContext: boolean };
  segmentMs: number;
  quiet?: () => boolean;
  afterCloseMs?: number;
  speakFirst?: boolean;
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  onChange?: (state: ContinuitySnapshot) => void;
};
function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>(resolve => {
    if (signal.aborted) { resolve(); return; }
    let timer: ReturnType<typeof setTimeout>;
    const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
    timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

export class ContinuousCall {
  private readonly abort = new AbortController();
  private readonly now: () => number;
  private readonly wait: NonNullable<ContinuityOptions['sleep']>;
  private readonly segmentMs: number;
  private readonly turns: TranscriptTurn[] = [];
  private highlights: TranscriptTurn[] = [];
  private startAt: number | null = null;
  private elapsed = 0;
  private task: Promise<void> | null = null;
  private state: ContinuityState = 'stopped';
  private segment = 0;
  private retries = 0;
  private gapSinceMs: number | null = null;
  private reason?: string;

  private readonly options: ContinuityOptions;

  constructor(options: ContinuityOptions) {
    this.options = options;
    if (!options.capabilities.reconnect) throw new Error('Engine does not support continuous calls');
    if (!Number.isFinite(options.segmentMs) || options.segmentMs < 1000 || options.segmentMs > 900000) throw new RangeError('Segment duration must be 1–900 seconds');
    this.segmentMs = options.segmentMs;
    this.now = options.now ?? (() => performance.now());
    this.wait = options.sleep ?? sleep;
  }

  snapshot(): ContinuitySnapshot {
    if (this.startAt !== null && this.state !== 'stopped' && this.state !== 'failed') {
      this.elapsed = Math.max(this.elapsed, this.now() - this.startAt);
    }
    return { state: this.state, elapsedMs: this.elapsed, segment: this.segment,
      retries: this.retries, gapSinceMs: this.gapSinceMs,
      context: this.segment > 1 || this.gapSinceMs !== null ? 'partial' : 'none', reason: this.reason };
  }

  appendTurn(turn: TranscriptTurn) {
    if (!this.options.capabilities.transcriptContext || !(this.state === 'active' || this.state === 'reconnecting')) return;
    const text = turn.text.trim().slice(0, 400);
    if (!text) return;
    this.turns.push({ role: turn.role, text });
    while (this.turns.length > 6 || this.turns.reduce((sum, t) => sum + t.text.length, 0) > 1600) {
      const old = this.turns.shift()!;
      // Extractive summary: keep a short quote from the first user turn.
      const excerpt = { role: old.role, text: old.text.split(/(?<=[.!?])\s/)[0].slice(0, 120) };
      if (old.role === 'user' && !this.highlights.some(t => t.role === 'user')) this.highlights.unshift(excerpt);
      else this.highlights.push(excerpt);
      if (this.highlights.length > 3) this.highlights.splice(this.highlights[0].role === 'user' ? 1 : 0, 1);
    }
  }

  start(): Promise<void> {
    if (this.abort.signal.aborted) return Promise.resolve();
    if (!this.task) {
      this.startAt = this.now();
      this.task = Promise.resolve().then(() => this.run());
    }
    return this.task;
  }

  async stop(): Promise<void> {
    this.abort.abort();
    await this.task;
  }

  private update(state: ContinuityState, reason?: string) {
    this.snapshot();
    this.state = state;
    this.reason = reason;
    try { this.options.onChange?.(this.snapshot()); } catch { /* UI observers cannot affect the call */ }
  }

  private async run() {
    const signal = this.abort.signal;
    try {
      if (signal.aborted) return;
      this.update('connecting');
      let attempts = 0, shortSegments = 0;
      while (!signal.aborted) {
        let connection: ContinuousConnection;
        const resume = this.segment > 0;
        try {
          connection = await this.options.connect({ signal, resume,
            speakFirst: !resume && attempts === 0 && this.options.speakFirst === true,
            summary: resume ? this.highlights.slice() : [],
            context: resume ? this.turns.map(t => ({ ...t })) : [],
          });
        } catch {
          if (signal.aborted) break;
          if (++attempts >= 3) { this.update('failed', 'Reconnect attempts exhausted'); return; }
          this.retries++;
          this.gapSinceMs ??= this.snapshot().elapsedMs;
          this.update('reconnecting', 'Connection unavailable');
          await this.wait(500 * 2 ** (attempts - 1), signal);
          continue;
        }
        let unstable = false;
        try {
          if (signal.aborted) break;
          const openedAt = this.now();
          attempts = 0;
          this.segment++;
          this.gapSinceMs = null;
          this.update('active');
          const timer = new AbortController();
          const abortTimer = () => timer.abort();
          signal.addEventListener('abort', abortTimer, { once: true });
          if (signal.aborted) timer.abort();
          try {
            const deadline = async () => {
              const margin = this.options.quiet ? Math.min(8000, this.segmentMs * .2) : 0;
              await this.wait(this.segmentMs - margin, timer.signal);
              for (let left = margin; left > 0 && !timer.signal.aborted && !this.options.quiet?.(); left -= 100)
                await this.wait(Math.min(left, 100), timer.signal);
            };
            await Promise.race([deadline(), connection.ended?.then(() => {}, () => {}) ?? new Promise<void>(() => {})]);
          } finally {
            timer.abort(); signal.removeEventListener('abort', abortTimer);
          }
          unstable = this.now() - openedAt < Math.min(750, this.segmentMs);
          if (!signal.aborted) {
            this.gapSinceMs = this.snapshot().elapsedMs;
            this.update('reconnecting', 'Audio pauses between connections');
          }
        } finally {
          // A failed close must never be followed by a second connection.
          await connection.close();
        }
        shortSegments = unstable ? shortSegments + 1 : 0;
        if (!signal.aborted && shortSegments >= 3) { this.update('failed', 'Connection repeatedly ended immediately'); return; }
        if (!signal.aborted) await this.wait(this.options.afterCloseMs ?? 350, signal);
      }
    } catch {
      if (!signal.aborted) { this.update('failed', 'Call could not be safely continued'); return; }
    } finally {
      if (this.state !== 'failed' || signal.aborted) this.update('stopped');
      this.turns.length = this.highlights.length = 0;
    }
  }
}
