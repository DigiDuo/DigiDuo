import { encoder as encoderCode, pollUntil } from '@digi/test-support';
import { expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { record } from '@digi/regression/runtime/artifacts.ts';
import { deviceProfile, portAnchorAddress } from '@digi/regression/runtime/device-data.ts';
import { FIRMWARE } from '@digi/regression/runtime/devices.ts';
import { shot } from '@digi/regression/runtime/fx-session.ts';
import { bounded } from '@digi/regression/runtime/guest-access.ts';
import { installModule, moduleArtifact, moduleStorePath } from '@digi/regression/runtime/install.ts';
import { memory, wordBase } from '@digi/regression/runtime/memory.ts';
import { panelKeys } from '@digi/regression/runtime/flows/panel-keys.ts';
import { SETTLE, stableFrameHash } from '@digi/regression/runtime/panel-waits.ts';
import { loadPanelProject, panelKey, savePanelProject } from '@digi/regression/runtime/project-kit.ts';
import { expectRuntimeReady, runtimeTests } from '@digi/regression/runtime/ready.ts';
import { prepareRuntimePlan } from '@digi/regression/runtime/runtime-plan.ts';
import { serviceSymbol } from '@digi/regression/runtime/service-symbols.ts';

/**
 * P-locks of extended parameter rows on the Digitakt II (docs/findings/179-dt2-extended-row-plocks.md), what only the firmware shows: `test/ext-rows` row 7 (encoder A of
 * the second knob page). A trig held in grid recording and a turn of A make a lock in a stock pattern lane (byte 0 the extended index 0x4e, byte 1 0x20 | the track), the page
 * draws the lock while the trig is held and the sound's value after, the sound's slab is not touched; at playback the row's value in effect (`DKRT_EXT_LIVE`, the seam the
 * dsp-link chunk of S4 reads) is the lock from the locked step to the next trig, then the sound's again; a press of A with the trig held clears the lock and frees the
 * lane; a project save and load keeps it (the lanes' storage converter and loader hooks); with the module unloaded the project loads with the lane and the slab kept,
 * and the module loaded again finds them. A track copy and paste in grid recording carries the lock to another track, a track clear frees it. No stock slice table writer (`cf.samples.site.slices_changed`) runs in the whole test (174 risk R1).
 * The lane scan, the event split, the storage ids and the value-in-effect state are unit tests of the machines service (`ext/lanes`, `ext/event`, `ext/id`, `ext/live`).
 */

/** The pattern's lock lanes (finding 174 §1.2): at pattern + 0x17e50, 80 lanes of 0x102 bytes (byte 0 index, byte 1 track or 0x20 | track for an extended lane, 128 s16 values). */
const LANES_OFF = 0x17e50;
const LANES = 80;
const LANE = 0x102;
/** Byte 1 of an extended lane on track 1 (ext/lanes.rs `TAG | track`): no stock walker matches it. */
const TAG = 0x20;
/** Row 7 of the fixture: extended index 0x47 + 7, default 0x7f00 (its maximum); encoder A of knob page 2. */
const ROW = 7;
const X = 0x47 + ROW;
const DEFAULT = 0x7f00;
/** The slab (finding 175): Sound + 0x140; row e in entry 1 + e / 4, word (e % 4) / 2, the high half for an even e. */
const SLAB = 0x140;
/** `DKRT_EXT_LIVE` (ext/live.rs): 16 x 2 lock mask words, 16 x 51 turn bytes, then 16 x 51 s16 values. */
const LIVE_TURNS = 16 * 8; // after the lock mask words: one byte a row of a turn or a CC (ext/live.rs)
const LIVE_VALUES = LIVE_TURNS + 16 * 51;
const POSITION = 7;
/** The locked step (TRIG 3) and the next trig of track 1 (TRIG 5); the project's pattern has trigs of its own on track 1 (step 6 on). */
const STEP = 2;
const NEXT = 4;
const KEY = `TRIG ${STEP + 1}`;

runtimeTests(
  'extended rows: a trig-held turn locks a step in a pattern lane, plays from its step to the next trig, clears, saves and loads',
  async (runtime) => {
    const { session, dk } = runtime;
    await expectRuntimeReady(session);
    const device = session.options.device;
    const c = session.client;
    const anchor = (name: string) => portAnchorAddress(device, FIRMWARE[device], name);
    await installModule(dk, 'test/ext-rows', moduleArtifact(device, 'test/ext-rows'), { device, session });
    // every write of a slice table, from here to the end
    await c.pcProbeClear();
    await c.pcProbeSet({ keep: 4, probes: [{ pc: anchor('cf.samples.site.slices_changed'), label: 'slices', stack: 2 }] });
    const ui = panelKeys(runtime);
    const mem = memory(session);
    const artifacts = path.join(session.runDir, 'ext-rows-plocks');
    fs.mkdirSync(artifacts, { recursive: true });
    const plan = await prepareRuntimePlan(session, artifacts, []);
    const live = await serviceSymbol({ session }, plan, 'machines', 'DKRT_EXT_LIVE');
    const { fx } = deviceProfile(device) as unknown as { fx: { kit_ptr: number; sound_off: number; sound_stride: number } };
    const byte = async (addr: number) => ((await mem.cf(wordBase(addr))) >>> (8 * (3 - (addr & 3)))) & 0xff;
    const s16 = async (addr: number) => {
      const h = await mem.half(addr);
      return h >= 0x8000 ? h - 0x10000 : h;
    };
    const lanes = async () => (await mem.cf(anchor('cf.seq.value.pattern'))) + LANES_OFF;
    /** Whether track 1 has a trig at `step`: bit 0 of the step's trig word (pattern + 2 step for track 1, as the step reader 0x400d6982 reads it). */
    const trigAt = async (step: number) => ((await byte((await mem.cf(anchor('cf.seq.value.pattern'))) + 2 * step + 1)) & 1) === 1;
    /** The lane of extended index `X` on `track` (0: track 1) and its value at the locked step, or undefined. */
    async function lock(track = 0): Promise<{ lane: number; value: number } | undefined> {
      const base = await lanes();
      for (let i = 0; i < LANES; i++) {
        if ((await byte(base + i * LANE)) === X && (await byte(base + i * LANE + 1)) === (TAG | track))
          return { lane: i, value: await s16(base + i * LANE + 2 + 2 * STEP) };
      }
      return undefined;
    }
    const sound = async () => (await mem.cf(fx.kit_ptr)) + fx.sound_off;
    const slabRow = async () => {
      const at = (await sound()) + SLAB;
      if ((await mem.cf(at)) >>> 0 !== 0x444b5831) return DEFAULT; // no slab: the default
      const w = await mem.cf(at + 12 * (1 + (ROW >> 2)) + 4 * ((ROW & 3) >> 1));
      return ROW & 1 ? w & 0xffff : w >>> 16;
    };
    /** Row 7's value in effect on track 1 from a lock or a turn, undefined when the sound's value is. */
    async function held(): Promise<number | undefined> {
      const mask = await mem.cf(live + 4 * (ROW >> 5));
      return (mask >>> (ROW & 31)) & 1 || ((await mem.cf(live + LIVE_TURNS + (ROW & ~3))) >>> (8 * (3 - (ROW & 3)))) & 0xff ? s16(live + LIVE_VALUES + 2 * ROW) : undefined;
    }
    const slicesWritten = async () => (await c.pcProbeReport()).probes.find((p) => p.label === 'slices')!.count;

    // track 1: the machine, its second knob page (encoder A: row 7)
    await ui.chord('TRK', 'TRIG 1');
    await ui.tap('NO');
    await ui.chord('FUNC', 'SRC');
    for (let i = 0; i < 16; i++) await ui.tap('UP');
    for (let i = 0; i < POSITION; i++) await ui.tap('DOWN');
    await ui.tap('YES');
    await ui.tap('YES');
    await ui.tap('SRC');
    for (let i = 0; i < 4; i++) await ui.tap('UP');
    await ui.tap('DOWN');
    await shot(session, artifacts, 'page-2');
    const soundValue = await slabRow();

    // grid recording: trigs on steps 3 and 5 (the project has trigs of its own: a step is tapped only when it has none); TRIG 3 held, A turned down until the lock
    await ui.tap('RECORD', 200);
    for (const step of [STEP, NEXT]) if (!(await trigAt(step))) await ui.tap(`TRIG ${step + 1}`, 200);
    await ui.settle(300);
    const recPage = await stableFrameHash(runtime); // the page in grid recording, before the lock
    await shot(session, artifacts, 'rec-page');
    await panelKey(session, KEY, true);
    await ui.settle(300);
    // the first turn may take the lane at the sound's value; turn on until the lock is below it
    for (let i = 0; i < 12 && ((await lock())?.value ?? DEFAULT) >= DEFAULT; i++) {
      await bounded(() => c.inputTurn(encoderCode('ENC A'), -4));
      await ui.settle(150);
    }
    await ui.settle(300);
    const heldFrame = await stableFrameHash(runtime);
    await shot(session, artifacts, 'trig-held');
    await panelKey(session, KEY, false);
    await ui.settle(400);
    const released = await stableFrameHash(runtime);
    await shot(session, artifacts, 'released');
    await ui.tap('RECORD', 200);
    const locked = await lock();
    record(artifacts, 'lock', { locked, soundValue, slab: await slabRow() });
    expect(locked, 'a lane of extended index 0x4e on track 1').toBeDefined();
    expect(locked!.value, 'its value at the step, turned down from the default').toBeLessThan(DEFAULT);
    expect(locked!.value, 'a lock value').toBeGreaterThanOrEqual(0);
    expect(await slabRow(), "the lock leaves the sound's value").toBe(soundValue);
    expect(heldFrame, 'the page draws the lock while the trig is held').not.toBe(recPage);
    // after the release the encoder shows the sound's value (INF, the default) in place of its name for a while: not the lock's frame
    expect(released, "and the sound's value after").not.toBe(heldFrame);
    await session.expectNoFault('a lock of an extended row');

    // playback: the value in effect is the lock from step 3 to the trig on step 5, then the sound's again; a second PLAY plays it again
    await ui.tap('PLAY', 50);
    const on = await pollUntil(runtime.clock, held, (v) => v === locked!.value, { withinMs: 4_000, message: 'step 3 puts the lock in effect' });
    const off = await pollUntil(runtime.clock, held, (v) => v === undefined, { withinMs: 4_000, message: 'step 5 takes it back' });
    await ui.tap('STOP', 50);
    await ui.tap('STOP', 50);
    await ui.tap('PLAY', 50);
    const again = await pollUntil(runtime.clock, held, (v) => v === locked!.value, { withinMs: 4_000, message: 'step 3 of a second play' });
    await ui.tap('STOP', 50);
    await ui.tap('STOP', 50);
    record(artifacts, 'play', { on, off, again });
    await session.expectNoFault('playback of an extended lock');

    // the stock track copy and paste of the grid carry the lock (the paste's hook, finding 179 §2.1); the stock track clear takes it away
    await ui.tap('RECORD', 200);
    await ui.chord('FUNC', 'RECORD');
    await ui.chord('TRK', 'TRIG 2');
    await ui.chord('FUNC', 'STOP');
    await ui.settle(300);
    const pasted = await lock(1);
    await ui.chord('FUNC', 'PLAY');
    await ui.settle(300);
    const clearedTrack = await lock(1);
    await ui.chord('TRK', 'TRIG 1');
    await ui.tap('RECORD', 200);
    record(artifacts, 'copy', { pasted, clearedTrack, source: await lock() });
    expect(pasted?.value, 'a track paste takes the lock to track 2').toBe(locked!.value);
    expect(clearedTrack, 'a track clear frees its lane').toBeUndefined();
    expect((await lock())?.value, 'the source track keeps its lock').toBe(locked!.value);
    await session.expectNoFault('copy, paste and clear of an extended lock');

    // the project keeps the lock: save, clear it (TRIG 3 held, A pressed), load
    await savePanelProject(runtime);
    await ui.tap('RECORD', 200);
    await panelKey(session, KEY, true);
    await ui.settle(300);
    await ui.tap('PUSH A', 300);
    await panelKey(session, KEY, false);
    await ui.settle(300);
    await ui.tap('RECORD', 200);
    const cleared = await lock();
    expect(cleared, 'a press of A with the trig held clears the lock and frees the lane').toBeUndefined();
    await loadPanelProject(runtime);
    await ui.settle(500, SETTLE);
    const loaded = await lock();
    expect(loaded?.value, 'the project load gives the lock back').toBe(locked!.value);

    // the module absent: the project loads, the lane and the slab stay (the service keeps them); the module back finds them
    const store = moduleStorePath(device, 'test/ext-rows');
    expect(await dk.unloadAndWait(store), 'the unload').toEqual({ result: 0, unloaded: true });
    await loadPanelProject(runtime);
    await ui.settle(500, SETTLE);
    const absent = { lock: await lock(), slab: await slabRow() };
    expect(await dk.loadAndWait(store), 'the load').toEqual({ result: 0, unloaded: false });
    const back = { lock: await lock(), slab: await slabRow() };
    record(artifacts, 'project', { cleared, loaded, absent, back });
    expect(absent.lock?.value, 'the lane loads with the module absent').toBe(locked!.value);
    expect(back.lock?.value, 'and is there with the module back').toBe(locked!.value);
    expect(back.slab, "the slab is the sound's value").toBe(soundValue);

    expect(await slicesWritten(), 'no stock slice table writer ran').toBe(0);
    await c.pcProbeClear();
    await session.expectNoFault('extended locks');
  },
  { dsp: 'sharc', devices: ['dt2'] },
);
