import { encoder as encoderCode } from '@digi/test-support';
import { expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { record } from '@digi/regression/runtime/artifacts.ts';
import { deviceProfile, portAnchorAddress } from '@digi/regression/runtime/device-data.ts';
import { FIRMWARE } from '@digi/regression/runtime/devices.ts';
import { bounded } from '@digi/regression/runtime/guest-access.ts';
import { installModule, moduleArtifact } from '@digi/regression/runtime/install.ts';
import { memory, wordBase } from '@digi/regression/runtime/memory.ts';
import { panelKeys } from '@digi/regression/runtime/flows/panel-keys.ts';
import { panelKey } from '@digi/regression/runtime/project-kit.ts';
import { sendNote, sendNoteOff } from '@digi/regression/runtime/midi.ts';
import { expectRuntimeReady, runtimeTests } from '@digi/regression/runtime/ready.ts';
import { prepareRuntimePlan } from '@digi/regression/runtime/runtime-plan.ts';
import { serviceSymbol } from '@digi/regression/runtime/service-symbols.ts';

/**
 * Extended locks under the stock pattern edits (finding 186 section 3), what only the firmware shows: `test/ext-rows` row 7 (knob page 2, encoder A) and the
 * Level word (a parameter word on the stock lock path, knob page 1, encoder A) locked on step 1 of track 1. The first step of the first pass after PLAY puts
 * both locks in effect (the extended one in `DKRT_EXT_LIVE`, the stock one in the track's mirror word), each read as soon as the step plays; a trig shift
 * (GRID RECORDING, FUNC + RIGHT) moves the extended lock with its trig; a pattern copy and paste (PTN, TRIG 1 + RECORD, TRIG 2 + STOP) carries it to pattern 2.
 * The lane code under these edits is the machines service's unit tests (`ext/lanes`).
 */
const LANES_OFF = 0x17e50;
const LANES = 80;
const LANE = 0x102;
const TAG = 0x20;
const ROW = 7;
const X = 0x47 + ROW;
const LIVE_TURNS = 16 * 8; // after the lock mask words: one byte a row of a turn or a CC (ext/live.rs)
const LIVE_VALUES = LIVE_TURNS + 16 * 51;
const POSITION = 7;
/** The Level word: parameter word 0 of the fixture, on knob B of the frame, mirror index 26. */
const LEVEL = 26;

runtimeTests(
  'extended rows: a lock on the first step after PLAY, a trig shift and a pattern copy carry the lock',
  async (runtime) => {
    const { session, dk } = runtime;
    await expectRuntimeReady(session);
    const device = session.options.device;
    const c = session.client;
    const anchor = (name: string) => portAnchorAddress(device, FIRMWARE[device], name);
    await installModule(dk, 'test/ext-rows', moduleArtifact(device, 'test/ext-rows'), { device, session });
    const ui = panelKeys(runtime);
    const mem = memory(session);
    const artifacts = path.join(session.runDir, 'ext-rows-edits');
    fs.mkdirSync(artifacts, { recursive: true });
    const plan = await prepareRuntimePlan(session, artifacts, []);
    const live = await serviceSymbol({ session }, plan, 'machines', 'DKRT_EXT_LIVE');
    const byte = async (addr: number) => ((await mem.cf(wordBase(addr))) >>> (8 * (3 - (addr & 3)))) & 0xff;
    const s16 = async (addr: number) => {
      const h = await mem.half(addr);
      return h >= 0x8000 ? h - 0x10000 : h;
    };
    const pattern = async () => mem.cf(anchor('cf.seq.value.pattern'));
    /** Row 7's lock on track 1: per step, -1 for none; undefined without a lane. */
    async function lane(): Promise<number[] | undefined> {
      const base = (await pattern()) + LANES_OFF;
      for (let i = 0; i < LANES; i++)
        if ((await byte(base + i * LANE)) === X && (await byte(base + i * LANE + 1)) === TAG)
          return Promise.all(Array.from({ length: 16 }, (_, s) => s16(base + i * LANE + 2 + 2 * s)));
      return undefined;
    }
    const trigAt = async (step: number) => ((await byte((await pattern()) + 2 * step + 1)) & 1) === 1;
    const held = async (): Promise<number | undefined> =>
      ((await mem.cf(live + 4 * (ROW >> 5))) >>> (ROW & 31)) & 1 || ((await mem.cf(live + LIVE_TURNS + (ROW & ~3))) >>> (8 * (3 - (ROW & 3)))) & 0xff ? s16(live + LIVE_VALUES + 2 * ROW) : undefined;
    const mirror = anchor('cf.seq.value.track_state') + 0x22;
    const level = () => mem.half(mirror + 2 * LEVEL);
    const { fx } = deviceProfile(device) as unknown as { fx: { kit_ptr: number; sound_off: number } };
    const soundLevel = async () => mem.half((await mem.cf(fx.kit_ptr)) + fx.sound_off + 0x14 + 2 * LEVEL);

    // track 1: the machine
    await ui.chord('TRK', 'TRIG 1');
    await ui.tap('NO');
    await ui.chord('FUNC', 'SRC');
    for (let i = 0; i < 16; i++) await ui.tap('UP');
    for (let i = 0; i < POSITION; i++) await ui.tap('DOWN');
    await ui.tap('YES');
    await ui.tap('YES');

    // grid recording: a trig on step 1, TRIG 1 held, A of page 1 (Level) and A of page 2 (row 7) turned down
    await ui.tap('RECORD', 200);
    if (!(await trigAt(0))) await ui.tap('TRIG 1', 200);
    const turnDown = async (page: number) => {
      await ui.tap('SRC');
      for (let i = 0; i < 4; i++) await ui.tap('UP');
      for (let i = 0; i < page; i++) await ui.tap('DOWN');
      await panelKey(session, 'TRIG 1', true);
      await ui.settle(300);
      for (let i = 0; i < 6; i++) {
        await bounded(() => c.inputTurn(encoderCode('ENC A'), -4));
        await ui.settle(150);
      }
      await panelKey(session, 'TRIG 1', false);
      await ui.settle(300);
    };
    await turnDown(0);
    await turnDown(1);
    await ui.tap('RECORD', 200);
    const locked = (await lane())?.[0];
    expect(locked, 'row 7 is locked on step 1').toBeGreaterThanOrEqual(0);
    // the stock lock of Level on step 1: the lookup [16][0x47] at lanes + 0x50a0 names its lane (finding 174 section 1.2)
    const lanesBase = (await pattern()) + LANES_OFF;
    const stockLane = await byte(lanesBase + 0x50a0 + LEVEL);
    const stockLocked = stockLane < LANES ? await s16(lanesBase + stockLane * LANE + 2) : -1;
    expect(stockLocked, 'Level is locked on step 1').toBeGreaterThanOrEqual(0);
    /** PLAY, the values in effect read as fast as the harness reads (about every 20 ms of emulated time) through the first step, STOP. */
    async function firstStep(label: string, check: boolean, unlockedTrig = false) {
      await ui.settle(500, 'the stopped sequencer');
      if (unlockedTrig) {
        // a trig without the locks (a MIDI note on track 1): the stock word and the extended row take the sound's values, so that the first pass
        // shows whether each lock comes from the step's trig event
        await sendNote(runtime, 1, 60, 100);
        await ui.settle(100, 'the note');
        await sendNoteOff(runtime, 1, 60);
        await ui.settle(300, 'the release');
      }
      const t0 = await runtime.clock.now();
      await ui.tap('PLAY', 20);
      const first = { ext: [] as (number | undefined)[], stock: [] as number[], ms: [] as number[] };
      for (let i = 0; i < 12; i++) {
        first.ext.push(await held());
        first.stock.push(await level());
        first.ms.push(Math.round((await runtime.clock.now()) - t0));
        await ui.settle(8, 'the first step');
      }
      await ui.tap('STOP', 50);
      await ui.tap('STOP', 50);
      const sound = await soundLevel();
      const seen = { label, locked, stockLocked, sound, unlockedTrig, first };
      record(artifacts, `first-step-${label}`, seen);
      console.info(`first step after PLAY: ${JSON.stringify(seen)}`);
      if (!check) return;
      const extFirst = first.ext.findIndex((v) => v === locked);
      const stockFirst = first.stock.findIndex((v) => v === stockLocked);
      // the stock lock is the reference: the extended one is in effect in the same read as the stock one (both come from the step's trig event)
      expect(stockFirst, `${label}: the stock lock of step 1 in the first pass: ${JSON.stringify(seen)}`).toBeGreaterThanOrEqual(0);
      expect(extFirst, `${label}: the extended lock of step 1 in the first pass: ${JSON.stringify(seen)}`).toBeGreaterThanOrEqual(0);
      expect(extFirst, `${label}: in the read the stock lock is`).toBeLessThanOrEqual(stockFirst);
    }
    // right after the locks were made (the knobs last turned with the trig held), then with both knobs turned up outside grid recording: the sound's
    // values move and are in effect on the track, away from the locks
    // finding 187 section 6, 190: right after the locks were made the step's event was built before the extended lock existed; the applier reads the
    // step's extended locks from the lanes (the event's source, kept by the collector hook), so the first pass has them
    await firstStep('after the locks, an unlocked trig first', true, true);
    for (const page of [0, 1]) {
      await ui.tap('SRC');
      for (let i = 0; i < 4; i++) await ui.tap('UP');
      for (let i = 0; i < page; i++) await ui.tap('DOWN');
      for (let i = 0; i < 4; i++) {
        await bounded(() => c.inputTurn(encoderCode('ENC A'), 4));
        await ui.settle(150);
      }
    }
    await firstStep('after a turn', true);
    await session.expectNoFault('first step after PLAY');

    // a trig shift to the right moves the lock to step 2
    await ui.tap('RECORD', 200);
    await ui.chord('FUNC', 'RIGHT');
    await ui.settle(300);
    const shifted = await lane();
    await ui.chord('FUNC', 'LEFT');
    await ui.settle(300);
    const back = await lane();
    await ui.tap('RECORD', 200);
    record(artifacts, 'shift', { shifted, back });
    console.info(`trig shift: ${JSON.stringify({ shifted, back })}`);
    expect(shifted?.slice(0, 2), 'the shift moves the lock with its trig').toEqual([-1, locked]);
    expect(back?.slice(0, 2), 'and back').toEqual([locked, -1]);

    // pattern copy (pattern 1) and paste (pattern 2) without leaving the pattern, then pattern 2
    await ui.tap('PTN', 200);
    await panelKey(session, 'TRIG 1', true);
    await ui.tap('RECORD', 200);
    await panelKey(session, 'TRIG 1', false);
    await panelKey(session, 'TRIG 2', true);
    await ui.tap('STOP', 200);
    await panelKey(session, 'TRIG 2', false);
    await ui.tap('NO', 200);
    const before = await pattern();
    await ui.chord('PTN', 'TRIG 2');
    await ui.settle(800, 'the pattern change');
    const other = await lane();
    record(artifacts, 'pattern', { before, after: await pattern(), other });
    console.info(`pattern copy: ${JSON.stringify({ before, other })}`);
    expect(other?.[0], 'the pasted pattern has the extended lock').toBe(locked);
    await session.expectNoFault('pattern edits of extended locks');
  },
  { dsp: 'sharc', devices: ['dt2'] },
);
