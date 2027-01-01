import { button, encoder } from '@digi/test-support';
import { expect } from 'vitest';
import { runtimeTests } from '../runtime/ready.ts';
import { panelKeys } from '../runtime/flows/panel-keys.ts';
import { liveArtifacts } from '../runtime/artifacts.ts';
import { portAnchorAddress } from '../runtime/device-data.ts';
import { FIRMWARE } from '../runtime/devices.ts';
import { setup, synPage } from '../../../modules/machine/tkt/fm-tone/tests/fm-device.ts';
import { synths } from './synth-bindings.ts';

const anchor = (key: string) => portAnchorAddress('dt2', FIRMWARE.dt2, 'cf.param.' + key);
runtimeTests(
  'Control All follows each target SRC page and the LFO menus expose only playable synth rows',
  async (runtime) => {
    const { session } = runtime,
      c = session.client,
      ui = panelKeys(runtime);
    const fm = await setup(runtime, liveArtifacts(session, 'synth-routing'), 'all');
    const codes: number[][] = [];
    const loop = anchor('site.dest_list.loop');
    for (const [t, { name, mod }] of synths.entries()) {
      if (t) await ui.chord('TRK', 'TRIG ' + (t + 1));
      await fm.machine('tkt/' + name, name.replace('-', '_'), t + 1);
      await ui.tap('SRC');
      for (let lfo = 1; lfo <= 3; lfo++) {
        await ui.tap('MOD', 180);
        // The DEST builder visits each sound index in order. Capture the code
        // after lookup and the ones the mask actually admits to the vector.
        await c.pcProbeSet({
          keep: 122,
          probes: [
            { pc: loop + 0x12, label: 'code', stack: 11 },
            { pc: loop + 0x28, label: 'add', stack: 13 },
          ],
        });
        await ui.turn('ENC D', 4);
        const probes = (await c.pcProbeReport()).probes;
        await c.pcProbeClear();
        await ui.tap('NO', 180);
        const all = probes.find((p) => p.label === 'code')!.hits.map((h) => Number(h.stack[10]));
        const added = new Set(probes.find((p) => p.label === 'add')!.hits.map((h) => Number(h.stack[12])));
        const indices = all.flatMap((code, i) => (((i >= 25 && i <= 34) || i >= 71) && added.has(code) ? [i] : []));
        expect.soft(indices, name + ' LFO ' + lfo).toEqual(mod.map(([i]) => i).sort((a, b) => a - b));
        codes[t] = all;
      }
    }
    for (const [source, synth] of synths.entries()) {
      await ui.chord('TRK', 'TRIG ' + (source + 1));
      await synPage(runtime, 0);
      for (const [page, bindings] of synth.pages.entries()) {
        if (page) await ui.tap('DOWN', 160);
        await c.inputButton(button('TRK'), true);
        await ui.settle(150);
        try {
          for (const [knob, id] of bindings.entries()) {
            await c.pcProbeSet({ keep: 80, probes: [{ pc: anchor('fn.set_value'), label: 'write', stack: 5 }] });
            for (let n = 0; n < 4; n++) {
              await c.inputTurn(encoder('ENC ' + 'ABCDEFGH'[knob]), 12);
              await ui.settle(55);
            }
            await ui.settle(80);
            const hits = (await c.pcProbeReport()).probes[0]!.hits;
            await c.pcProbeClear();
            for (const [t, target] of synths.entries()) {
              const dest = id && target.pages[page]?.[knob];
              const expected = dest ? [codes[t]![dest]] : [];
              const actual = [...new Set(hits.filter((h) => Number(h.stack[4]) === t).map((h) => Number(h.stack[2])))];
              const label = synth.name + ' page ' + (page + 1) + ' ' + 'ABCDEFGH'[knob] + ' -> ' + target.name;
              expect.soft(actual, label).toEqual(expected);
            }
          }
        } finally {
          await c.inputButton(button('TRK'), false);
          await ui.settle(180);
        }
      }
    }
    await session.expectNoFault('synth routes');
  },
  { dsp: 'sharc', devices: ['dt2'], patchSet: 'devtest' },
);
