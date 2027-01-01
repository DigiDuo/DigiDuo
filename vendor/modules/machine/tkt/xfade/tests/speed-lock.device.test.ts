import { button, pollUntil } from '@digi/test-support';
import { expect } from 'vitest';
import { liveArtifacts } from '@digi/regression/runtime/artifacts.ts';
import { installWithDebug } from '@digi/regression/runtime/install.ts';
import { stableFrameHash } from '@digi/regression/runtime/panel-waits.ts';
import { runtimeTests } from '@digi/regression/runtime/ready.ts';
import { selectDynamicMachine } from './xfade-support.ts';

runtimeTests(
  'XFADE Speed follows the stock Length knob lock colours independently',
  async (runtime) => {
    const { session, ui, clock } = runtime;
    const c = session.client;
    await installWithDebug(runtime, 'tkt/xfade', 'test/track-select', 'test/stock-pool');
    await selectDynamicMachine(runtime, liveArtifacts(session, 'xfade-lock'));
    const tiles = async () => {
      const fb = Buffer.from((await c.framebufferGet({ data: true })).data_b64 ?? '', 'base64');
      const pixel = (x: number, y: number) => (fb[7 - (y >> 3) + 8 * x]! >> (y & 7)) & 1;
      // Corner, top of ring and centre of needle are independent of position.
      const tile = (x: number) => [pixel(x, 40), pixel(x + 8, 40), pixel(x + 8, 48)].join('');
      return [tile(51), tile(77)].join('/');
    };
    const normal = '011';
    const locked = '100';
    for (const key of ['RECORD', 'TRIG 1'] as const) {
      await ui.tap(key, { until: { drained: true } });
      await stableFrameHash(runtime);
    }
    await c.inputButton(button('TRIG 1'), true);
    try {
      await stableFrameHash(runtime);
      expect(await tiles()).toBe(normal + '/' + normal);
      for (const key of ['ENC F', 'ENC G'] as const) {
        const expected = locked + '/' + (key === 'ENC F' ? normal : locked);
        for (let i = 0; i < 12 && (await tiles()) !== expected; i++) {
          await ui.turn(key, -4, { until: { drained: true } });
          await stableFrameHash(runtime);
        }
        expect(await tiles()).toBe(expected);
      }
    } finally {
      await c.inputButton(button('TRIG 1'), false);
    }
    await pollUntil(clock, tiles, (v) => v === normal + '/' + normal, {
      withinMs: 2000, intervalMs: 25, message: 'both knobs return to normal after release',
    });
    await session.expectNoFault('lock');
  },
  { dsp: 'sharc', devices: ['dt2'], patchSet: 'devtest' },
);
