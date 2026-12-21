import type { LiveHistorySegment } from "./liveHistoryStore";

export async function transcribeLocalTake(baseUrl: string, mic: Blob, assistant: Blob, signal: AbortSignal) {
  const base = new URL(baseUrl);
  if (base.protocol !== "http:" || !["127.0.0.1", "[::1]"].includes(base.hostname) ||
      !base.port || base.username || base.password || base.pathname !== "/" || base.search || base.hash) {
    throw new Error("Invalid loopback History endpoint");
  }
  const data = new FormData();
  data.append("user_audio", mic, "microphone.wav");
  data.append("assistant_audio", assistant, "assistant.wav");
  const res = await fetch(new URL("/api/live/history/local-transcript", base.origin), {
    method: "POST", redirect: "error", credentials: "omit", referrerPolicy: "no-referrer", body: data, signal,
  });
  if (!res.ok) throw new Error("Offline History transcription failed");
  const result = await res.json();
  if (result.timing !== "window" || !Number.isFinite(result.durationSeconds) ||
      result.durationSeconds <= 0 || result.durationSeconds > 300 ||
      !Array.isArray(result.segments) || result.segments.length > 40) throw new Error("Invalid transcript");
  const segments: LiveHistorySegment[] = result.segments.map((row: LiveHistorySegment) => {
    if ((row.speaker !== "user" && row.speaker !== "assistant") || typeof row.text !== "string" ||
        !Number.isFinite(row.startSeconds) || !Number.isFinite(row.endSeconds) ||
        row.startSeconds < 0 || row.endSeconds! <= row.startSeconds || row.endSeconds! > result.durationSeconds)
      throw new Error("Invalid transcript window");
    return { speaker: row.speaker, text: row.text, startSeconds: row.startSeconds, endSeconds: row.endSeconds };
  });
  return segments;
}
