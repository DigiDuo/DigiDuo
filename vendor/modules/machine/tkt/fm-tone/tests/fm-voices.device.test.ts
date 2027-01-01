import { expect } from 'vitest';
import { liveArtifacts, record } from '@digi/regression/runtime/artifacts.ts';
import { memory } from '@digi/regression/runtime/memory.ts';
import { sendMidi } from '@digi/regression/runtime/midi.ts';
import { panelKeys } from '@digi/regression/runtime/flows/panel-keys.ts';
import { runtimeTests } from '@digi/regression/runtime/ready.ts';
import { setup } from './fm-device.ts';

/**
 * Polyphony on the Digitakt II (finding 186 section 3), what only the emulated firmware and DSP show: core/voice-pool's VOICES 16 on track 1 with the stock
 * machine and then with FM TONE, 1 to 16 notes held: the ColdFire's and the DSP's load (`status.load`), the instructions of vector 191 per block and of the
 * stock LFO pass with the machines service's block pass behind it (PC probes with their instruction counts), and the DSP's block handler cycles of the
 * note-on burst against the block (666,667). It asserts what the FM machine adds: the block pass, and the note-on burst inside the DSP block.
 */
const REC = 0x8000488c; // the DSP's reply record copy: word 0, the cycles of its last block handler
const BLOCK_CYCLES = 1e9 / 1500;
/** Vector 191 (finding 184 section 1): its entry, its rte, the call of the LFO pass (the service's hook) and the instruction after it. */
const V191 = 0x4002dd0c;
const V191_RTE = 0x4002f3a2;
const LFO_CALL = 0x4002e91c;
const LFO_BACK = 0x4002e922;
/** The end of the frame build, where core/voice-pool's `vp_frame` runs (`cf.voice.site.frame_end`, 6 bytes), and the instruction after it. */
const FRAME_END = 0x4002f162;
const FRAME_BACK = 0x4002f168;

interface Stage {
  cf?: number;
  dsp?: number;
  isr?: number;
  pass?: number;
  pool?: number;
  rest?: number;
  burstCycles?: number;
  error?: string;
}

runtimeTests(
  'polyphony: sixteen voices of the stock machine and of FM TONE, the load of both processors, vector 191 and the block pass',
  async (runtime) => {
    const { session } = runtime;
    const artifacts = liveArtifacts(session, 'fm-voices');
    const ui = panelKeys(runtime);
    const fm = await setup(runtime, artifacts);
    const c = session.client;
    /** Mean instructions between each probe hit of `from` and the next hit of `to` (the last 64 of each). */
    const span = (hits: Map<string, number[]>, from: string, to: string) => {
      const a = hits.get(from) ?? [];
      const b = hits.get(to) ?? [];
      const d = a.map((x) => b.find((y) => y > x)).flatMap((y, i) => (y === undefined ? [] : [y - a[i]!]));
      return d.length ? Math.round(d.reduce((s, x) => s + x, 0) / d.length) : undefined;
    };
    /** One stage: probes armed, a load window of at least one emulated second (two status reads around it), the probes read. */
    const measure = async (why: string): Promise<Stage> => {
      await c.pcProbeClear();
      await c.pcProbeSet({
        keep: 64,
        probes: [
          { pc: V191, label: 'entry' },
          { pc: V191_RTE, label: 'rte' },
          { pc: LFO_CALL, label: 'lfo' },
          { pc: LFO_BACK, label: 'back' },
          { pc: FRAME_END, label: 'frame' },
          { pc: FRAME_BACK, label: 'framed' },
        ],
      });
      await c.status();
      await ui.settle(1200, why);
      const s = (await c.status()) as unknown as { load: { cf: { model_pct: number }; dsp: { model_pct: number } | null } };
      const hits = new Map((await c.pcProbeReport()).probes.map((p) => [p.label, p.hits.map((h) => h.icount)]));
      await c.pcProbeClear();
      return { cf: s.load?.cf.model_pct, dsp: s.load?.dsp?.model_pct ?? undefined, isr: span(hits, 'entry', 'rte'), pass: span(hits, 'lfo', 'back'), pool: span(hits, 'frame', 'framed'), rest: span(hits, 'back', 'frame') };
    };
    const held = async (n: number): Promise<Stage> => {
      const notes = Array.from({ length: n }, (_, i) => 36 + 3 * i);
      try {
        const cycles: number[] = [];
        for (let i = 0; i < notes.length; i += 4) await sendMidi(runtime, notes.slice(i, i + 4).flatMap((k) => [0x90, k, 100]));
        for (let i = 0; i < 30; i++) {
          cycles.push(await memory(session).cf(REC));
          await ui.settle(3, 'the next blocks');
        }
        const l = await measure(`${n} notes held`);
        for (let i = 0; i < notes.length; i += 4) await sendMidi(runtime, notes.slice(i, i + 4).flatMap((k) => [0x80, k, 0]));
        await ui.settle(1500, 'the release');
        return { ...l, burstCycles: Math.max(...cycles) };
      } catch (e) {
        return { error: String(e).slice(0, 200) };
      }
    };
    const report: Record<string, Stage> = {};
    const save = () => record(artifacts, 'report', report);
    await fm.voices([16, ...Array(15).fill(0xff)]);
    report.stock = await measure('the stock machine on track 1');
    for (const n of [1, 8, 16]) {
      report[`stock${n}`] = await held(n);
      save();
      if (report[`stock${n}`]!.error) break;
    }
    if (!report.stock16?.error) {
      await fm.machine('tkt/fm-tone', 'fm_tone');
      report.fm = await measure('FM TONE idle');
      for (const n of [1, 4, 8, 12, 16]) {
        report[`fm${n}`] = await held(n);
        save();
        if (report[`fm${n}`]!.error) break;
      }
    }
    save();
    console.info(JSON.stringify(report));
    expect(report.fm?.pass, 'the block pass of an FM track').toBeDefined();
    expect(report.fm8?.burstCycles, 'the note-on burst of eight voices fits the DSP block').toBeLessThan(BLOCK_CYCLES);
    expect(report.fm16?.error, `sixteen FM TONE voices (${JSON.stringify(report)})`).toBeUndefined();
    expect(report.fm16?.burstCycles, 'the note-on burst of sixteen voices fits the DSP block').toBeLessThan(BLOCK_CYCLES);
    await session.expectNoFault('sixteen voices');
  },
  { dsp: 'sharc', devices: ['dt2'], patchSet: 'devtest' },
);
