import { expect } from 'vitest';
import { liveArtifacts } from '@digi/regression/runtime/artifacts.ts';
import { panelKeys } from '@digi/regression/runtime/flows/panel-keys.ts';
import { memory } from '@digi/regression/runtime/memory.ts';
import { runtimeTests } from '@digi/regression/runtime/ready.ts';
import { setup } from './fm-device.ts';

// DT2 1.17. Loading the synth banks before Project construction exposed
// uninitialized recorder state even with a stock machine selected.
runtimeTests('Sampling opens, records and stops with the five machines installed', async (rt) => {
  const { session } = rt;
  const fm = await setup(rt, liveArtifacts(session, 'sampling'), 'all');
  const ui = panelKeys(rt);
  const { cf } = memory(session);
  // Recorder singleton -> ProjectSettings -> recorder mode (4004d9d6).
  const settings = await cf((await cf(0x44f370e0)) + 0x10);
  const mode = () => cf(settings + 0xa4);
  const frame = async () => Buffer.from((await session.client.framebufferGet({ data: true })).data_b64 ?? '', 'base64');
  const open = async () => {
    expect(await mode()).toBe(0);
    await ui.tap(50, 350); // SAMPLING, with no modifier
    const pixels = await frame();
    expect(pixels.filter(Boolean).length).toBeGreaterThan(400);
    // The top two rows include a moving meter. Compare the control area.
    return pixels.filter((_, i) => i % 8 < 6);
  };
  const stockTrack = await open();
  await ui.tap('NO', 300);
  await fm.machine('tkt/fm-tone', 'fm_tone');
  expect(await open()).toEqual(stockTrack);
  await ui.tap('NO', 300);
  await fm.machine('tkt/xfade', 'xfade');
  expect(await open()).toEqual(stockTrack);
  for (const state of [2, 4]) { // recording, then trim
    await rt.ui.tap('YES', { until: { state: mode, done: (v) => v === state, what: 'recorder state ' + state } });
  }
  await session.expectNoFault('Sampling with synth banks loaded');
}, { devices: ['dt2'], dsp: 'sharc', patchSet: 'devtest' });
