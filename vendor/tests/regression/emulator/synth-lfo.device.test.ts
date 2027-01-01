import { expect } from 'vitest';
import { runtimeTests } from '../runtime/ready.ts';
import { panelKeys } from '../runtime/flows/panel-keys.ts';
import { liveArtifacts } from '../runtime/artifacts.ts';
import { memory } from '../runtime/memory.ts';
import { sendCc } from '../runtime/midi.ts';
import { deviceProfile } from '../runtime/device-data.ts';
import { setup, lfoDest } from '../../../modules/machine/tkt/fm-tone/tests/fm-device.ts';
import { synths } from './synth-bindings.ts';

runtimeTests(
  'Every synth destination moves exactly its own DSP word',
  async (runtime) => {
    const { session } = runtime,
      ui = panelKeys(runtime),
      mem = memory(session);
    const fm = await setup(runtime, liveArtifacts(session, 'synth-lfo'), 'all');
    const dest = lfoDest(session);
    for (const { name, mod } of synths) {
      await fm.machine('tkt/' + name, name.replace('-', '_'));
      // Free-running LFO 1, several samples per cycle. The companion panel
      // test checks the list independently since CC 105 accepts any index.
      await sendCc(runtime, 1, 102, 112);
      await sendCc(runtime, 1, 103, 5);
      await sendCc(runtime, 1, 109, 100);
      await ui.settle(650, 'allow the new machine and speed to settle');
      for (const [index, slot] of mod) {
        await sendCc(runtime, 1, 105, index);
        await runtime.ui.wait({
          state: dest,
          done: (x: number) => x === index,
          withinMs: 1000,
          what: name + ' destination ' + index,
        });
        await ui.settle(90, 'finish the previous DSP transfers');
        const sets = Array.from({ length: 42 }, () => new Set<number>());
        const tune = new Set<number>();
        for (let n = 0; n < 10; n++) {
          await ui.settle(23, 'sample different LFO phases');
          const block = await fm.block();
          sets.forEach((seen, j) => seen.add((block[j >> 1]! >>> (16 * (j % 2))) & 65535));
          if (index === 25) tune.add(await mem.half(deviceProfile('dt2').fx.lfo_frame));
        }
        const changed = sets.flatMap((v, j) => (v.size > 1 ? [j] : []));
        const label = name + ' destination ' + index;
        if (index === 25) expect.soft(tune.size, label + ' pitch frame').toBeGreaterThan(1);
        expect.soft(changed, label).toEqual(index === 25 ? [] : [slot]);
      }
      console.log('Checked', name, mod.length, 'LFO destinations');
      await sendCc(runtime, 1, 105, 0);
    }
    await session.expectNoFault('synth LFO routing');
  },
  { dsp: 'sharc', devices: ['dt2'], patchSet: 'devtest' },
);
