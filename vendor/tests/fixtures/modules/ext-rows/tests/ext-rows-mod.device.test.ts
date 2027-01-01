import { encoder as encoderCode, pollUntil } from '@digi/test-support';
import { RuntimeEvents } from '@digi/dk-session';
import { expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { record } from '@digi/regression/runtime/artifacts.ts';
import { deviceProfile, portAnchorAddress } from '@digi/regression/runtime/device-data.ts';
import { FIRMWARE } from '@digi/regression/runtime/devices.ts';
import { shot } from '@digi/regression/runtime/fx-session.ts';
import { bounded } from '@digi/regression/runtime/guest-access.ts';
import { installWithDebug } from '@digi/regression/runtime/install.ts';
import { memory } from '@digi/regression/runtime/memory.ts';
import { sendCc, sendMidi } from '@digi/regression/runtime/midi.ts';
import { panelKeys } from '@digi/regression/runtime/flows/panel-keys.ts';
import { SETTLE } from '@digi/regression/runtime/panel-waits.ts';
import { loadPanelProject, panelKey, savePanelProject } from '@digi/regression/runtime/project-kit.ts';
import { expectRuntimeReady, runtimeTests } from '@digi/regression/runtime/ready.ts';
import { prepareRuntimePlan } from '@digi/regression/runtime/runtime-plan.ts';
import { serviceSymbol } from '@digi/regression/runtime/service-symbols.ts';

/**
 * Modulation and MIDI of extended parameter rows on the Digitakt II (docs/findings/182-dt2-extended-row-modulation.md), what only the firmware shows, on `test/ext-rows`:
 * the stock DEST list of LFO 1 (ModDestListView over the list builder 0x4003d9a2) holds the rows the fixture marks as destinations (rows 0, 3, 11) and not the others;
 * the stock LFO pass of vector 191 with LFO 1 on row 11 swings the row's LFO contribution (`DKRT_EXT_MOD`, the modulation the dsp-link chunk of S4 adds to the value in
 * effect); the stock sound saver and loader keep the extended DEST through a project save and load; a CC and an NRPN in on the track's channel (CC 41, NRPN
 * 1:74) reach the row through the stock CC lookup and the temporary set (vfunc_13: the value in effect on the track, the sound keeps its own), CC 42 the Level
 * word (a shown parameter word); encoder B of the third knob page turns the track's stock TUNE. The arithmetic, the lookups, the storage ids and the
 * record checks are unit tests of the machines service (`ext/modulation`, `ext/table`, `ext/id`, `ext/record`, `ext/check`).
 */

/** The stock machine list position of the first run-time machine on the Digitakt II (after the seven stock machines and MIDI). */
const POSITION = 7;
/** Extended indexes of the fixture's rows: 0 (ALGO, a destination), 2 (PAIR, not one), 3 (fine signed, a destination), 11 (PLAIN, a destination with CC 41, NRPN 1:74). */
const X0 = 0x47;
const X2 = 0x47 + 2;
const X3 = 0x47 + 3;
const ROW = 11;
const X = 0x47 + ROW;
/** LFO 1 of a track: the MIDI CCs of SPD, DEST and DEPTH, the Sound word of DEST (the destination's mirror index << 8). */
const LFO1 = { spd: 102, dest: 105, depth: 109, destWord: 4 } as const;
/** `DKRT_EXT_MOD` (ext/modulation.rs): 16 x 3 destination bytes, 16 x 3 contributions (i32), 16 x 51 mod-source offsets (s16). LFO 1 is entry 0 of a track. */
const MOD_LFO_V = 48;
/** The stock TUNE word of a sound (mirror index 25) and the Level word (the module's word 0 on the first machine knob, mirror index 26). */
const TUNE = 25;
const LEVEL = 26;

runtimeTests(
  'extended rows: DEST list, LFO modulation, DEST save and load, CC and NRPN in, stock TUNE on a knob page',
  async (runtime) => {
    const { session, dk } = runtime;
    await expectRuntimeReady(session);
    const device = session.options.device;
    const c = session.client;
    try {
      await installWithDebug(runtime, 'test/ext-rows');
    } catch (err) {
      const ev = new RuntimeEvents(dk, dk.clock, { tail: 60 });
      await ev.listen({ fromBoot: true });
      await ev.tryUntil('FW_READY', () => true, { withinMs: 1000 });
      console.info(`the boot events:\n${ev.seen()}`);
      throw err;
    }
    const ui = panelKeys(runtime);
    const rt = runtime;
    const mem = memory(session);
    const artifacts = path.join(session.runDir, 'ext-rows-mod');
    fs.mkdirSync(artifacts, { recursive: true });
    const plan = await prepareRuntimePlan(session, artifacts, []);
    const mod = await serviceSymbol({ session }, plan, 'machines', 'DKRT_EXT_MOD');
    const { fx } = deviceProfile(device) as unknown as { fx: { kit_ptr: number; sound_off: number } };
    const sound = async () => (await mem.cf(fx.kit_ptr)) + fx.sound_off;
    const soundWord = async (i: number) => mem.half((await sound()) + 0x14 + 2 * i);
    const dest = async () => (await soundWord(LFO1.destWord)) >> 8;
    const live = await serviceSymbol({ session }, plan, 'machines', 'DKRT_EXT_LIVE');
    /** Row 11's value in effect on track 1 from a lock, a turn or a temporary set (`DKRT_EXT_LIVE`: 16 x 2 lock mask words, 16 x 51 turn bytes, then 16 x 51 s16), undefined for the sound's. */
    const held = async (): Promise<number | undefined> =>
      ((await mem.cf(live + 4 * (ROW >> 5))) >>> (ROW & 31)) & 1 || ((await mem.cf(live + 16 * 8 + (ROW & ~3))) >>> (8 * (3 - (ROW & 3)))) & 0xff
        ? mem.half(live + 16 * 8 + 16 * 51 + 2 * ROW)
        : undefined;
    const lfo1 = async () => ({ x: (await mem.cf(mod)) >>> 24, v: (await mem.cf(mod + MOD_LFO_V)) | 0 });

    // track 1: the machine
    await ui.chord('TRK', 'TRIG 1');
    await ui.tap('NO');
    await ui.chord('FUNC', 'SRC');
    for (let i = 0; i < 16; i++) await ui.tap('UP');
    for (let i = 0; i < POSITION; i++) await ui.tap('DOWN');
    await ui.tap('YES');
    await ui.tap('YES');

    // the DEST list of LFO 1: a turn of D on the MOD page opens it; the rows from its top and from its end, each stored by YES
    await rt.ui.tap('MOD', { until: { ms: 600, why: 'the MOD page draws' } });
    /** Open the list, go to its top (`UP`) or end (`DOWN`), `n` rows back from there, YES: the stored destination. */
    async function pick(from: 'UP' | 'DOWN', n: number): Promise<number> {
      await rt.ui.turn('ENC D', 4, { until: { ms: 400, why: 'the DEST list opens (a view with no state a test reads)' } });
      for (let k = 0; k < 48; k++) await rt.ui.tap(from, { until: { ms: 20, why: 'the list moves' } });
      for (let k = 0; k < n; k++) await rt.ui.tap(from === 'UP' ? 'DOWN' : 'UP', { until: { ms: 40, why: 'the list moves' } });
      if (n === 0) await shot(session, artifacts, `dest-list-${from}`);
      await rt.ui.tap('YES', { until: { ms: 400, why: 'the list closes and stores the row' } });
      return dest();
    }
    const listed = new Map<number, { from: 'UP' | 'DOWN'; n: number }>();
    for (const from of ['UP', 'DOWN'] as const) {
      for (let n = 0; n < 12; n++) {
        const d = await pick(from, n);
        if (!listed.has(d)) listed.set(d, { from, n });
      }
    }
    record(artifacts, 'dest-list', [...listed.entries()]);
    expect([...listed.keys()], 'the DEST list holds row 11').toContain(X);
    expect([...listed.keys()], 'and row 0').toContain(X0);
    expect([...listed.keys()], 'and row 3').toContain(X3);
    expect([...listed.keys()], 'not row 2, which is no destination').not.toContain(X2);

    // LFO 1 on row 11 at full depth: its contribution swings, block by block
    const at = listed.get(X)!;
    expect(await pick(at.from, at.n), 'LFO 1 on row 11 through the list').toBe(X);
    await shot(session, artifacts, 'lfo-page');
    // speed and depth by their encoders (A and H of the LFO page): a turn puts the value in effect on the track (a CC on this path changed only the sound's word;
    // the LFO pass reads the track's words, finding 182 §5)
    const depthBlock = async () => soundWord(8);
    for (let i = 0; i < 8; i++) {
      await rt.ui.turn('ENC H', 16, { until: { ms: 80, why: 'the depth moves' } });
      await rt.ui.turn('ENC A', 16, { until: { ms: 80, why: 'the speed moves' } });
    }
    record(artifacts, 'depth', await depthBlock());
    const seen: { x: number; v: number }[] = [];
    await panelKey(session, 'TRIG 1', true);
    try {
      // until the contribution has swung by a quarter of its range (or 200 reads): the reads sample the LFO at no fixed phase
      const swing = () => {
        const vs = seen.filter((s) => s.x === X).map((s) => s.v);
        return vs.length ? Math.max(...vs) - Math.min(...vs) : 0;
      };
      for (let i = 0; i < 200 && swing() <= 0x1000; i++) {
        seen.push(await lfo1());
        await rt.ui.wait({ ms: 15, why: 'the LFO moves between two reads' });
      }
    } finally {
      await panelKey(session, 'TRIG 1', false);
    }
    record(artifacts, 'lfo', seen);
    const vs = seen.filter((s) => s.x === X).map((s) => s.v);
    expect(vs.length, `LFO 1 names row 11 (${JSON.stringify([...new Set(seen.map((s) => s.x))])})`).toBeGreaterThan(seen.length / 2);
    expect(Math.max(...vs) - Math.min(...vs), `the contribution swings (${Math.min(...vs)} to ${Math.max(...vs)})`).toBeGreaterThan(0x1000);
    await session.expectNoFault('LFO on an extended row');

    // the stock sound saver and loader keep the extended DEST: save, DEST to a stock row by CC, load
    await savePanelProject(runtime);
    await sendCc(rt, 1, LFO1.dest, 30);
    await rt.ui.wait({ state: dest, done: (d: number) => d === 30, withinMs: 2000, what: 'the CC set DEST of LFO 1 to index 30' });
    await loadPanelProject(runtime);
    await ui.settle(500, SETTLE);
    expect(await dest(), 'the project load gives back DEST = row 11').toBe(X);

    // MIDI in: CC 41 and NRPN 1:74 set row 11, CC 42 the Level word
    const ccValue = 0x30;
    const anchor = (name: string) => portAnchorAddress(device, FIRMWARE[device], name);
    await c.pcProbeClear();
    await c.pcProbeSet({
      keep: 4,
      probes: [
        { pc: anchor('cf.midi.site.cc_code'), label: 'cc_code', stack: 5 },
        { pc: anchor('cf.param.site.sound_tmp.bound'), label: 'tmp_set', stack: 2 },
      ],
    });
    await sendCc(rt, 1, 41, ccValue);
    await rt.ui.wait({ ms: 300, why: 'the CC is taken' });
    const probes = (await c.pcProbeReport()).probes;
    await c.pcProbeClear();
    const hits = (label: string) => probes.find((p) => p.label === label)!.count;
    record(artifacts, 'cc-path', { cc_code: hits('cc_code'), tmp_set: hits('tmp_set') });
    expect(hits('cc_code'), 'the CC-in lookup ran').toBeGreaterThan(0);
    expect(hits('tmp_set'), 'the CC took the temporary set (vfunc_13)').toBeGreaterThan(0);
    // the stock CC path is the temporary set (SoundParameterSet vfunc_13): the value is in effect on the track (DKRT_EXT_LIVE), the sound keeps its own
    const byCc = await pollUntil(runtime.clock, held, (v) => v !== undefined, { withinMs: 2000, message: 'CC 41 puts row 11 in effect' });
    await sendMidi(rt, [0xb0, 99, 1, 0xb0, 98, 74, 0xb0, 6, 0x10, 0xb0, 38, 0]);
    const byNrpn = await pollUntil(runtime.clock, held, (v) => v !== byCc, { withinMs: 2000, message: 'NRPN 1:74 puts row 11 in effect' });
    const mirror = anchor('cf.seq.value.track_state') + 0x22;
    await sendCc(rt, 1, 42, 0x20);
    const level = await pollUntil(runtime.clock, () => mem.half(mirror + 2 * LEVEL), (v) => v === 0x2000, { withinMs: 2000, message: 'CC 42 puts the Level word in effect' });
    record(artifacts, 'midi', { byCc, byNrpn, level });
    expect(byCc! >> 8, 'the CC value').toBe(ccValue);
    expect(byNrpn! >> 8, 'the NRPN value').toBe(0x10);

    // encoder B of knob page 3: the track's stock TUNE
    await ui.tap('SRC');
    for (let i = 0; i < 4; i++) await ui.tap('UP');
    await ui.tap('DOWN');
    await ui.tap('DOWN');
    const tune = await soundWord(TUNE);
    for (let i = 0; i < 4 && (await soundWord(TUNE)) === tune; i++) {
      await bounded(() => c.inputTurn(encoderCode('ENC B'), -4));
      await ui.settle(150);
    }
    await shot(session, artifacts, 'page-3');
    expect(await soundWord(TUNE), 'encoder B of page 3 turns the stock TUNE').toBeLessThan(tune);
    await session.expectNoFault('extended rows: modulation and MIDI');
  },
  { dsp: 'sharc', devices: ['dt2'] },
);
