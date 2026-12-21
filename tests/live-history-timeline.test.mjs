import assert from 'node:assert/strict'
import { test } from 'node:test'
import { activeHistoryTurn, historyTime, parseRetentionLimit, confirmRetentionReduction } from '../src/components/liveHistoryTimeline.ts'
const turns = [
  { startSeconds: 1, endSeconds: 2, speaker: 'user', text: 'Hola' },
  { startSeconds: 3, endSeconds: 4, speaker: 'assistant', text: 'Buenas' },
  { startSeconds: 4, speaker: 'user', text: 'Todo bien' },
]
test('highlights the exact active sentence, not silence or a completed utterance', () => {
  assert.deepEqual([0, 1.5, 2.5, 3, 4, 6].map(t => activeHistoryTurn(turns, t)), [-1, 0, -1, 1, 2, 2])
})
test('production timestamp formatter handles hour crossings and invalid duration', () => {
  assert.equal(historyTime(3603.8), '1:00:03')
  assert.equal(historyTime(NaN), '0:00')
})


test('retention distinguishes no limit, valid range, and invalid input; reductions require confirmation', () => {
  assert.equal(parseRetentionLimit(''), null)
  assert.equal(parseRetentionLimit('0'), undefined)
  assert.equal(parseRetentionLimit('1'), 1)
  assert.equal(parseRetentionLimit('1000'), 1000)
  assert.equal(parseRetentionLimit('1001'), undefined)
  assert.equal(parseRetentionLimit('1.5'), undefined)
  assert.equal(parseRetentionLimit('-1'), undefined)
  assert.equal(confirmRetentionReduction(3, null, 4), true)
  assert.equal(confirmRetentionReduction(3, 10, 1), true)
  assert.equal(confirmRetentionReduction(3, null, 3), false)
  assert.equal(confirmRetentionReduction(null, 3, 4), false)
})

