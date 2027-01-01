import { encoderBurst } from '../../../modules/machine/tkt/fm-tone/tests/encoder-burst.ts';
import fs from 'node:fs';
import { expect } from 'vitest';
import { panelKeys } from '@digi/regression/runtime/flows/panel-keys.ts';
import { pollUntil } from '@digi/test-support';
import { liveArtifacts } from '@digi/regression/runtime/artifacts.ts';
import { dspWords } from '@digi/regression/runtime/dsp-state.ts';
import { memory } from '@digi/regression/runtime/memory.ts';
import { sendCc, sendMidi } from '@digi/regression/runtime/midi.ts';
import { dynType, panelKey } from '@digi/regression/runtime/project-kit.ts';
import { runtimeTests } from '@digi/regression/runtime/ready.ts';
import { planSymbol } from '@digi/regression/runtime/runtime-plan.ts';
import {
  ALL_SYNTHS,
  OSCILLATORS,
  TRANSIENTS,
  peak,
  setup,
} from '../../../modules/machine/tkt/fm-tone/tests/fm-device.ts';

runtimeTests(
  'Five machines sharing sixteen dynamic voices during encoder changes',
  async (runtime) => {
    const { session, dk, clock } = runtime;
    const out = liveArtifacts(session, 'synth-combined');
    const fm = await setup(runtime, out, 'all');
    expect((await dk.modules()).map((m) => m.name).sort()).toEqual([...ALL_SYNTHS].sort());
    const mem = memory(session);
    const bytes = async (sym: string) =>
      (await mem.words(planSymbol(fm.plan, sym), 4)).flatMap((w) => [
        w >>> 24,
        (w >>> 16) & 255,
        (w >>> 8) & 255,
        w & 255,
      ]);
    expect(await bytes('vp_voices')).toEqual(Array(16).fill(255));
    const switchTrack = (t: number) => runtime.ui.tap('TRIG ' + t, { held: 'TRK', until: { drained: true } });
    const names = ['xfade', 'fm-tone', 'fm-drum', 'wavetone', 'swarmer'];
    const types: number[] = [];
    // The wider kit keeps XFADE on track one and cycles the four synths
    // across the other fifteen tracks, exercising fifteen parameter blocks.
    const wide = process.env.DIGI_ALL_TRACKS === '1';
    const assignments = wide ? ['xfade', ...Array.from({ length: 15 }, (_, i) => names[1 + (i % 4)]!)] : names;
    for (const [i, name] of assignments.entries()) {
      if (i) await switchTrack(i + 1);
      const id = 'tkt/' + name;
      const machine = name.replace('-', '_');
      await fm.machine(id, machine, i + 1);
      if (i < names.length) types.push(await dynType(session, fm.plan, id, machine));
      console.log('Assigned', name, i + 1);
    }
    // Loop the stock sample on the first track and keep the amp open.
    const ui = panelKeys(runtime);
    await ui.chord('TRK', 'TRIG 1');
    await ui.tap('AMP');
    await ui.tap('SRC');
    const inspect = async (label: string) => {
      fs.writeFileSync(out + '/' + label + '.png', await session.framePng());
      console.log(label, await Promise.all([26, 27, 28, 31, 32, 33].map((i) => mem.soundParam(0, i))));
    };
    await inspect('xfade-start');
    const play = async () => (await mem.soundParam(0, 26)) >> 8;
    for (let i = 0; i < 12 && (await play()) !== 2; i++) await ui.turn('ENC B', (await play()) > 2 ? -4 : 4);
    await inspect('xfade-play');
    expect(await play(), 'XFADE forward loop').toBe(2);
    await sendCc(runtime, 1, 87, 127);
    const solo = await fm.capture('xfade', () => fm.note(60, 650, 160));
    console.log('XFADE loop', await mem.soundParam(0, 28), peak(solo), peak(solo.subarray(24000, 28800)));
    expect(peak(solo.subarray(24000, 28800)), 'audible after half a second').toBeGreaterThan(0.001);
    const chord = async (on: boolean, tracks: number) => {
      // Use the 16 panel trigs for the full kit. MIDI receive channels
      // are project settings and need not address all 16 tracks.
      if (tracks === 16) {
        // A panel trig focuses its own track. Finish on track 1 so the
        // subsequent SRC turns and the parameter reads both target XFADE.
        for (let i = tracks; i >= 1; i--) await panelKey(session, 'TRIG ' + i, on);
        return;
      }
      await sendMidi(
        runtime,
        Array.from({ length: 16 }, (_, i) => [
          (on ? 0x90 : 0x80) + (i % tracks),
          48 + Math.floor(i / tracks),
          on ? 62 : 0,
        ]).flat(),
      );
    };
    const held = async () => (await bytes('vp_gate')).filter((v) => v & 1).length;
    const owners = async () => {
      const slots = await bytes('vp_owner');
      return names.map((_, i) =>
        slots.reduce((mask, t, k) => (assignments[t] === names[i] ? mask | (1 << k) : mask), 0),
      );
    };
    const initialized = async () => {
      const rows = await dspWords(session, planSymbol(fm.plan, 'voices.rows'), 24 * 8);
      return types.map((type) => {
        const at = rows.findIndex((v, i) => i % 24 === 0 && v === type);
        return at < 0 ? 0 : rows[at + 23]! & 0xffff;
      });
    };
    for (const tracks of wide ? [16] : [5, 1]) {
      const label = wide ? 'wide' : tracks === 5 ? 'mixed' : 'xfade16';
      const pcm = await fm.capture(label, async () => {
        await chord(true, tracks);
        await pollUntil(clock, held, (n) => n === 16, { withinMs: 1500, message: 'mixed chord held' }).catch(
          async (error) => {
            console.log('Owners', await bytes('vp_owner'), 'gates', await bytes('vp_gate'));
            throw error;
          },
        );
        if (wide) expect(new Set(await bytes('vp_owner')).size).toBe(16);
        const masks = await owners();
        console.log('Voice slots', label, masks, await initialized());
        expect(masks.map((v) => v.toString(2).replaceAll('0', '').length)).toEqual(
          wide ? [1, 4, 4, 4, 3] : tracks === 5 ? [4, 3, 3, 3, 3] : [16, 0, 0, 0, 0],
        );
        await pollUntil(clock, initialized, (rows) => rows.every((v, i) => (v & masks[i]!) === masks[i]), {
          withinMs: 500,
          message: 'mixed DSP slots initialized',
        });
        // Read the parameters themselves. The input queue can empty while
        // the firmware is still applying edits from the previous direction.
        const controls = () => Promise.all([27, 31, 33].map((i) => mem.soundParam(0, i)));
        // DT2 1.17 vector 191 and the LFO + synth parameter pass (finding 186).
        // Sample instruction counts in the same window as the encoder traffic.
        const client = session.client;
        // Queue all 96 inputs at one guest instant. In free-run mode the
        // emulator advances while the control socket receives the burst.
        await client.call('run.mode', { mode: 'paused' });
        try {
          await client.pcProbeClear();
          await client.pcProbeSet({
            keep: 64,
            probes: [
              { pc: 0x4002dd0c, label: 'entry' },
              { pc: 0x4002f3a2, label: 'rte' },
              { pc: 0x4002e91c, label: 'lfo' },
              { pc: 0x4002e922, label: 'back' },
            ],
          });
          for (const [burst, direction] of [1, -1, 1, -1].entries()) {
            const { before, done, first, crossing, drain, changed } = await encoderBurst(
              runtime,
              label,
              ['C', 'E', 'G'],
              direction,
              controls,
            );
            await inspect(label + '-' + burst);
            console.log(
              'Voice controls',
              label,
              JSON.stringify({
                drain,
                first,
                crossing,
                direction,
                image: done.firmware?.syx_sha256,
                changed,
                frames: Number(done.audio?.frames) - Number(before.audio?.frames),
                missing: done.audio?.missing_blocks,
                stalls: done.heartbeat.stall_count,
              }),
            );
            // The stock encoder filter absorbs initial counts after rest
            // (finding 122). Allow one extra 30 Hz frame on first touch.
            expect(Math.max(...first)).toBeLessThan(burst === 0 ? 100 : 67);
            expect(crossing).toBeLessThan(200);
            const probes = (await client.pcProbeReport()).probes;
            const span = (a: string, b: string) => {
              const hits = (key: string) => probes.find((p) => p.label === key)!.hits.map((h) => h.icount);
              const ends = hits(b);
              return hits(a)
                .flatMap((start) => {
                  const end = ends.find((i) => i > start);
                  return end === undefined ? [] : [end - start];
                })
                .sort((x, y) => x - y)[31];
            };
            const median = span('entry', 'rte');
            console.log('ISR median', label, median, span('lfo', 'back'));
            expect(median).toBeLessThan(88000);
            expect(done.audio?.halted).toBeNull();
            expect(done.audio?.missing_blocks).toBe(0);
            expect(done.heartbeat.stall_count).toBe(before.heartbeat.stall_count);
            expect(Number(done.audio?.frames)).toBeGreaterThan(Number(before.audio?.frames));
            expect(await held()).toBe(16);
            expect(await owners()).toEqual(masks);
          }
        } finally {
          await client.pcProbeClear();
          await client.call('run.mode', { mode: 'free' });
        }
        await chord(false, tracks);
        await pollUntil(clock, held, (n) => n === 0, { withinMs: 1500, message: 'mixed chord released' });
      });
      expect(pcm.every(Number.isFinite)).toBe(true);
      expect(peak(pcm)).toBeGreaterThan(0.001);
    }
    await session.expectNoFault('five machines');
  },
  {
    dsp: 'sharc',
    devices: ['dt2'],
    patchSet: 'devtest',
    skip: [TRANSIENTS, OSCILLATORS].every((file) => fs.existsSync(file))
      ? undefined
      : 'Requires both local Digitone II banks',
  },
);
