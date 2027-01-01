import { expect, test } from 'vitest';
import { cardRig } from '@digi/regression/runtime/card-rig.ts';
import { openDigikitMenu } from '@digi/regression/runtime/flows/menu.ts';
import { cardStore } from '@digi/regression/runtime/device-data.ts';
import { rootsOf } from '@digi/regression/runtime/image-roots.ts';
import { stableFrameHash } from '@digi/regression/runtime/panel-waits.ts';
import { memory } from '@digi/regression/runtime/memory.ts';
import { sendMidi } from '@digi/regression/runtime/midi.ts';
import { dspBytes } from '@digi/regression/runtime/dsp-state.ts';
import { MS, encoder, pollUntil } from '@digi/test-support';
import { bytes, DYN, voiceRig } from './rig.ts';

const kit = cardRig('dt2', 'voice-controls', {
  devices: ['dt2'],
  dsp: 'sharc',
  roots: rootsOf('voice-controls'),
  project: true,
  uploads: true,
  relaxFs: true,
  initial: () => ({ selection: [] }),
  storeExtra: [cardStore('dt2').setB],
});
const vr = voiceRig(kit);

// Frame word 0xec is SRC LEVEL on the stock sample machine. Every borrowed
// slot must receive the same edit. The paused daemon advances in 1 ms steps.
test('encoder edits reach the DSP with every track dynamic', async () => {
  const rt = await vr.loadSines('controls');
  const { session } = rt;
  const levels = async (count: number) => {
    const data = await dspBytes(session, 0x2558dc, 0xda + 96 * count);
    return Array.from({ length: count }, (_, i) => data.readUInt16LE(0xec + 96 * i));
  };
  const mem = memory(session);
  const readKnob = () => mem.soundParam(0, 34);
  const client = session.client;
  const dyn = Array(16).fill(DYN);
  expect(await bytes(rt, vr.sym('vp_voices'), 16)).toEqual(dyn);
  await rt.ui.tap('SRC', { until: { drained: true } });
  for (const n of [1, 16]) {
    const notes = n === 1 ? [48] : Array.from({ length: 15 }, (_, i) => 49 + i);
    await client.pcProbeSet({ keep: 1, probes: [{ pc: vr.sym('vp_select'), label: 'select', stack: 0 }] });
    await sendMidi(
      rt,
      notes.flatMap((note) => [0x90, note, 96]),
    );
    await pollUntil(
      rt.clock,
      () => bytes(rt, vr.sym('vp_gate'), 16),
      (v) => v.filter(Boolean).length === n,
      { withinMs: 1500, message: 'gate count ' + n },
    );
    expect((await client.pcProbeReport()).probes[0]!.count).toBe(notes.length);
    await client.pcProbeClear();
    const { owner, log } = await vr.pool(rt);
    expect(owner.slice(0, n)).toEqual(Array(n).fill(0));
    expect(log.map((e) => e.note).sort((a, b) => a - b)).toEqual(Array.from({ length: n }, (_, i) => 48 + i));
    // Count guest instructions from the entry to the return into stock.
    // Pair completed calls only. A probe may begin or end mid-interrupt.
    await client.pcProbeSet({
      keep: 64,
      probes: [
        { pc: vr.sym('vp_frame'), label: 'entry', stack: 0 },
        { pc: vr.sym('hook.cf.voice.site.frame_end.return'), label: 'exit', stack: 0 },
      ],
    });
    const report = await pollUntil(
      rt.clock,
      () => client.pcProbeReport(),
      (r) => r.probes.find((p) => p.label === 'exit')!.count >= 32,
      { withinMs: 100, intervalMs: 4, message: '32 completed voice frames' },
    );
    await client.pcProbeClear();
    const exits = report.probes.find((p) => p.label === 'exit')!.hits.map((h) => h.icount);
    const costs = report.probes
      .find((p) => p.label === 'entry')!
      .hits.flatMap((h) => {
        const exit = exits.find((end) => end > h.icount);
        return exit === undefined ? [] : [exit - h.icount];
      })
      .sort((a, b) => a - b);
    expect(costs.length).toBeGreaterThanOrEqual(31);
    const frameInstructions = costs[Math.floor(costs.length / 2)];
    // Stock consumes some initial counts after a rest. Record that separately.
    // Require two consecutive writes before timing continuous movement.
    let consecutive = 0;
    let warmup = 0;
    const first = await rt.clock.now();
    while (warmup < 8 && consecutive < 2) {
      const before = await readKnob();
      const hits = (await session.status()).heartbeat.mainloop_hits;
      await client.inputTurn(encoder('ENC H'), -8);
      await pollUntil(
        rt.clock,
        () => session.status(),
        (s) => s.heartbeat.mainloop_hits >= hits + 3,
        { withinMs: 250, intervalMs: 2, message: 'main loop during initial movement' },
      );
      consecutive = (await readKnob()) < before ? consecutive + 1 : 0;
      warmup++;
    }
    expect(consecutive).toBe(2);
    const warmMs = Math.round((await rt.clock.now()) - first);
    const start = await session.status();
    const times: number[] = [];
    const soundTimes: number[] = [];
    for (let i = 0; i < 24; i++) {
      const step = i % 8 < 4 ? -1 : 1;
      const before = await readKnob();
      const t = await rt.clock.now();
      await client.inputTurn(encoder('ENC H'), 8 * step);
      await pollUntil(rt.clock, readKnob, (value) => (value - before) * step > 0, {
        withinMs: 250,
        intervalMs: 1,
        message: 'SRC Level changed on the track',
      });
      times.push(Math.round((await rt.clock.now()) - t));
      const changed = await pollUntil(
        rt.clock,
        () => levels(n),
        (v) => (v[0]! - before) * step > 0,
        { withinMs: 250, intervalMs: 1, message: 'Level reached the DSP' },
      );
      soundTimes.push(Math.round((await rt.clock.now()) - t));
      expect(changed).toEqual(Array(n).fill(changed[0]));
    }
    const end = await session.status();
    const misses = Number(end.audio?.missing_blocks) - Number(start.audio?.missing_blocks);
    const loops = end.heartbeat.mainloop_hits - start.heartbeat.mainloop_hits;
    const blocks = Number(end.audio?.frames) - Number(start.audio?.frames);
    console.log(
      'encoder',
      JSON.stringify({
        n,
        times,
        soundTimes,
        warmup,
        warmMs,
        frameInstructions,
        misses,
        loops,
        blocks,
        image: end.firmware?.syx_sha256,
      }),
    );
    expect(Math.max(...soundTimes), 'continuous encoder response within two 30 Hz refreshes').toBeLessThanOrEqual(67);
    expect(misses).toBe(0);
    expect(end.heartbeat.stall_count).toBe(start.heartbeat.stall_count);
    expect((await vr.stats(rt))[3]).toBe(0);
    expect((await vr.pool(rt)).gate.filter(Boolean)).toHaveLength(n);
  }
  // Schedule independently of processing, so a slow UI cannot throttle the producer.
  const start = await session.status();
  const a = await mem.soundParam(0, 25);
  const h = await readKnob();
  const pairs = 32;
  const periodMs = 10;
  for (let i = 1; i <= pairs; i++) {
    const at = Number(start.elapsed) + i * MS * periodMs;
    await client.inputTurn(encoder('ENC H'), -2, at);
    await client.inputTurn(encoder('ENC A'), 2, at);
  }
  const done = await pollUntil(
    rt.clock,
    () => session.status(),
    (s) => s.scheduled_inputs === 0 && s.cf.input_pending === 0,
    { withinMs: 600, intervalMs: 2, message: 'encoder burst drained' },
  );
  await pollUntil(
    rt.clock,
    () => session.status(),
    (s) => s.heartbeat.mainloop_hits >= done.heartbeat.mainloop_hits + 2,
    { withinMs: 200, intervalMs: 2, message: 'UI processed the burst' },
  );
  const end = await session.status();
  const drainMs = (Number(done.elapsed) - Number(start.elapsed)) / MS - pairs * periodMs;
  const misses = Number(end.audio?.missing_blocks) - Number(start.audio?.missing_blocks);
  const tune = await mem.soundParam(0, 25);
  const level = await readKnob();
  console.log(
    'burst',
    JSON.stringify({
      a,
      h,
      tune,
      level,
      drainMs,
      hits: end.heartbeat.mainloop_hits - start.heartbeat.mainloop_hits,
      misses,
    }),
  );
  expect(tune).toBeGreaterThan(a);
  expect(level).toBeLessThan(h);
  expect(drainMs).toBeGreaterThanOrEqual(0);
  expect(drainMs).toBeLessThanOrEqual(67);
  expect(misses).toBe(0);
  expect(end.heartbeat.stall_count).toBe(start.heartbeat.stall_count);
  expect((await vr.pool(rt)).gate).toEqual(Array(16).fill(1));
  expect(new Set(await levels(16)).size).toBe(1);
  await sendMidi(rt, Array.from({ length: 16 }, (_, i) => [0x80, 48 + i, 0]).flat());
  await pollUntil(
    rt.clock,
    () => bytes(rt, vr.sym('vp_gate'), 16),
    (v) => v.every((g) => g === 0),
    { withinMs: 1000, message: 'all 16 gates released' },
  );
  await session.expectNoFault('controls');
}, 180000);

test('VOICES arrows step the current track without opening the picker', async () => {
  const rt = await kit.load('voice-arrows', { selection: [] });
  const press = (key: string) => rt.ui.tap(key, { until: { drained: true } });
  const plan = () => bytes(rt, vr.sym('vp_voices'), 16);
  const change = async (key: string, first: number, second: number) => {
    await press(key);
    const expected = [first || DYN, second || DYN, ...Array(14).fill(DYN)];
    await pollUntil(rt.clock, plan, (v) => v.every((n, i) => n === expected[i]), {
      withinMs: 1500,
      message: `voice reservations after ${key}: ${first}, ${second}`,
    });
  };
  const navigate = async (key: string) => {
    await press(key);
    await stableFrameHash(rt);
  };
  await openDigikitMenu(rt);
  // ABOUT, HEALTH, MEMORY, MODULES, DIRECT JUMP, TUNE SNAP, VOICES.
  for (let i = 0; i < 6; i++) await press('DOWN');
  await navigate('YES');
  await change('RIGHT', 1, 0);
  await change('RIGHT', 2, 0);
  await press('DOWN');
  await change('RIGHT', 2, 1);
  await change('LEFT', 2, 0);
  await press('UP');
  await navigate('YES');
  await press('UP');
  await change('YES', 1, 0);
  await navigate('NO');
  await change('LEFT', 0, 0);
  await rt.session.expectNoFault('voice arrows');
});
