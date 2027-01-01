import { expect } from 'vitest';
import { encoder, MS, pollUntil } from '@digi/test-support';
import type { TestRuntime } from '@digi/regression/support.ts';

/** Call in paused mode so socket throughput cannot change the inputs' guest times.
 * Read the firmware words on XFADE and the DSP block on the synths. */
export async function encoderBurst(
  { session, clock }: TestRuntime,
  label: string,
  keys: string[],
  direction: number,
  controls: () => Promise<number[]>,
) {
  const initial = await controls();
  const before = await session.status();
  for (let i = 1; i <= 32; i++) {
    const at = Number(before.elapsed) + i * 10 * MS;
    for (const key of keys) await session.client.inputTurn(encoder('ENC ' + key), direction * 4, at);
  }
  expect(Number((await session.status()).elapsed)).toBe(Number(before.elapsed));
  // A final packet from the previous burst can still move the knob.
  // Time the first change in the new direction separately from
  // traversing that overshoot at the stock acceleration rate.
  let previous = initial;
  const first = initial.map(() => Infinity);
  const elapsed = async () => (Number((await session.status()).elapsed) - Number(before.elapsed)) / MS - 10;
  const changed = await pollUntil(
    clock,
    async () => {
      const current = await controls();
      const ms = await elapsed();
      current.forEach((value, i) => {
        if (ms >= 0 && direction * (value - previous[i]!) > 0) first[i] = Math.min(ms, first[i]!);
      });
      previous = current;
      return current;
    },
    (v) => first.every(Number.isFinite) && v.every((p, i) => direction * (p - initial[i]!) > 0),
    { withinMs: 320, intervalMs: 5, message: label + ' ' + keys.join('/') + ' follow direction ' + direction },
  );
  const crossing = await elapsed();
  const done = await pollUntil(
    clock,
    () => session.status(),
    (s) => s.scheduled_inputs === 0 && s.cf.input_pending === 0,
    { withinMs: 800, intervalMs: 2, message: label + ' input queue' },
  );
  const drain = (Number(done.elapsed) - Number(before.elapsed)) / MS - 320;

  expect(first).toHaveLength(keys.length);
  expect(drain).toBeGreaterThanOrEqual(0);
  expect(drain).toBeLessThan(67);
  return { before, done, first, crossing, drain, changed };
}
