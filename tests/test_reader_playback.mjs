import assert from "node:assert/strict";
import test from "node:test";
import {
  alignBackendChunksToSource,
  buildNormalizedIndex,
  buildSessionPayload,
  createSessionQueue,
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

test("normalized index maps consecutive spaces and line breaks back to exact original offsets", () => {
  const chapterChunks = [
    "Hola    mundo.\n\nSegunda   línea con\tsaltos.",
  ];
  const { targetText, spans } = buildSessionPayload(chapterChunks, 0, 0);
  const { normalized, normToOrig } = buildNormalizedIndex(targetText);
  assert.equal(normalized, "Hola mundo. Segunda línea con saltos.");
  // Index of 'S' in normalized text must map directly to original 'S' after "\n\n"
  const sNorm = normalized.indexOf("Segunda");
  assert.equal(normToOrig[sNorm], chapterChunks[0].indexOf("Segunda"));

  const session = alignBackendChunksToSource(
    "doc-1",
    0,
    1,
    targetText,
    spans,
    ["Hola mundo.", "Segunda línea con saltos."]
  );
  assert.deepEqual(resolvePlaybackPosition(session, 1, "doc-1", 0, 1, 0), {
    chunkIdx: 0,
    charOffset: chapterChunks[0].indexOf("Segunda"),
  });
});

test("unmatched backend chunk does not fabricate an offset", () => {
  const { targetText, spans } = buildSessionPayload(["Texto real original."], 0, 0);
  const session = alignBackendChunksToSource("doc-1", 0, 1, targetText, spans, ["Fragmento inexistente"]);
  assert.equal(session.segments[0].aligned, false);
  assert.equal(resolvePlaybackPosition(session, 1, "doc-1", 0, 0, 0.5), null);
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

  assert.equal(shouldAcceptSessionEvent(oldSession, 4, "doc-A", 0), false);
  assert.equal(resolvePlaybackPosition(oldSession, 4, "doc-A", 0, 0, 0.5), null);

  assert.equal(shouldAcceptSessionEvent(oldSession, 3, "doc-B", 0), false);
  assert.equal(resolvePlaybackPosition(oldSession, 3, "doc-B", 0, 0, 0.5), null);

  assert.equal(shouldAcceptSessionEvent(oldSession, 3, "doc-A", 1), false);
  assert.equal(resolvePlaybackPosition(oldSession, 3, "doc-A", 1, 0, 0.5), null);

  assert.equal(shouldAcceptSessionEvent(oldSession, 3, "doc-A", 0), true);
});

test("serialized lifecycle queue prevents delayed clear from wiping a newer start", async () => {
  const queue = createSessionQueue();
  const events = [];
  let activeGen = 0;

  // Gen 1 stop triggers a slow cancel+clear
  activeGen = 1;
  const pStop = queue.enqueue(async () => {
    events.push("gen1:clear:start");
    await new Promise((r) => setTimeout(r, 25));
    events.push("gen1:clear:end");
  });

  // Gen 2 starts immediately while gen 1 clear is still running
  activeGen = 2;
  const myGen = activeGen;
  const pStart = queue.enqueue(async () => {
    events.push("gen2:check");
    if (myGen !== activeGen) return "aborted";
    events.push("gen2:start");
    return "started";
  });

  // Gen 3 supersedes gen 2 before it runs
  const pGen2Superseded = queue.enqueue(async () => {
    if (2 !== activeGen) {
      events.push("stale:skipped");
      return "skipped";
    }
    return "should-not-run";
  });
  activeGen = 3;

  await Promise.all([pStop, pStart, pGen2Superseded]);
  assert.deepEqual(events.slice(0, 3), ["gen1:clear:start", "gen1:clear:end", "gen2:check"]);
  assert.equal(events.includes("gen2:start"), false);
  assert.equal(events.includes("stale:skipped"), true);
});

test("pause vs playing navigation decision is explicit", () => {
  assert.equal(decideNavigationAction(true), "restart");
  assert.equal(decideNavigationAction(false), "clear");
});
