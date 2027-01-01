import assert from "node:assert/strict";
import test from "node:test";
import {
  alignBackendChunksToSource,
  buildSessionPayload,
  decideNavigationAction,
  resolvePlaybackPosition,
  shouldAcceptSessionEvent,
} from "../src/components/reader/readerPlayback.ts";

test("re-segmented backend chunks map back to exact Reader chunk and offsets", () => {
  const chapterChunks = [
    "Primera oración larga para dividir. Segunda oración en el mismo párrafo.",
    "Tercer bloque independiente.",
  ];
  const { targetText, spans } = buildSessionPayload(chapterChunks, 0, 0);
  // Backend splits chunk 0 into 2 smaller chunks and keeps chunk 1 as 1 chunk (3 != 2).
  const backendChunks = [
    "Primera oración larga para dividir.",
    "Segunda oración en el mismo párrafo.",
    "Tercer bloque independiente.",
  ];
  const session = alignBackendChunksToSource("doc-1", 0, 1, targetText, spans, backendChunks);

  const pos0 = resolvePlaybackPosition(session, 1, "doc-1", 0, 0, 0);
  const pos1 = resolvePlaybackPosition(session, 1, "doc-1", 0, 1, 0);
  const pos2 = resolvePlaybackPosition(session, 1, "doc-1", 0, 2, 0.5);

  assert.deepEqual(pos0, { chunkIdx: 0, charOffset: 0 });
  assert.equal(pos1?.chunkIdx, 0);
  assert.equal(pos1?.charOffset, chapterChunks[0].indexOf("Segunda"));
  assert.equal(pos2?.chunkIdx, 1);
  assert.ok((pos2?.charOffset ?? 0) > 0 && (pos2?.charOffset ?? 0) < chapterChunks[1].length);
});

test("reading from mid-paragraph preserves exact charOffset for both start and progress", () => {
  const chapterChunks = [
    "Inicio del párrafo que no debe sonar. Desde aquí empieza la lectura real.",
    "Siguiente párrafo completo.",
  ];
  const midStart = chapterChunks[0].indexOf("Desde aquí");
  const { targetText, spans } = buildSessionPayload(chapterChunks, 0, midStart);
  assert.equal(targetText.startsWith("Desde aquí"), true);

  const backendChunks = [
    "Desde aquí empieza la lectura real.",
    "Siguiente párrafo completo.",
  ];
  const session = alignBackendChunksToSource("doc-1", 2, 7, targetText, spans, backendChunks);

  assert.deepEqual(resolvePlaybackPosition(session, 7, "doc-1", 2, 0, 0), {
    chunkIdx: 0,
    charOffset: midStart,
  });
  const half = resolvePlaybackPosition(session, 7, "doc-1", 2, 0, 0.5);
  assert.equal(half?.chunkIdx, 0);
  assert.ok((half?.charOffset ?? 0) > midStart);
  assert.ok((half?.charOffset ?? 0) < chapterChunks[0].length);
});

test("late callbacks from previous doc, chapter, or generation are discarded", () => {
  const { targetText, spans } = buildSessionPayload(["Hola mundo."], 0, 0);
  const oldSession = alignBackendChunksToSource("doc-A", 0, 3, targetText, spans, ["Hola mundo."]);

  // Generation bumped after click/step/stop
  assert.equal(shouldAcceptSessionEvent(oldSession, 4, "doc-A", 0), false);
  assert.equal(resolvePlaybackPosition(oldSession, 4, "doc-A", 0, 0, 0.5), null);

  // Switched document
  assert.equal(shouldAcceptSessionEvent(oldSession, 3, "doc-B", 0), false);
  assert.equal(resolvePlaybackPosition(oldSession, 3, "doc-B", 0, 0, 0.5), null);

  // Switched chapter
  assert.equal(shouldAcceptSessionEvent(oldSession, 3, "doc-A", 1), false);
  assert.equal(resolvePlaybackPosition(oldSession, 3, "doc-A", 1, 0, 0.5), null);

  // Matching active session is accepted
  assert.equal(shouldAcceptSessionEvent(oldSession, 3, "doc-A", 0), true);
});

test("pause vs playing navigation decision is explicit", () => {
  assert.equal(decideNavigationAction(true), "restart");
  assert.equal(decideNavigationAction(false), "clear");
});
