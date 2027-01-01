import { expect } from 'vitest';
import { liveArtifacts, record } from '@digi/regression/runtime/artifacts.ts';
import { dspWords } from '@digi/regression/runtime/dsp-state.ts';
import { memory } from '@digi/regression/runtime/memory.ts';
import { dynType, selectDt2, trackType } from '@digi/regression/runtime/project-kit.ts';
import { planSymbol, prepareRuntimePlan } from '@digi/regression/runtime/runtime-plan.ts';
import { runtimeTests } from '@digi/regression/runtime/ready.ts';
import { sendNote, sendNoteOff } from '@digi/regression/runtime/midi.ts';
import { panelKeys } from '@digi/regression/runtime/flows/panel-keys.ts';
import { onset, peak, setup, spectrum, synPage, turn } from './fm-device.ts';

/**
 * Machine changes on one track with the FM machines (finding 187), what only the firmware and the DSP show: track 1 goes from a stock machine whose TUNE was
 * turned to FM TONE, FM DRUM, FM TONE, the crossfade machine, FM DRUM, the stock machine and FM TONE again; after each change a MIDI note sounds and, for an FM machine, the
 * DSP's voice dispatch has a row of its type (the row a machine change lost for FM DRUM, finding 185 N5). FM TONE has no TUNE row: the TUNE word the stock
 * machine left is held at its centre for it, so its note has the pitch of the same note with TUNE at the centre (finding 185 N1).
 */
const KIT = 0x80004704; // devices/digitakt-ii.toml [fx] kit_ptr; track 1's Sound is at kit + 0x34
const TEMP_MASK = 0x47db461c; // track 1's mask of temporarily set stock words, read by the restore of a trig (finding 185 section 1)
const FRAME_TUNE = 0x80005b50 + 0x22 + 2 * 25; // track 1's TUNE word in the vector-191 block the DSP frame is copied from
const MODULES: Record<string, [string, string]> = {
  tone: ['tkt/fm-tone', 'fm_tone'],
  drum: ['tkt/fm-drum', 'fm_drum'],
  xfade: ['tkt/xfade', 'xfade'],
};

runtimeTests(
  'FM machines: machine changes both ways, to and from a stock machine and the crossfade machine; FM TONE ignores the stock TUNE word',
  async (runtime) => {
    const { session } = runtime;
    const artifacts = liveArtifacts(session, 'fm-change');
    const fm = await setup(runtime, artifacts);
    const mem = memory(session);
    const ui = panelKeys(runtime);
    const plan = await prepareRuntimePlan(session, artifacts, ['voices.rows', '_dv_diag', '_dv_g', '_dv_c', '_dv_blk', '_dv_gate']);
    const dw = (sym: string, n: number) => dspWords(session, planSymbol(plan, sym), n).then((x) => x.map((v) => v >>> 0));
    const peekAny = (a: number, n: number) =>
      dspWords(session, a >>> 0, n).then(
        (x) => x.map((v) => v >>> 0),
        (e: unknown) => String(e).slice(0, 40),
      );
    /** The dispatch's view of track 1 while a note is held (the contract globals, the voice record's ACTIVE and mark bytes). */
    const heldView = async () => {
      const g = await dw('_dv_g', 8);
      return {
        g,
        c: await dw('_dv_c', 6),
        blk: (await dw('_dv_blk', 2))[0],
        gate: (await dw('_dv_gate', 2))[0],
        record: await peekAny(g[4]! + 440, 1), // byte 0x1b8 ACTIVE, byte 0x1b9 the adapter's mark (0x5a)
      };
    };
    const rows = planSymbol(plan, 'voices.rows');
    const stock = await trackType(session, 1);
    const types = {
      tone: await dynType(session, fm.plan, 'tkt/fm-tone', 'fm_tone'),
      drum: await dynType(session, fm.plan, 'tkt/fm-drum', 'fm_drum'),
      xfade: await dynType(session, fm.plan, 'tkt/xfade', 'xfade'),
    };
    const report: Record<string, unknown> = { stock, types, steps: [] };
    const dispatch = async (type: number) => {
      const w = await dspWords(session, rows, 24 * 16);
      return Array.from({ length: 16 }, (_, r) => w[24 * r]!).includes(type);
    };
    const peakBin = (x: Float32Array) => {
      const m = spectrum(x, onset(x, 1e-4) + 2400, 8192);
      let at = 1;
      for (let i = 2; i < m.length; i++) if (m[i]! > m[at]!) at = i;
      return at;
    };
    const tuneWord = async () => (await mem.soundParam(0, 25)) & 0xffff;
    const knobs = async () => Promise.all([25, 26, 27, 28, 29, 30, 31, 32, 33, 34].map(async (j) => (await mem.soundParam(0, j)) & 0xffff));
    const stockKnobs = await knobs();
    report.stockKnobs = stockKnobs;

    // the stock machine with its TUNE turned up (SRC page, knob A)
    await synPage(runtime, 0);
    await turn(runtime, 'ENC A', 40);
    const tuned = await tuneWord();
    expect(tuned, 'the stock TUNE turned away from its centre').not.toBe(0x4000);

    const pick = async (name: string) => {
      if (name === 'stock') await selectDt2(runtime, 1, stock, stock + 1); // tries the neighbours of the position too
      else await fm.machine(...MODULES[name]!);
      const type = await trackType(session, 1);
      let held: unknown;
      const x = await fm.capture(`${name}-${(report.steps as unknown[]).length}`, async () => {
        await sendNote(runtime, 1, 60, 100);
        await ui.settle(200, 'the note');
        if (name !== 'stock') held = await heldView();
        await ui.settle(200, 'the note');
        await sendNoteOff(runtime, 1, 60);
        await ui.settle(600, 'the release');
      });
      // a second note on the same machine (the voice the change left playing is armed again by then)
      const again = name === 'stock' ? x : await fm.capture(`${name}-${(report.steps as unknown[]).length}-again`, () => fm.note(60, 400, 600));
      const step: Record<string, unknown> = {
        name,
        type,
        peak: peak(x),
        again: peak(again),
        row: name === 'stock' ? null : await dispatch(type),
        tune: await tuneWord(),
        knobs: await knobs(),
        held,
      };
      if (peak(x) <= 0.01) {
        // diagnostics of a silent note: the track's DSP block, the dispatch row of the type, a second note
        const w = await dspWords(session, rows, 24 * 16);
        const r = Array.from({ length: 16 }, (_, k) => k).find((k) => w[24 * k] === type);
        step.block = (await fm.block()).map((v) => v >>> 0);
        step.dispatchRow = r === undefined ? null : w.slice(24 * r, 24 * r + 24).map((v) => v >>> 0);
        step.rowTypes = Array.from({ length: 16 }, (_, k) => w[24 * k]! >>> 0);
        step.rowsSeen = Array.from({ length: 16 }, (_, k) => w[24 * k + 23]! >>> 0);
        step.diag = (await dspWords(session, planSymbol(plan, '_dv_diag'), 32)).map((v) => v >>> 0);
        if (r !== undefined)
          step.state = await dspWords(session, w[24 * r + 17]!, 16).then(
            (x) => x.map((v) => v >>> 0),
            (e: unknown) => String(e).slice(0, 80),
          );
        step.second = peak(await fm.capture(`${name}-again`, () => fm.note(60, 400, 600)));
      }
      (report.steps as unknown[]).push(step);
      record(artifacts, 'report', report);
      return x;
    };

    await pick('tone');
    // the stock machine change sets the TUNE word to its centre (recorded); a sound that holds another TUNE word (a loaded sound, a lock or
    // an LFO on it) is set here as the reference runner does: the Sound word and its bit in the mask the trig's restore reads
    const afterChange = await tuneWord();
    const sound = (await mem.cf(KIT)) + 0x34;
    const setTune = async (v: number) => {
      await session.client.call('mem.cf.write', { addr: sound + 0x14 + 2 * 25, hex: v.toString(16).padStart(4, '0') });
      const m = ((await mem.cf(TEMP_MASK)) | (1 << 25)) >>> 0;
      await session.client.call('mem.cf.write', { addr: TEMP_MASK, hex: m.toString(16).padStart(8, '0') });
    };
    await setTune(0x5000);
    const tone = await fm.capture('tone-tuned', () => fm.note(60, 400, 600));
    // the block's TUNE word, recorded: the stock smoother writes 0x5000 there each block, the block pass 0x4000 after it, before the frame copy
    const frame: number[] = [];
    for (let i = 0; i < 20; i++) frame.push(await mem.half(FRAME_TUNE));
    await setTune(0x4000);
    const centred = await fm.capture('tone-centred', () => fm.note(60, 400, 600));
    report.tune = { tuned, afterChange, frame, bins: [peakBin(tone), peakBin(centred)] };
    record(artifacts, 'report', report);
    expect(peakBin(tone), 'FM TONE with a TUNE word of 0x5000 has the pitch of the centred TUNE').toBe(peakBin(centred));

    for (const name of ['drum', 'tone', 'drum', 'xfade', 'drum', 'xfade', 'tone', 'stock', 'drum', 'stock', 'tone']) await pick(name);
    record(artifacts, 'report', report);
    console.info(`changes: ${JSON.stringify(report.steps)}`);
    for (const step of report.steps as Record<string, unknown>[]) {
      expect(step.peak as number, `${step.name}: the note after the change sounds: ${JSON.stringify(step)}`).toBeGreaterThan(0.01);
      expect(step.again as number, `${step.name}: the next note sounds: ${JSON.stringify(step)}`).toBeGreaterThan(0.01);
      if (step.name !== 'stock') expect(step.row, `${step.name}: the DSP dispatch has a row of type ${step.type}`).toBe(true);
    }
    await session.expectNoFault('machine changes');
  },
  { dsp: 'sharc', devices: ['dt2'], patchSet: 'devtest' },
);
