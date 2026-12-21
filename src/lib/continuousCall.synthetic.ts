
import { ContinuousCall } from './continuousCall';
function check(value: unknown) { if (!value) throw new Error('Continuity assertion failed'); }
export async function testContinuousCall() {
  let now = 0, open = 0, connects = 0;
  const states: string[] = [];
  const runner = new ContinuousCall({
    capabilities: { reconnect: true, transcriptContext: true }, segmentMs: 1000, speakFirst: true,
    now: () => now, sleep: async ms => { now += ms; },
    onChange(s) {
      states.push(s.state);
      if (s.state === 'active' && s.segment === 1) {
        for (let i = 0; i < 10; i++) runner.appendTurn({ role: 'user', text: 'a'.repeat(400) });
      }
      if (s.segment === 2 && s.state === 'active') void runner.stop();
    },
    async connect(input) {
      check(open === 0); open++; connects++;
      check(input.speakFirst === (connects === 1));
      if (connects === 2) check(input.resume && input.context.length === 4);
      return { close: async () => { open--; } };
    },
  });
  const first = runner.start();
  check(runner.start() === first);
  await first;
  check(open === 0 && connects === 2 && states.includes('reconnecting'));
  check(runner.snapshot().elapsedMs >= 1350 && runner.snapshot().state === 'stopped');
  let attempts = 0;
  const failed = new ContinuousCall({ capabilities: { reconnect: true, transcriptContext: false },
    segmentMs: 1000, sleep: async () => {}, connect: async () => { attempts++; throw new Error(); },
  });
  await failed.start();
  check(attempts === 3 && failed.snapshot().state === 'failed');
  let lateClosed = false, release!: () => void;
  const late = new ContinuousCall({ capabilities: { reconnect: true, transcriptContext: false }, segmentMs: 1000,
    async connect() { await new Promise<void>(resolve => { release = resolve; }); return { close: async () => { lateClosed = true; } }; },
  });
  const pending = late.start(); await Promise.resolve(); const stop = late.stop();
  release(); await Promise.all([pending, stop]);
  check(lateClosed && late.snapshot().segment === 0);
}
