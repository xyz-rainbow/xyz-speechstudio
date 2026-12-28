import { test } from 'node:test'
import { testContinuousCall } from '../src/lib/continuousCall.synthetic.ts'

test('Haru segment handoff, bounded memory, abort and engine failures', testContinuousCall)
