import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeMonoFloat32Wav, encodeMonoInt16Wav } from "../src/lib/wav.ts";

function readTag(view, offset) {
  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3),
  );
}

test("encodeMonoInt16Wav writes valid PCM16 RIFF header and preserves multi-chunk samples", async () => {
  const blob = encodeMonoInt16Wav([new Int16Array([0, -32768]), new Int16Array([32767, -1234])], 24000);
  assert.equal(blob.type, "audio/wav");
  const view = new DataView(await blob.arrayBuffer());
  assert.equal(readTag(view, 0), "RIFF");
  assert.equal(view.getUint32(4, true), 36 + 8);
  assert.equal(readTag(view, 8), "WAVE");
  assert.equal(readTag(view, 12), "fmt ");
  assert.equal(view.getUint32(16, true), 16);
  assert.equal(view.getUint16(20, true), 1);
  assert.equal(view.getUint16(22, true), 1);
  assert.equal(view.getUint32(24, true), 24000);
  assert.equal(view.getUint32(28, true), 48000);
  assert.equal(view.getUint16(32, true), 2);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(readTag(view, 36), "data");
  assert.equal(view.getUint32(40, true), 8);
  assert.deepEqual(
    [view.getInt16(44, true), view.getInt16(46, true), view.getInt16(48, true), view.getInt16(50, true)],
    [0, -32768, 32767, -1234],
  );
});

test("encodeMonoFloat32Wav supports single array, multi-chunk, and clamps out-of-range samples", async () => {
  const single = new DataView(await encodeMonoFloat32Wav(new Float32Array([-1.5, 0, 1.5]), 16000).arrayBuffer());
  assert.deepEqual(
    [single.getInt16(44, true), single.getInt16(46, true), single.getInt16(48, true)],
    [-32768, 0, 32767],
  );

  const multi = new DataView(
    await encodeMonoFloat32Wav([new Float32Array([-1]), new Float32Array([0.5, 2.0])], 48000).arrayBuffer(),
  );
  assert.equal(multi.getUint32(24, true), 48000);
  assert.equal(multi.getUint32(40, true), 6);
  assert.deepEqual(
    [multi.getInt16(44, true), multi.getInt16(46, true), multi.getInt16(48, true)],
    [-32768, 16383, 32767],
  );
});

test("WAV encoders reject invalid sample rates with RangeError", () => {
  for (const rate of [0, -1, 1.5, 500000]) {
    assert.throws(() => encodeMonoInt16Wav([new Int16Array([0])], rate), RangeError);
    assert.throws(() => encodeMonoFloat32Wav(new Float32Array([0]), rate), RangeError);
  }
});
