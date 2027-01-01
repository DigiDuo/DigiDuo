import { expect } from 'vitest';
import { encoder, MS, pollUntil } from '@digi/test-support';
import { liveArtifacts, record } from '@digi/regression/runtime/artifacts.ts';
import { panelKeys } from '@digi/regression/runtime/flows/panel-keys.ts';
import { loadPanelProject, savePanelProject } from '@digi/regression/runtime/project-kit.ts';
import { runtimeTests } from '@digi/regression/runtime/ready.ts';
import { W_GEN, noteDiff, peak, rms, setup, synPage } from '../../fm-tone/tests/fm-device.ts';

/**
 * FM DRUM on the Digitakt II (docs/findings/184-dt2-fm-dsp-link.md), what only the firmware and the DSP show: the machine loads on track 1 next to FM TONE and
 * the crossfade machine and a MIDI note plays; its DSP block holds TUNE as the constant 0x4000 (the DT2 folds the stock TUNE into the pitch); the transients play from the
 * stock pool (the lift's WAV stored as TKT/FM-DRUM-TRANSIENTS, FM DRUM's pool entry 0): a turn of T.LEV (an extended row, SYN4 D) reaches DSP halfword 22
 * and the note differs from the same note before (two notes before it are bit-identical); a project save and load keeps the sound. Locks, LFO and the voice pool share the path of FM TONE's
 * test; the voice and the unpack of every value are the rig's (tkt/fm-drum:test-dsp).
 */
const TUNE_HW = 0;
const TLEV_HW = 22; // T.LEV is extended row 18, DSP halfword 22

runtimeTests(
  'FM DRUM: a note, TUNE at 0x4000, a row turn that brings in the transients from the pool, save and load',
  async (runtime) => {
    const { session } = runtime;
    const artifacts = liveArtifacts(session, 'fm-drum');
    const ui = panelKeys(runtime);
    const fm = await setup(runtime, artifacts);
    // Keep the reference and transient on the same physical voice. DYN can
    // allocate a fresh slot while the previous note is still releasing.
    await fm.voices([1, ...Array(15).fill(0xff)]);
    await fm.machine('tkt/fm-drum', 'fm_drum');
    const report: Record<string, unknown> = {};
    // Use the measured parameter, since acceleration and the first touch
    // change the distance travelled for a given number of encoder packets.
    const turnTo = async (key: string, index: number, target: number, direction: number) => {
      for (let burst = 0; burst < 12; burst++) {
        const start = Number((await session.status()).elapsed);
        for (let n = 1; n <= 32; n++) await session.client.inputTurn(encoder(key), 4 * direction, start + n * 10 * MS);
        await pollUntil(runtime.clock, () => session.status(), (s) => s.scheduled_inputs === 0 && s.cf.input_pending === 0,
          { withinMs: 1000, intervalMs: 5, message: key + ' turn completed' });
        await fm.settled();
        if (direction * (await fm.half(index) - target) >= 0) return;
      }
      throw new Error(key + ' did not reach ' + target + ' at the DSP');
    };
    // Body Decay (SYN3 B) down from INF, so the next note starts from silence.
    await synPage(runtime, 2);
    await turnTo('ENC B', 23, 0x3000, -1);
    report.bodyDecay = await fm.half(23);

    const a = await fm.capture('note-a', () => fm.note(48, 300, 600));
    const block = await fm.block();
    report.a = { peak: peak(a), rms: rms(a), gen: block[W_GEN], tune: await fm.half(TUNE_HW), takes: await fm.takes() };
    expect(peak(a), 'the note sounds').toBeGreaterThan(0.01);
    expect(await fm.half(TUNE_HW), 'TUNE is the constant 0x4000').toBe(0x4000);

    // the transients: T.LEV (SYN4 D) up
    const a2 = await fm.capture('note-a2', () => fm.note(48, 300, 600));
    await synPage(runtime, 3);
    await turnTo('ENC D', TLEV_HW, 0x5000, 1);
    const tlev = await fm.half(TLEV_HW);
    const t = await fm.capture('note-transient', () => fm.note(48, 300, 600));
    // the onsets at a tenth of each capture's peak: a capture after the first starts in the long tail of the note before (Body Decay)
    const repeat = noteDiff(a, a2, 7200, 0.1);
    const diff = noteDiff(a2, t, 7200, 0.1);
    report.transient = { tlev, repeat, diff };
    record(artifacts, 'report', report);
    expect(tlev, 'T.LEV reaches DSP halfword 22').toBeGreaterThan(0);
    expect(diff, 'the transient plays from the pool').toBeGreaterThan(10 * repeat + 0.01);

    // save, T.LEV down, load: the loaded sound plays the saved note (the transient's level is a row of the sound's slab)
    await savePanelProject(runtime);
    await synPage(runtime, 3);
    await turnTo('ENC D', TLEV_HW, 0x1000, -1);
    const down = await fm.half(TLEV_HW);
    await loadPanelProject(runtime);
    await ui.settle(500);
    await fm.settled();
    const loaded = await fm.half(TLEV_HW);
    const c1 = await fm.capture('note-c1', () => fm.note(48, 300, 600));
    const c = await fm.capture('note-c', () => fm.note(48, 300, 600));
    report.load = { down, loaded, first: noteDiff(t, c1, 12_000, 0.1), diff: noteDiff(t, c, 12_000, 0.1) };
    record(artifacts, 'report', report);
    expect(down, 'T.LEV turned down before the load').toBeLessThan(tlev);
    expect(loaded, 'the load gives back T.LEV').toBe(tlev);
    expect(noteDiff(t, c, 12_000, 0.1), 'the same note after the load').toBeLessThan(1e-3);
    await session.expectNoFault('FM DRUM');
  },
  { dsp: 'sharc', devices: ['dt2'], patchSet: 'devtest' },
);
