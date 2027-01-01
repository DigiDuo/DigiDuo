import { encoderBurst } from './encoder-burst.ts';
import fs from 'node:fs';
import path from 'node:path';
import { expect } from 'vitest';
import { encoder, pollUntil, repoRoot, MS } from '@digi/test-support';
import { liveArtifacts } from '@digi/regression/runtime/artifacts.ts';
import { deviceProfile } from '@digi/regression/runtime/device-data.ts';
import { memory } from '@digi/regression/runtime/memory.ts';
import { sendMidi } from '@digi/regression/runtime/midi.ts';
import { dynType } from '@digi/regression/runtime/project-kit.ts';
import { dspWords } from '@digi/regression/runtime/dsp-state.ts';
import { planSymbol } from '@digi/regression/runtime/runtime-plan.ts';
import { runtimeTests } from '@digi/regression/runtime/ready.ts';
import { setup } from './fm-device.ts';
import { dump } from './findings.ts';

interface Row {
  page: number;
  knob: number;
  at: number;
  index: number;
  def: number;
  max: number;
  min: number;
}

runtimeTests(
  'FM overlays, DYN voices and simultaneous encoder changes',
  async (runtime) => {
    const { session, clock } = runtime;
    const fm = await setup(
      runtime,
      liveArtifacts(session, 'fm-panel'),
      process.env.DIGI_ALL_SYNTHS === '1' ? 'all' : 'fm',
    );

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
      const wanted = target ? fs.readFileSync(path.join(repoRoot(), 'out/fm-widgets', target + '.bits')) : undefined;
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
    for (const name of ['tone', 'drum']) {
      await health('select ' + name);
      await fm.machine('tkt/fm-' + name, 'fm_' + name);
      await health('selected ' + name);
      const rows = dump<{ rows: Row[] }>(path.join(repoRoot(), 'modules/machine/tkt/fm-' + name)).rows.filter(
        (r) => r.knob < 8,
      );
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
        for (let page = 0; page < 4; page++) {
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
      const type = await dynType(session, fm.plan, 'tkt/fm-' + name, 'fm_' + name);
      const initialized = async () => {
        const words = await dspWords(session, planSymbol(fm.plan, 'voices.rows'), 24 * 16);
        const offset = words.findIndex((v, i) => i % 24 === 0 && v === type);
        return offset < 0 ? 0 : words[offset + 23]! & 0xffff;
      };
      await pollUntil(clock, initialized, (mask) => mask === 0xffff, {
        withinMs: 500,
        message: name + ' initialized all DSP slots',
      });
      const idle = await region();
      // Feedback affects both the icon and a transient label. Read the
      // algorithm separately because the stock detent scale differs on DT2.
      const expected = fs.readFileSync(path.join(repoRoot(), 'out/fm-widgets/feedback.bits'));
      // A first touch can focus a control without changing it. Feed the
      // normal four-count packets, as the page tests do, over a short turn.
      const start = Number((await session.status()).elapsed);
      for (let i = 1; i <= 12; i++) await session.client.inputTurn(encoder('ENC G'), 4, start + i * 20 * MS);
      const active = await pollUntil(
        clock,
        region,
        (pixels) => {
          if (name === 'tone' && !Buffer.from(pixels.filter((_, i) => i % 107 < 28)).equals(expected)) return false;
          return pixels.some((pixel, i) => i >= 48 * 107 && pixel !== idle[i]);
        },
        { withinMs: 650, intervalMs: 10, message: name + ' feedback highlight' },
      );
      expect(active.equals(idle)).toBe(false);
      fs.writeFileSync(path.join(out, name + '-feedback.png'), await session.framePng());
      // Check the feedback/value route separately. The overlay can be
      // drawn before the firmware commits the corresponding change.
      const indices = name === 'tone' ? [4, 5, 6] : [6, 7, 5];
      const params = (words: number[]) => indices.map((i) => (words[i >> 1]! >>> ((i & 1) * 16)) & 0xffff);
      await pollUntil(
        clock,
        () => fm.block(),
        (v) => params(v)[2]! > 0,
        { withinMs: 800, intervalMs: 10, message: name + ' feedback at DSP' },
      );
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
        const result = await encoderBurst(runtime, name, ['E', 'F', 'G'], direction, async () =>
          params(await fm.block()),
        ).finally(() => client.call('run.mode', { mode: 'free' }));
        const { before: status, drain, first, crossing } = result;
        await pollUntil(clock, region, (v) => !v.equals(frame), { withinMs: 500, message: name + ' visible response' });
        if (direction === 1) fs.writeFileSync(path.join(out, name + '-burst.png'), await session.framePng());

        const after = await session.status();
        console.log(
          'FM controls',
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
    }
    await session.expectNoFault('FM panels');
  },
  { dsp: 'sharc', devices: ['dt2'], patchSet: 'devtest' },
);
