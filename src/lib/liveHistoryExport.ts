import type { StoredLiveTake } from "./liveHistoryStore.js";

type Mono = { bytes: DataView; rate: number; count: number };
async function readTrack(track?: Blob): Promise<Mono | undefined> {
  if (!track) return undefined;
  const bytes = new DataView(await track.arrayBuffer());
  if (bytes.byteLength < 44 || bytes.getUint32(0) !== 0x52494646 ||
      bytes.getUint32(8) !== 0x57415645 || bytes.getUint32(12) !== 0x666d7420 ||
      bytes.getUint32(16,true) !== 16 || bytes.getUint16(20,true) !== 1 ||
      bytes.getUint16(22,true) !== 1 || bytes.getUint16(34,true) !== 16 ||
      bytes.getUint32(36) !== 0x64617461) throw new Error("Unsupported history WAV");
  const size = bytes.getUint32(40,true);
  const rate = bytes.getUint32(24,true);
  if (size % 2 || size > bytes.byteLength - 44 || !rate) throw new Error("Invalid history WAV");
  return { bytes, rate, count: size/2 };
}

export async function exportLiveTake(take: Pick<StoredLiveTake,"userAudio"|"assistantAudio">): Promise<Blob> {
  const [mic,voice] = await Promise.all([readTrack(take.userAudio),readTrack(take.assistantAudio)]);
  if (!mic && !voice) throw new Error("No audio in this take");
  if (mic && voice && (mic.rate !== voice.rate || mic.count !== voice.count)) throw new Error("History tracks do not share a clock");
  const base = (mic ?? voice)!;
  const wave = new ArrayBuffer(44 + base.count*2);
  new Uint8Array(wave,0,44).set(new Uint8Array(base.bytes.buffer,0,44));
  const result = new DataView(wave);
  const gain = mic && voice ? .5 : 1;
  for (let i=0; i<base.count;i++) {
    const pos = 44+i*2;
    const mixed = ((mic?.bytes.getInt16(pos,true) ?? 0) + (voice?.bytes.getInt16(pos,true) ?? 0))*gain;
    result.setInt16(pos,Math.round(mixed),true);
  }
  return new Blob([wave],{type:"audio/wav"});
}

export async function downloadLiveTake(take: StoredLiveTake) {
  const blob = await exportLiveTake(take);
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  const timestamp = take.createdAt.slice(0,19).replace(/[^0-9T-]/g,"-");
  link.href = url;
  link.download = `speech-studio-${timestamp}.wav`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url),30_000);
}

