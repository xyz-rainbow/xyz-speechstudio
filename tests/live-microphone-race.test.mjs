import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const source = readFileSync(new URL('../src/lib/liveDialogueClient.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
function createClient(getUserMedia) {
  const exports = {};
  // Run the real client method without loading browser dependencies.
  runInNewContext(compiled, {
    exports,
    require: () => ({ microphoneConstraints: () => ({}) }),
    navigator: { mediaDevices: { getUserMedia } },
  });
  return Object.assign(Object.create(exports.LiveDialogueClient.prototype), { closed: false });
}

test('hang-up while resuming AudioContext never requests microphone', async () => {
  let resolve, requested = 0;
  const client = createClient(() => { requested++; });
  client.audioCtx = { resume: () => new Promise(r => { resolve = r; }) };
  const capture = client.startAudioCapture();
  client.closed = true;
  resolve();
  await capture;
  assert.equal(requested, 0);
});

test('stream resolving for a replaced AudioContext is stopped', async () => {
  let resolve, stopCount = 0;
  let getRequested;
  const requested = new Promise(r => { getRequested = r; });
  const client = createClient(() => new Promise(r => { resolve = r; getRequested(); }));
  client.audioCtx = { resume: async () => {} };
  const capture = client.startAudioCapture();
  await requested;
  assert.equal(typeof resolve, 'function');
  client.audioCtx = {};
  resolve({ getTracks: () => [{ stop: () => { stopCount++; } }] });
  await capture;
  assert.equal(stopCount, 1);
});
