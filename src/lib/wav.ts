const MAX_WAV_RATE = 384000;
const MAX_RIFF_DATA_BYTES = 0xffffffff - 36;

function validateWavParams(byteLength: number, sampleRate: number): void {
  if (!Number.isInteger(sampleRate) || sampleRate < 1 || sampleRate > MAX_WAV_RATE) {
    throw new RangeError("Invalid sample rate");
  }
  if (byteLength > MAX_RIFF_DATA_BYTES) {
    throw new RangeError("WAV exceeds RIFF size");
  }
}

export function writeMonoPcm16Header(view: DataView, byteLength: number, sampleRate: number): void {
  const writeTag = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };
  writeTag(0, "RIFF");
  view.setUint32(4, 36 + byteLength, true);
  writeTag(8, "WAVE");
  writeTag(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeTag(36, "data");
  view.setUint32(40, byteLength, true);
}

export function encodeMonoInt16Wav(chunks: readonly Int16Array[], sampleRate: number): Blob {
  const byteLength = chunks.reduce((total, chunk) => total + chunk.length * 2, 0);
  validateWavParams(byteLength, sampleRate);
  const buffer = new ArrayBuffer(44 + byteLength);
  const view = new DataView(buffer);
  writeMonoPcm16Header(view, byteLength, sampleRate);
  let offset = 44;
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i++) {
      view.setInt16(offset, chunk[i], true);
      offset += 2;
    }
  }
  return new Blob([buffer], { type: "audio/wav" });
}

export function encodeMonoFloat32Wav(
  input: Float32Array | readonly Float32Array[],
  sampleRate: number,
): Blob {
  const chunks = input instanceof Float32Array ? [input] : input;
  const sampleCount = chunks.reduce((total, chunk) => total + chunk.length, 0);
  const byteLength = sampleCount * 2;
  validateWavParams(byteLength, sampleRate);
  const buffer = new ArrayBuffer(44 + byteLength);
  const view = new DataView(buffer);
  writeMonoPcm16Header(view, byteLength, sampleRate);
  let offset = 44;
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i++) {
      const s = Math.max(-1, Math.min(1, chunk[i]));
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      offset += 2;
    }
  }
  return new Blob([buffer], { type: "audio/wav" });
}
