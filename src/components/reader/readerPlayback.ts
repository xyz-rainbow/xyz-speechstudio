/**
 * Pure playback session alignment & stale-event guard helpers for Reader.
 *
 * The backend TTS play-session endpoint may re-split long paragraphs into
 * smaller chunks (not necessarily 1:1 with Reader chapter chunks). This module
 * tracks exact character offsets back to the original Reader chunks and guards
 * against late callbacks from superseded sessions.
 */

export interface SourceSpan {
  chunkIdx: number;
  startOffset: number;
  endOffset: number;
  /** Offset inside the concatenated normalized target text sent to TTS. */
  streamStart: number;
  /** Exclusive offset inside the concatenated normalized target text. */
  streamEnd: number;
}

export interface SessionSegment {
  sessionIndex: number;
  chunkIdx: number;
  startOffset: number;
  endOffset: number;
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

function findSpanAtStreamOffset(spans: SourceSpan[], streamPos: number): SourceSpan | null {
  if (spans.length === 0) return null;
  for (const span of spans) {
    if (streamPos >= span.streamStart && streamPos < span.streamEnd) {
      return span;
    }
  }
  // If streamPos lands in a separator, advance to the next span when possible.
  for (const span of spans) {
    if (span.streamStart >= streamPos) return span;
  }
  return spans[spans.length - 1];
}

function normalizeForSearch(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Map backend-returned TTS chunks (which may be re-segmented/split) back to
 * exact `(chunkIdx, startOffset, endOffset)` positions inside the original
 * Reader chapter chunks.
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

  let searchCursor = 0;
  for (let sessionIndex = 0; sessionIndex < backendChunks.length; sessionIndex++) {
    const rawBackend = (backendChunks[sessionIndex] ?? "").trim();
    if (!rawBackend) {
      const fallback = findSpanAtStreamOffset(spans, searchCursor) ?? spans[spans.length - 1];
      segments.push({
        sessionIndex,
        chunkIdx: fallback.chunkIdx,
        startOffset: fallback.startOffset,
        endOffset: fallback.endOffset,
      });
      continue;
    }

    let matchStart = targetText.indexOf(rawBackend, searchCursor);
    let matchLen = rawBackend.length;

    if (matchStart === -1) {
      // Fallback: probe a shorter prefix so minor whitespace normalization does not lose alignment.
      const probe = normalizeForSearch(rawBackend).slice(0, Math.min(28, rawBackend.length));
      if (probe) {
        const directIdx = targetText.indexOf(probe, searchCursor);
        if (directIdx !== -1) {
          matchStart = directIdx;
        }
      }
    }

    if (matchStart === -1) {
      matchStart = searchCursor;
    }

    const startSpan = findSpanAtStreamOffset(spans, matchStart) ?? spans[spans.length - 1];
    const relStart = Math.max(0, matchStart - startSpan.streamStart);
    const segStart = Math.min(startSpan.endOffset, startSpan.startOffset + relStart);
    const matchEnd = matchStart + matchLen;
    const sameSpanEnd = Math.min(startSpan.endOffset, startSpan.startOffset + Math.max(0, matchEnd - startSpan.streamStart));

    segments.push({
      sessionIndex,
      chunkIdx: startSpan.chunkIdx,
      startOffset: segStart,
      endOffset: Math.max(segStart, sameSpanEnd),
    });

    searchCursor = Math.min(targetText.length, matchEnd);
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
  if (!seg) return null;
  const clamped = Math.min(1, Math.max(0, Number.isFinite(ratio) ? ratio : 0));
  const len = Math.max(0, seg.endOffset - seg.startOffset);
  const charOffset = len > 0 ? Math.min(seg.endOffset - 1, seg.startOffset + Math.floor(clamped * len)) : seg.startOffset;
  return { chunkIdx: seg.chunkIdx, charOffset };
}

export function decideNavigationAction(wasActive: boolean): "restart" | "clear" {
  return wasActive ? "restart" : "clear";
}
