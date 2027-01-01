/** A single card and a single firmware image. The service selection stays
 * installed while the two sets of consumer modules change on restart. */
import fs from 'node:fs';
import { expect } from 'vitest';
import { moduleStorePathOf, pollUntil } from '@digi/test-support';
import { liveArtifacts } from '@digi/regression/runtime/artifacts.ts';
import { moduleArtifact } from '@digi/regression/runtime/install.ts';
import { memory } from '@digi/regression/runtime/memory.ts';
import { planSymbol } from '@digi/regression/runtime/runtime-plan.ts';
import { runtimeTests } from '@digi/regression/runtime/ready.ts';
import { OSCILLATORS, TRANSIENTS, setup } from '../../../modules/machine/tkt/fm-tone/tests/fm-device.ts';

runtimeTests(
  'Switch the installed Digitone machines on one card',
  async (runtime) => {
    const { session, dk, clock } = runtime;
    const store = (id: string) => moduleStorePathOf(id, fs.readFileSync(moduleArtifact(session.options.device, id)));
    const names = async () => (await dk.modules()).map((m) => m.name).sort();
    for (const oscillators of [false, true]) {
      const out = liveArtifacts(session, oscillators ? 'selection-osc' : 'selection-fm');
      const active = oscillators ? ['wavetone', 'swarmer'] : ['fm-tone', 'fm-drum'];
      const fm = await setup(runtime, out, oscillators ? 'osc' : 'fm');
      expect(await names()).toEqual([...active, 'xfade'].sort().map((n) => 'tkt/' + n));
      expect(await memory(session).words(planSymbol(fm.plan, 'vp_voices'), 4)).toEqual(Array(4).fill(0xffffffff));
      for (const name of active) {
        await fm.machine('tkt/' + name, name.replace('-', '_'));
        const audio = await fm.capture(name, () => fm.note(60, 160, 120));
        expect(audio.every(Number.isFinite)).toBe(true);
        expect(
          audio.some((v) => Math.abs(v) > 0.001),
          name + ' note',
        ).toBe(true);
        expect((await session.status()).audio?.halted).toBeNull();
      }
      await session.expectNoFault('selection ' + active.join(' '));
    }
    // Both pairs are already on the card. Return to FM without uploading any file.
    const fmIds = ['tkt/fm-tone', 'tkt/fm-drum', 'tkt/xfade'];
    await dk.select(fmIds.map(store));
    await dk.restart();
    await dk.waitForBoot();
    await pollUntil(clock, names, (n) => fmIds.every((id) => n.includes(id)), {
      withinMs: 30000,
      intervalMs: 300,
      message: 'FM after oscillator selection',
    });
    expect(await names()).toEqual([...fmIds].sort());
    await session.expectNoFault('FM reload');
  },
  {
    dsp: 'sharc',
    devices: ['dt2'],
    patchSet: 'devtest',
    skip: [OSCILLATORS, TRANSIENTS].every((file) => fs.existsSync(file))
      ? undefined
      : 'Requires the local Digitone II banks',
  },
);
