import { encoderBurst } from '../../../modules/machine/tkt/fm-tone/tests/encoder-burst.ts';
import fs from 'node:fs';
import path from 'node:path';
import { expect } from 'vitest';
import { pollUntil, repoRoot } from '@digi/test-support';
import { liveArtifacts } from '@digi/regression/runtime/artifacts.ts';
import { deviceProfile } from '@digi/regression/runtime/device-data.ts';
import { memory } from '@digi/regression/runtime/memory.ts';
import { sendCc, sendMidi } from '@digi/regression/runtime/midi.ts';
import { dynType } from '@digi/regression/runtime/project-kit.ts';
import { dspWords } from '@digi/regression/runtime/dsp-state.ts';
import { planSymbol } from '@digi/regression/runtime/runtime-plan.ts';
import { runtimeTests } from '@digi/regression/runtime/ready.ts';
import { OSCILLATORS, setup } from '../../../modules/machine/tkt/fm-tone/tests/fm-device.ts';

interface Row {
  cc: number;
  key: number;
  short: string;
  page: number;
  knob: number;
  at: number;
  index: number;
  def: number;
  max: number;
  min: number;
}

runtimeTests(
  'Digitone oscillator overlays, DYN voices and simultaneous encoder changes',
  async (runtime) => {
    const { session, clock } = runtime;
    const artifactDir = liveArtifacts(session, 'osc-panel');
    const fm = await setup(runtime, artifactDir, process.env.DIGI_ALL_SYNTHS === '1' ? 'all' : 'osc');

    const out = path.join(
      repoRoot(),
      process.env.DIGI_ALL_SYNTHS === '1' ? 'out/all-five/pages' : 'out/fm-check/pages',
    );
    fs.mkdirSync(out, { recursive: true });
    const mem = memory(session);
    const { fx } = deviceProfile(session.options.device) as unknown as { fx: { kit_ptr: number; sound_off: number } };
    const words = (sym: string) => mem.words(planSymbol(fm.plan, sym), 4);
    expect(await words('vp_voices')).toEqual(Array(4).fill(0xffffffff));
    const gateCount = async () =>
      (await words('vp_gate')).reduce((n, v) => n + (v & 1) + ((v >>> 8) & 1) + ((v >>> 16) & 1) + ((v >>> 24) & 1), 0);
    const region = async () => {
      const raw = await session.client.framebufferGet();
      const bytes = Buffer.from(raw.data_b64!, 'base64');
      const pixels = Buffer.alloc(107 * 53);
      for (let y = 11; y < 64; y++)
        for (let x = 17; x < 124; x++) pixels[(y - 11) * 107 + x - 17] = (bytes[7 - (y >> 3) + 8 * x]! >> (y & 7)) & 1;
      return pixels;
    };
    const tap = async (key: string, target?: string) => {
      const before = await region();
      const wanted = target ? fs.readFileSync(path.join(repoRoot(), 'out/dn2-synth', target + '.bits')) : undefined;
      await runtime.ui.tap(key, { until: { drained: true } });
      const matches = async () => {
        const current = await region();
        return wanted ? current.equals(wanted) : !current.equals(before);
      };
      try {
        await pollUntil(clock, matches, Boolean, {
          withinMs: 1000,
          intervalMs: 10,
          message: 'OLED update ' + (target ?? key),
        });
      } finally {
        if (target) fs.writeFileSync(path.join(out, target + '.png'), await session.framePng());
      }
    };
    const health = async (step: string) => {
      const status = await session.status();
      expect(status.audio?.halted, step + ' DSP halt').toBeNull();
      expect(status.audio?.missing_blocks, step + ' missing audio').toBe(0);
      console.log(
        'FM clocks',
        JSON.stringify({
          step,
          frames: status.dsp_frames,
          audio: status.audio?.frames,
          missing: status.audio?.missing_blocks,
          take: await fm.takes(),
          faults: await session.faults(),
        }),
      );
    };
    const selection = process.env.DN2_OSC_SOLO;
    const machines = ['wavetone', 'swarmer'];
    if (selection) expect(machines).toContain(selection);
    for (const name of machines) {
      if (selection && selection !== name) continue;
      await health('select ' + name);
      await fm.machine('tkt/' + name, name);
      await health('selected ' + name);
      const samples = await fm.capture(name, async () => {
        await fm.note(60, 160, 90);
      });
      const peak = samples.reduce((n, v) => Math.max(n, Math.abs(v)), 0);
      await health('note ' + name);
      expect(samples.every(Number.isFinite)).toBe(true);
      expect(peak).toBeGreaterThan(0.001);
      // A chord on the previous machine can still be releasing. Compare
      // the final stereo outputs only on a fresh boot for each machine.
      if (selection || name === 'wavetone') {
        expect(samples.findIndex((v) => Math.abs(v) > 1e-4)).toBeGreaterThan(0);
        fs.copyFileSync(path.join(artifactDir, name + '.wav'), path.join(out, name + '.wav'));
      }
      fs.writeFileSync(path.join(out, name + '-initial.png'), await session.framePng());
      const base = name === 'wavetone' ? [26, 28, 29, 30, 31, 32] : [26, 27, 28, 29, 31, 32];
      const source = JSON.parse(
        fs.readFileSync(path.join(repoRoot(), 'out/dn2-synth', name + '.json'), 'utf8'),
      ) as (Row & { slot: number })[];
      let extra = 0;
      const rows = source
        .filter((r) => r.knob < 8)
        .map((r) => {
          const i = base.indexOf(r.slot);
          const at = i >= 0 ? 1 : name === 'swarmer' && r.slot === 25 ? 3 : 2;
          return { ...r, at, index: at === 2 ? extra++ : i };
        });
      const sound = (await mem.cf(fx.kit_ptr)) + fx.sound_off;
      // Write the same raw words as the DN2 capture. The first two halfwords of
      // each four-value extension entry are mirrored eight bytes later.
      const write = async (r: Row, v: number) => {
        const set = (addr: number) =>
          session.client.call('mem.cf.write', { addr, hex: v.toString(16).padStart(4, '0') });
        if (r.at !== 2) return set(sound + 0x14 + 2 * (r.at === 1 ? [26, 27, 31, 32, 33, 34][r.index]! : 25));
        const at = sound + 0x140 + 12 * (1 + (r.index >> 2)) + 2 * (r.index & 3);
        await set(at);
        if ((r.index & 3) < 2) await set(at + 8);
      };
      for (const state of ['min', 'max', 'mid', 'def'] as const) {
        await tap('AMP');
        for (const r of rows)
          await write(r, state === 'mid' ? (r.min + Math.floor(((r.max - r.min) * 5) / 8)) & ~63 : r[state]);
        for (let page = 0; page < (name === 'wavetone' ? 3 : 1); page++) {
          await tap(page === 0 ? 'SRC' : 'DOWN', name + page + '-' + state);
        }
      }
      await tap('AMP');
      await tap('SRC', name + '0-def');
      await health('trigger ' + name);
      const notes = Array.from({ length: 16 }, (_, i) => 48 + i);
      await sendMidi(
        runtime,
        notes.flatMap((n) => [0x90, n, 88]),
      );
      await pollUntil(clock, gateCount, (n) => n === 16, { withinMs: 1500, message: name + ' all voices held' });
      await health('chord ' + name);
      // A CF gate alone doesn't prove that the DSP initialized that machine.
      // Word 23 of its dispatch row records the slots initialized since load.
      const type = await dynType(session, fm.plan, 'tkt/' + name, name);
      const initialized = async () => {
        const words = await dspWords(session, planSymbol(fm.plan, 'voices.rows'), 24 * 16);
        const offset = words.findIndex((v, i) => i % 24 === 0 && v === type);
        return offset < 0 ? 0 : words[offset + 23]! & 0xffff;
      };
      await pollUntil(clock, initialized, (mask) => mask === 0xffff, {
        withinMs: 500,
        message: name + ' initialized all DSP slots',
      });
      // Swarmer E (main octave) starts at its upper stop. Use detune
      // instead so all three inputs can move in both directions.
      const keys = name === 'swarmer' ? ['C', 'F', 'G'] : ['E', 'F', 'G'];
      const indices = keys.map((key) => source.findIndex((r) => r.page === 0 && r.knob === 'ABCDEFGH'.indexOf(key)));
      expect(indices.every((i) => i >= 0)).toBe(true);
      const values = (block: number[]) => indices.map((i) => (block[i >> 1]! >>> (16 * (i & 1))) & 0xffff);
      for (const direction of [1, -1]) {
        await pollUntil(
          clock,
          () => session.status(),
          (s) => s.scheduled_inputs === 0 && s.cf.input_pending === 0,
          { withinMs: 800, intervalMs: 5, message: name + ' prior input drained' },
        );

        const frame = await region();
        const client = session.client;
        await client.call('run.mode', { mode: 'paused' });
        const result = await encoderBurst(runtime, name, keys, direction, async () => values(await fm.block())).finally(
          () => client.call('run.mode', { mode: 'free' }),
        );
        const { before: status, drain, first, crossing } = result;
        await pollUntil(clock, region, (v) => !v.equals(frame), { withinMs: 500, message: name + ' visible response' });
        if (direction === 1) fs.writeFileSync(path.join(out, name + '-burst.png'), await session.framePng());

        const after = await session.status();
        console.log(
          'Oscillator controls',
          name,
          JSON.stringify({
            first,
            crossing,
            drain,
            direction,
            gates: await gateCount(),
            blocks: Number(after.audio?.frames) - Number(status.audio?.frames),
            image: after.firmware?.syx_sha256,
          }),
        );
        expect(after.audio?.halted).toBeNull();
        expect(Math.max(...first)).toBeLessThan(100);
        expect(after.audio?.missing_blocks).toBe(status.audio?.missing_blocks);
        expect(after.heartbeat.stall_count).toBe(status.heartbeat.stall_count);
        expect(await gateCount()).toBe(16);
      }
      await sendMidi(
        runtime,
        notes.flatMap((n) => [0x80, n, 0]),
      );
      await pollUntil(clock, gateCount, (n) => n === 0, { withinMs: 1500, message: 'release all voices' });
      // Finding 186. DT2 keeps 52..57 for its own track parameters.
      // Use the original CC everywhere else. The DN2 has no row on 54.
      const moved = new Map([
        [52, 32],
        [53, 8],
        [55, 35],
        [56, 36],
        [57, 37],
      ]);
      const readRows = async () => {
        const block = await fm.block();
        return source.map((_, i) => (block[i >> 1]! >>> (16 * (i & 1))) & 0xffff);
      };
      await fm.settled();
      for (const [i, row] of source.entries()) {
        // Two hidden master words have no MIDI IDs. SWM TUNE uses the stock
        // DT2 tuning path and is folded into the note before the voice runs.
        if (row.cc === 65535 || (name === 'swarmer' && row.slot === 25)) continue;
        for (const route of ['CC', 'NRPN']) {
          const before = await readRows();
          const raw = before[i] === row.max ? 0 : 127;
          const target = raw === 0 ? row.min : row.max;
          if (route === 'CC') await sendCc(runtime, 1, moved.get(row.cc) ?? row.cc, raw);
          else await sendMidi(runtime, [0xb0, 99, row.key >> 7, 0xb0, 98, row.key & 127, 0xb0, 6, raw, 0xb0, 38, 0]);
          const message = name + ' ' + row.short + ' ' + route;
          const result = await pollUntil(clock, readRows, (v) => v[i] === target, { withinMs: 1500, message });
          const expected = [...before];
          expected[i] = target;
          expect(result, message).toEqual(expected);
        }
      }
      await health('MIDI ' + name);
    }
    await session.expectNoFault('oscillator panels');
  },
  {
    dsp: 'sharc',
    devices: ['dt2'],
    patchSet: 'devtest',
    skip: fs.existsSync(OSCILLATORS) ? undefined : 'Requires the local Digitone II banks',
  },
);
