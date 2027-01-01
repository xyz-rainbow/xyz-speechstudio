/**
 * Pure playback session alignment, stale-event guard, and serialized lifecycle
 * helpers for Reader.
 *
 * The backend TTS play-session endpoint may normalize whitespace and re-split
 * long paragraphs into smaller chunks (not 1:1 with Reader chapter chunks).
 * This module builds a character-level index from normalized text back to
 * original Reader character offsets and refuses to fabricate offsets on mismatch.
 */

export interface SourceSpan {
  chunkIdx: number;
  startOffset: number;
  endOffset: number;
  /** Offset inside the concatenated target text sent to TTS. */
  streamStart: number;
  /** Exclusive offset inside the concatenated target text. */
  streamEnd: number;
}

export interface SessionSegment {
  sessionIndex: number;
  chunkIdx: number;
  startOffset: number;
  endOffset: number;
  aligned: boolean;
}

export interface ReaderPlaybackSession {
  generation: number;
  docId: string;
  chapterIdx: number;
  segments: SessionSegment[];
}

export function buildSessionPayload(
  chapterChunks: string[],
  startChunkIdx: number,
  startCharOffset: number
): { targetText: string; spans: SourceSpan[] } {
  const safeStartCk = Math.max(0, Math.min(Math.max(0, chapterChunks.length - 1), startChunkIdx));
  const spans: SourceSpan[] = [];
  const pieces: string[] = [];
  let cursor = 0;

  for (let ck = safeStartCk; ck < chapterChunks.length; ck++) {
    const raw = chapterChunks[ck] ?? "";
    const rawStart = ck === safeStartCk ? Math.max(0, Math.min(raw.length, startCharOffset)) : 0;
    const slice = raw.slice(rawStart);
    const leadingTrim = slice.length - slice.trimStart().length;
    const trimmed = slice.trim();
    if (!trimmed) continue;

    const startOffset = rawStart + leadingTrim;
    const endOffset = startOffset + trimmed.length;
    if (pieces.length > 0) {
      cursor += 2; // "\n\n" separator
    }
    const streamStart = cursor;
    const streamEnd = streamStart + trimmed.length;
    pieces.push(trimmed);
    spans.push({ chunkIdx: ck, startOffset, endOffset, streamStart, streamEnd });
    cursor = streamEnd;
  }

  return { targetText: pieces.join("\n\n"), spans };
}

function normalizeForSearch(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Collapse consecutive whitespace/newlines into single spaces while keeping a
 * character-level map from each normalized index back to its original index.
 */
export function buildNormalizedIndex(text: string): {
  normalized: string;
  normToOrig: number[];
} {
  const chars: string[] = [];
  const normToOrig: number[] = [];
  let inSpace = true; // skip leading whitespace

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      if (!inSpace) {
        chars.push(" ");
        normToOrig.push(i);
        inSpace = true;
      }
    } else {
      chars.push(ch);
      normToOrig.push(i);
      inSpace = false;
    }
  }

  while (chars.length > 0 && chars[chars.length - 1] === " ") {
    chars.pop();
    normToOrig.pop();
  }

  return { normalized: chars.join(""), normToOrig };
}

function findSpanAtStreamOffset(spans: SourceSpan[], streamPos: number): SourceSpan | null {
  for (const span of spans) {
    if (streamPos >= span.streamStart && streamPos < span.streamEnd) {
      return span;
    }
  }
  return null;
}

/**
 * Map backend-returned TTS chunks back to exact `(chunkIdx, startOffset, endOffset)`
 * positions via a character-level normalized index. When a chunk cannot be matched,
 * it is marked `aligned: false` instead of fabricating an offset.
 */
export function alignBackendChunksToSource(
  docId: string,
  chapterIdx: number,
  generation: number,
  targetText: string,
  spans: SourceSpan[],
  backendChunks: string[]
): ReaderPlaybackSession {
  const segments: SessionSegment[] = [];
  if (spans.length === 0 || backendChunks.length === 0) {
    return { generation, docId, chapterIdx, segments };
  }

  const { normalized, normToOrig } = buildNormalizedIndex(targetText);
  let searchNormCursor = 0;

  for (let sessionIndex = 0; sessionIndex < backendChunks.length; sessionIndex++) {
    const needle = normalizeForSearch(backendChunks[sessionIndex] ?? "");
    if (!needle) {
      segments.push({ sessionIndex, chunkIdx: -1, startOffset: 0, endOffset: 0, aligned: false });
      continue;
    }

    const matchNormStart = normalized.indexOf(needle, searchNormCursor);
    if (matchNormStart === -1) {
      // Do not guess/fabricate an offset when alignment fails.
      segments.push({ sessionIndex, chunkIdx: -1, startOffset: 0, endOffset: 0, aligned: false });
      continue;
    }

    const matchNormEnd = matchNormStart + needle.length - 1;
    const origStart = normToOrig[matchNormStart];
    const origEndInclusive = normToOrig[Math.min(normToOrig.length - 1, matchNormEnd)];
    const origEnd = origEndInclusive + 1;

    const startSpan = findSpanAtStreamOffset(spans, origStart);
    if (!startSpan) {
      segments.push({ sessionIndex, chunkIdx: -1, startOffset: 0, endOffset: 0, aligned: false });
      searchNormCursor = matchNormEnd + 1;
      continue;
    }

    const relStart = Math.max(0, origStart - startSpan.streamStart);
    const segStart = Math.min(startSpan.endOffset, startSpan.startOffset + relStart);
    const segEnd = Math.min(startSpan.endOffset, startSpan.startOffset + Math.max(0, origEnd - startSpan.streamStart));

    segments.push({
      sessionIndex,
      chunkIdx: startSpan.chunkIdx,
      startOffset: segStart,
      endOffset: Math.max(segStart, segEnd),
      aligned: true,
    });

    searchNormCursor = Math.min(normalized.length, matchNormEnd + 1);
  }

  return { generation, docId, chapterIdx, segments };
}

export function shouldAcceptSessionEvent(
  session: ReaderPlaybackSession | null,
  activeGeneration: number,
  activeDocId: string | null,
  activeChapterIdx: number
): session is ReaderPlaybackSession {
  if (!session || !activeDocId) return false;
  return (
    session.generation === activeGeneration &&
    session.docId === activeDocId &&
    session.chapterIdx === activeChapterIdx
  );
}

export function resolvePlaybackPosition(
  session: ReaderPlaybackSession | null,
  activeGeneration: number,
  activeDocId: string | null,
  activeChapterIdx: number,
  backendChunkIdx: number,
  ratio = 0
): { chunkIdx: number; charOffset: number } | null {
  if (!shouldAcceptSessionEvent(session, activeGeneration, activeDocId, activeChapterIdx)) {
    return null;
  }
  const seg = session.segments[backendChunkIdx];
  if (!seg || !seg.aligned || seg.chunkIdx < 0) return null;
  const clamped = Math.min(1, Math.max(0, Number.isFinite(ratio) ? ratio : 0));
  const len = Math.max(0, seg.endOffset - seg.startOffset);
  const charOffset = len > 0 ? Math.min(seg.endOffset - 1, seg.startOffset + Math.floor(clamped * len)) : seg.startOffset;
  return { chunkIdx: seg.chunkIdx, charOffset };
}

export function decideNavigationAction(wasActive: boolean): "restart" | "clear" {
  return wasActive ? "restart" : "clear";
}

/**
 * Serializes async session lifecycle operations (cancel -> clear -> start) so a
 * delayed cleanup from an older generation can never wipe a newer session.
 */
export function createSessionQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    enqueue<T>(task: () => Promise<T>): Promise<T> {
      const run = tail.then(task, task);
      tail = run.catch(() => undefined);
      return run;
    },
  };
}
