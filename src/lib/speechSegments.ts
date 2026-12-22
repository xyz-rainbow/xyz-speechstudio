/** Segment microphone audio at pauses while retaining a short lead-in. */
export class SpeechSegments {
  private lead: Float32Array[] = [];
  private leadLength = 0;
  private speech: Float32Array[] = [];
  private length = 0;
  private silence = 0;
  private rate: number;
  private emit: (samples: Float32Array[]) => void;
  constructor(rate: number, emit: (samples: Float32Array[]) => void) {
    this.rate = rate;
    this.emit = emit;
  }

  push(samples: Float32Array, threshold = 0.004): void {
    if (!samples.length) return;
    const chunk = new Float32Array(samples);
    let sum = 0;
    for (const value of chunk) sum += value * value;
    const voiced = Math.sqrt(sum / chunk.length) >= threshold;
    if (!this.speech.length && !voiced) {
      this.lead.push(chunk); this.leadLength += chunk.length;
      while (this.lead.length > 1 && this.leadLength - this.lead[0].length >= this.rate * 0.35)
        this.leadLength -= this.lead.shift()!.length;
      return;
    }
    if (!this.speech.length) {
      this.speech = this.lead; this.length = this.leadLength;
      this.lead = []; this.leadLength = 0;
    }
    this.speech.push(chunk); this.length += chunk.length;
    this.silence = voiced ? 0 : this.silence + chunk.length;
    if (this.silence >= this.rate * 0.6 || this.length >= this.rate * 10) this.flush();
  }

  flush(): void {
    if (this.speech.length) this.emit(this.speech);
    this.speech = []; this.length = 0; this.silence = 0;
    this.lead = []; this.leadLength = 0;
  }
}
