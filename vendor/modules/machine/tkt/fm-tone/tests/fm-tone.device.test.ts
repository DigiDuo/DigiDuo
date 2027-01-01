import { expect } from 'vitest';
import { liveArtifacts, record } from '@digi/regression/runtime/artifacts.ts';
import { memory } from '@digi/regression/runtime/memory.ts';
import { portAnchorAddress } from '@digi/regression/runtime/device-data.ts';
import { FIRMWARE } from '@digi/regression/runtime/devices.ts';
import { sendCc, sendMidi } from '@digi/regression/runtime/midi.ts';
import { panelKeys } from '@digi/regression/runtime/flows/panel-keys.ts';
import { loadPanelProject, panelKey, savePanelProject } from '@digi/regression/runtime/project-kit.ts';
import { runtimeTests } from '@digi/regression/runtime/ready.ts';
import { W_GEN, lfoDest, lfoOn, noteDiff, onset, peak, rms, setup, specDiff, spectrum, synPage, turn } from './fm-device.ts';

/**
 * FM TONE on the Digitakt II (docs/findings/184-dt2-fm-dsp-link.md), what only the firmware and the DSP show: the machine loads on track 1 next to FM DRUM and
 * the crossfade machine and a MIDI note plays (non-silent PCM); a turn of an extended row (ALGO, SYN1 A) reaches the track's DSP block and changes the PCM; a project save
 * and load keeps the sound (the same note's PCM equal before and after); LFO 1 on an extended row (PITCH, a macro row without a knob) moves its halfword on the
 * DSP and the PCM; a p-lock of SYN1 A on a step changes that step's timbre (against the first step's, with and without the lock), and core/dsp-link's
 * chunks are taken before the first voice (the counts say how many fell to the block tail); four and eight notes on the voice pool. The block arithmetic, the map record and the tempo word are unit and assembly tests
 * of the machines service; the voice is the rig's (tkt/fm-tone:test-dsp).
 */
const LOCK_STEP = 6; // a trig of the harness project on track 1 (finding 179 section 5)
/** The DSP's reply record copy (word 0: the cycles of its last block handler, what core/health reads) and the block period in cycles (1 GHz / 1500). */
const REC = 0x8000488c;
/** The kit object pointer (devices/digitakt-ii.toml [fx] kit_ptr); track 1's Sound is at kit + 0x34. */
const KIT = 0x80004704;
const BLOCK_CYCLES = 1e9 / 1500;

runtimeTests(
  'FM TONE: a note, a row turn, save and load, an LFO on an extended row, a p-lock from its first block, the voice pool',
  async (runtime) => {
    const { session } = runtime;
    const artifacts = liveArtifacts(session, 'fm-tone');
    const ui = panelKeys(runtime);
    const fm = await setup(runtime, artifacts);
    await fm.machine('tkt/fm-tone', 'fm_tone');
    // A END and B END (SYN2 C, G) down from full: the operators decay, so a note ends within its capture and the next starts from silence
    await synPage(runtime, 1);
    await turn(runtime, 'ENC C', -600);
    await turn(runtime, 'ENC G', -600);
    await synPage(runtime, 0);
    const report: Record<string, unknown> = {};

    // a note: non-silent, and the block on the DSP is written (a generation)
    const a = await fm.capture('note-a', () => fm.note(60, 300, 1500));
    const blockA = await fm.block();
    report.a = { peak: peak(a), rms: rms(a), gen: blockA[W_GEN], takes: await fm.takes() };
    expect(peak(a), 'the note sounds').toBeGreaterThan(0.01);
    expect(blockA[W_GEN], "the track's DSP block has a generation").not.toBe(0);

    // a row by its knob (SYN1 A, ALGO): its halfword on the DSP and the PCM change
    await turn(runtime, 'ENC A', 30);
    const blockB = await fm.settled();
    const halves = (w: number[]) => w.slice(0, 21).flatMap((x) => [x & 0xffff, x >>> 16]);
    const changed = halves(blockB)
      .map((v, k) => [k, v] as const)
      .filter(([k, v]) => v !== halves(blockA)[k]);
    const b = await fm.capture('note-b', () => fm.note(60, 300, 1500));
    report.b = { changed, diff: noteDiff(a, b) };
    expect(changed.length, 'the turn reaches a halfword of the DSP block').toBeGreaterThan(0);
    expect(noteDiff(a, b), 'another value, another note').toBeGreaterThan(0.05);
    const [hw, algoB] = changed[0]!;

    // save, turn back, load: the loaded sound plays the saved note
    await savePanelProject(runtime);
    await synPage(runtime, 0);
    await turn(runtime, 'ENC A', -30);
    await fm.settled();
    expect(await fm.half(hw), 'the row turned back before the load').not.toBe(algoB);
    await loadPanelProject(runtime);
    await ui.settle(500);
    await fm.settled();
    expect(await fm.half(hw), 'the load gives back the row').toBe(algoB);
    // the loaded block equals the saved one halfword for halfword; the PCM of an FM TONE note is not bit-repeatable here (the voice keeps its operator
    // phases and the sustained tail of the note before, as the DN2's record does), so the note is compared by level (FM DRUM's test compares PCM bits)
    const loadedBlock = halves(await fm.block());
    const c = await fm.capture('note-c', () => fm.note(60, 300, 1500));
    const db = 20 * Math.log10(rms(c) / rms(b));
    report.c = { diff: noteDiff(b, c), db };
    expect(loadedBlock, 'the DSP block after the load is the saved one').toEqual(halves(blockB));
    expect(Math.abs(db), 'the note after the load has the saved note\'s level').toBeLessThan(0.5);

    // LFO 1 on PITCH (the macro row Pitch All, 0x57: DEST by its CC 105, which stores any index; the list itself is fm-pages'): its halfword moves on the
    // DSP block, the note differs from the note without it
    await sendCc(runtime, 1, 105, 0x57);
    await ui.settle(200, 'the CC sets DEST');
    await lfoOn(runtime, 0x57, lfoDest(session));
    const x = await lfoDest(session)();
    expect(x, 'LFO 1 on an extended row').toBeGreaterThanOrEqual(0x47);
    const snaps: number[][] = [];
    const d = await fm.capture('note-lfo', async () => {
      await panelKey(session, 'TRIG 1', true);
      for (let i = 0; i < 40; i++) {
        snaps.push(halves(await fm.block()));
        await ui.settle(10, 'the LFO moves');
      }
      await panelKey(session, 'TRIG 1', false);
      await ui.settle(1500, 'the release');
    });
    const moving = Array.from({ length: 42 }, (_, k) => new Set(snaps.map((h) => h[k])).size)
      .map((n, k) => [k, n] as const)
      .filter(([, n]) => n > 3);
    report.lfo = { x, moving, diff: noteDiff(c, d) };
    expect(moving.length, 'the LFO moves a halfword of the DSP block').toBeGreaterThan(0);
    expect(noteDiff(c, d), 'the LFO changes the note').toBeGreaterThan(0.05);
    await loadPanelProject(runtime); // the saved sound without the LFO
    await ui.settle(500);

    // a p-lock of ALGO on step 6 (the harness project's trig of track 1): the lane holds a value the sound does not have, the lock reaches the DSP block while the
    // pattern plays, a trig without the lock (a MIDI note) gives the sound's value back, and the locked note's timbre differs from the unlocked one by more than two
    // unlocked playbacks differ (magnitude spectra from the first onset: the locked step is the track's first note of a playback)
    const play = (name: string) =>
      fm.capture(name, async () => {
        await ui.tap('PLAY', 50);
        await ui.settle(2000, 'the pattern plays');
        await ui.tap('STOP', 50);
        await ui.settle(600, 'the tails');
      });
    await play('play-warm'); // the first PLAY after a project load may not start the sequencer
    const p0 = await play('play-unlocked');
    const p0b = await play('play-unlocked-b');
    expect(rms(p0), 'the pattern plays').toBeGreaterThan(0.01);
    await synPage(runtime, 0);
    await ui.tap('RECORD', 200);
    // ALGO's lock on the step (row 0's lane, ext/lanes.rs) and the sound's ALGO (the slab, entry 1 word 0 high half), to turn the lock away from the sound
    const mem = memory(session);
    const lanesAt = async () => (await mem.cf(portAnchorAddress('dt2', FIRMWARE.dt2, 'cf.seq.value.pattern'))) + 0x17e50;
    const lockOf = async () => {
      const base = await lanesAt();
      for (let i = 0; i < 80; i++)
        if ((await mem.cf(base + i * 0x102)) >>> 16 === ((0x47 << 8) | 0x20)) return mem.half(base + i * 0x102 + 2 * LOCK_STEP);
      return -1;
    };
    const soundAlgo = async () => (await mem.cf((await mem.cf(KIT)) + 0x34 + 0x140 + 12)) >>> 16;
    await panelKey(session, `TRIG ${LOCK_STEP}`, true);
    await ui.settle(300);
    const by = (await soundAlgo()) < 0x400 ? 4 : -4;
    for (let i = 0; i < 16 && ((await lockOf()) < 0 || (await lockOf()) === (await soundAlgo())); i++) await turn(runtime, 'ENC A', 4 * by);
    await panelKey(session, `TRIG ${LOCK_STEP}`, false);
    await ui.settle(300);
    await ui.tap('RECORD', 200);
    const [lock, algo] = [await lockOf(), await soundAlgo()];
    const unlockedNote = async () => {
      await fm.note(60, 100, 300);
      return fm.half(hw);
    };
    const before = await unlockedNote();
    const p1 = await play('play-locked');
    const at = (x: Float32Array) => spectrum(x, onset(x, 1e-4) + 480);
    const [floor, locked] = [specDiff(at(p0), at(p0b)), specDiff(at(p0), at(p1))];
    const takes = await fm.takes();
    const seen = new Set<number>();
    await ui.tap('PLAY', 50);
    for (let i = 0; i < 120; i++) {
      seen.add(await fm.half(hw));
      await ui.settle(10, 'the pattern plays');
    }
    await ui.tap('STOP', 50);
    await ui.tap('STOP', 50);
    const after = await unlockedNote();
    report.plock = { lock, algo, before, after, floor, locked, takes, seen: [...seen] };
    console.info(`plock: ${JSON.stringify(report.plock)}`);
    record(artifacts, 'report', report);
    expect(lock, "ALGO's lock on step 6, away from the sound's ALGO").not.toBe(algo);
    expect(lock, 'a lock value').toBeGreaterThanOrEqual(0);
    expect(before, "a trig without the lock plays the sound's ALGO").toBe(algo);
    expect([...seen], 'the lock reaches the DSP block while the pattern plays').toContain(lock);
    expect(after, "after the playback a trig without the lock gives the sound's ALGO back").toBe(algo);
    expect(locked, 'the locked note differs from the unlocked one more than two unlocked playbacks').toBeGreaterThan(floor);
    expect(takes.early, 'core/dsp-voice takes the chunks before the first voice').toBeGreaterThan(0);

    // the voice pool: VOICES 8 on track 1, four notes, then VOICES 16 and eight notes at once
    await fm.voices([8, ...Array(15).fill(0xff)]);
    const one = await fm.capture('pool-one', () => fm.note(60, 400, 1500));
    const four = await fm.capture('pool-four', async () => {
      await sendMidi(runtime, [60, 64, 67, 71].flatMap((n) => [0x90, n, 100]));
      await ui.settle(400, 'the chord sounds');
      await sendMidi(runtime, [60, 64, 67, 71].flatMap((n) => [0x80, n, 0]));
      await ui.settle(400, 'the release');
    });
    await fm.voices([16, ...Array(15).fill(0xff)]);
    const notes = Array.from({ length: 8 }, (_, i) => 48 + 3 * i);
    const cycles: number[] = [];
    const eight = await fm.capture('pool-eight', async () => {
      // four MIDI writes of four note-ons (the USB input takes a few messages a write), then the DSP's block handler cycles (the reply record's word 0)
      for (let i = 0; i < notes.length; i += 4) await sendMidi(runtime, notes.slice(i, i + 4).flatMap((n) => [0x90, n, 100]));
      for (let i = 0; i < 40; i++) {
        cycles.push(await memory(session).cf(REC));
        await ui.settle(5, 'the next blocks');
      }
      record(artifacts, 'cycles', cycles);
      // the note-offs (with sixteen voices the firmware stopped taking USB MIDI and the main loop stalled: finding 184 section 4)
      try {
        for (let i = 0; i < notes.length; i += 4) await sendMidi(runtime, notes.slice(i, i + 4).flatMap((n) => [0x80, n, 0]));
      } catch (e) {
        report.noteOffs = String(e);
      }
      await ui.settle(1500, 'the release');
    });
    // VOICES DYN on every track (core/voice-pool's 0xff): the chord plays on the unreserved voices
    await fm.voices(Array(16).fill(0xff));
    const dyn = await fm.capture('pool-dyn', async () => {
      await sendMidi(runtime, [60, 64, 67, 71].flatMap((n) => [0x90, n, 100]));
      await ui.settle(400, 'the chord sounds');
      await sendMidi(runtime, [60, 64, 67, 71].flatMap((n) => [0x80, n, 0]));
      await ui.settle(400, 'the release');
    });
    report.pool = { one: rms(one), four: rms(four), eight: rms(eight), dyn: rms(dyn), cycles: Math.max(...cycles), budget: BLOCK_CYCLES };
    record(artifacts, 'report', report);
    expect(rms(four), 'four voices sound louder than one').toBeGreaterThan(1.5 * rms(one));
    expect(rms(eight), 'eight voices sound').toBeGreaterThan(rms(four));
    expect(rms(dyn), 'four voices on VOICES DYN sound louder than one').toBeGreaterThan(1.5 * rms(one));
    await session.expectNoFault('FM TONE');
  },
  { dsp: 'sharc', devices: ['dt2'], patchSet: 'devtest' },
);
