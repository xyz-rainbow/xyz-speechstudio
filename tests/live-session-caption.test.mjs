import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const exports = {};
const js = ts.transpileModule(read('../src/lib/liveSessionCaption.ts'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;
runInNewContext(js, { exports });
const { appendSessionCaption } = exports;

test('session keeps streamed spacing and bounds long buffers without a broken surrogate', () => {
  assert.equal(appendSessionCaption('hola', ' mundo  '), 'hola mundo  ');
  assert.equal(appendSessionCaption('', '😀😀😀😀', 5), '😀😀');
  assert.equal(appendSessionCaption('', 'una dos tres cuatro', 13), 'tres cuatro');
});

test('only the session presentation trims blank trailing space', () => {
  const component = read('../src/components/LiveView.tsx');
  assert.match(component, /\{modelCaption\.trimEnd\(\)\}<\/p>/u);
  assert.match(component, /setModelCaption\(prev => appendSessionCaption\(prev, txt\)\)/u);
  assert.match(component, /emitCaptionOverlayText\("final", txt\)/u);
});
