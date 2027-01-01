// tkt/fm-tone on the SHARC-only rig: the voice through the adapter (src/dsp/fm_tone.s, the lifted DN2 code relocated into the module's
// L2 placement, core/dsp-voice around it) gives the same output words, bit for bit, as the Digitone II 1.12 image's own functions run in
// place on the Python SHARC core (tools/dsplift/voice_ref.py): the DN2 unpack, trigger, setup, engine, decimator and voice gain, where the
// DN2 voice leaves the machine for its filter and amp (finding 176). Every algorithm, the parameter rows at their DN2 minimum, maximum
// and in between (HARM and DTUN between steps too), notes 0 to 127, three tempos, trig and release, a retrigger, a change of the
// parameters mid-note, the default sound of an unwritten block, hostile register contexts, and three voices of three tracks in turn.
// Needs the user's DN2 image (out/dsplift/fm-tone.dko.json, `uv run python -m tools.dsplift.lift fm-tone`): skipped without it.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MachineRig, OUT, PyRandom, ROOT, budget, machineSpec, nw } from '@digi/sharc-rig-kit';

const MODULE = 'tkt/fm-tone';
const spec = machineSpec(MODULE, 'dt2');

// fm_tone_params.inc and the state layout of src/dsp/fm_tone.s
// the track's DSP block of core/dsp-link (sdk/dsp/contract/dk_ext_param.inc), as the machines service fills it on the device
const PB_BYTES = 96;
const PB_W_BPM = 22;
const PB_W_LIVE = 23;
const PB_W_TYPE = 21; // the machine type whose DSP map fills the block: the dispatch computes no parameter words for it
const ST_GATE = 0x130;
const REC_NOTE = 0x8a;

/** FM TONE rows of the DN2 1.12 (finding 163): slot, raw min, raw max. */
const ROWS: [number, number, number][] = [
  [25, 0, 0x700],
  [26, 0, 0x1200],
  [27, 0, 0x2300],
  [28, 0, 720],
  [29, 0x2500, 0x5900],
  [30, 0, 0x7f00],
  [31, 0, 0x7f00],
  [32, 0, 0x7f00],
  [33, 0, 0x400],
  ...[35, 36, 37, 38, 39, 40, 41, 42, 43, 46].map((s): [number, number, number] => [s, 0, 0x7f00]),
  ...[44, 45, 47, 48].map((s): [number, number, number] => [s, 0, 0x100]),
  ...[50, 51, 52, 53, 54, 55, 56, 57, 62, 63, 64].map((s): [number, number, number] => [s, 0, 0x7f00]),
  ...[58, 59, 60, 61].map((s): [number, number, number] => [s, 0, 0x7ffe]),
];
const STEPPED = new Set([25, 26, 27, 33, 44, 45, 47, 48]); // whole steps on the DN2 (unit * 256 or a switch)

interface Block {
  params: number[] | null;
  bpm: number;
  note: number;
  trig: boolean;
  release: boolean;
  /** an idle block: the DN2 renders the voice (the reference does), the DT2 dispatch does not (the rig skips the call, the block count moves on) */
  idle?: boolean;
}

/** 41 slot halfwords: each row at its minimum, maximum or a random value (a whole step for the stepped rows), ALGO fixed. */
function draw(rng: PyRandom, algo: number, extreme: number): number[] {
  const hw = Array.from<number>({ length: 41 }).fill(0);
  for (const [slot, lo, hi] of ROWS) {
    const pick = rng.random();
    let v: number;
    if (pick < extreme / 2) v = lo;
    else if (pick < extreme) v = hi;
    else {
      v = lo + Math.floor(rng.random() * (hi - lo + 1));
      if (STEPPED.has(slot)) v = Math.min(hi, (v >> 8) << 8);
    }
    hw[slot - 25] = v;
  }
  hw[0] = algo << 8;
  return hw;
}

interface Case {
  name: string;
  track: number;
  /** the global block of the case's first block (voices in turn) */
  start?: number;
  blocks: Block[];
  hostile: boolean;
}

function cases(): Case[] {
  const rng = new PyRandom(176);
  const out: Case[] = [];
  const notes = [24, 60, 96, 127, 0, 36, 69, 108];
  const tempos = [120, 90, 174.5];
  for (let algo = 0; algo < 8; algo++)
    for (const extreme of [0.2, 0.9]) {
      const a = draw(rng, algo, extreme);
      const b = draw(rng, algo, extreme);
      const note = notes[(algo + (extreme > 0.5 ? 3 : 0)) % notes.length]! << 8;
      const bpm = tempos[(algo + out.length) % tempos.length]!;
      out.push({
        name: `algo ${algo + 1} ${extreme > 0.5 ? 'extremes' : 'ranges'}`,
        track: algo % 4,
        hostile: out.length % 2 === 1,
        // trig at 0, the parameters change at 5, a retrigger at 7 (extremes) and the release at 9
        blocks: Array.from({ length: 12 }, (_, k) => ({
          params: k < 5 ? a : b,
          bpm,
          note,
          trig: k === 0 || (extreme > 0.5 && k === 7),
          release: k === 9,
        })),
      });
    }
  // an unwritten block: the DN2 default sound of the voice init, at the default tempo
  out.push({
    name: 'default sound',
    track: 5,
    hostile: false,
    blocks: Array.from({ length: 10 }, (_, k) => ({ params: null, bpm: 0, note: 60 << 8, trig: k === 0, release: k === 7 })),
  });
  return out;
}

const bits = (rows: (number | null)[]): number[] => rows.map((w) => (w ?? -1) >>> 0);

function reference(voices: Record<string, Block[]>, mixReset = true): Record<string, number[][]> {
  const dir = mkdtempSync(path.join(tmpdir(), 'fm-tone-ref-'));
  try {
    const input = path.join(dir, 'in.json');
    const output = path.join(dir, 'out.json');
    writeFileSync(input, JSON.stringify({ voices, mix_reset: mixReset }));
    execFileSync('uv', ['run', 'python', '-m', 'tools.dsplift.voice_ref', input, output], { cwd: ROOT, stdio: 'pipe' });
    return JSON.parse(readFileSync(output, 'utf8')) as Record<string, number[][]>;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const generations = new Map<number, { key: string; gen: number }>();
/** Per track, the blocks so far: core/dsp-voice's block count (`_dv_diag` word 0) as each block of the track sees it, so that a track's
 * blocks are consecutive whatever the other cases play in between (the reference plays each track's cases as one voice). */
const beats = new Map<number, number>();

/** Write track `track`'s parameter block (halfwords, tempo, generation). */
function writeBlock(rig: MachineRig, track: number, b: Block): void {
  const base = rig.built.data._dk_ext_param!;
  const at = nw(base + PB_BYTES * track);
  if (b.params === null) {
    rig.poke(at + PB_W_LIVE, 0);
    return;
  }
  for (let j = 0; j < 21; j++) rig.poke(at + j, ((b.params[2 * j] ?? 0) & 0xffff) | (((b.params[2 * j + 1] ?? 0) & 0xffff) << 16));
  rig.poke(at + PB_W_TYPE, rig.spec.machineType);
  rig.poke(at + PB_W_BPM, new Uint32Array(new Float32Array([b.bpm]).buffer)[0]!);
  // the generation: a new one for every new set of halfwords, as the writer counts them
  const key = b.params.join(',');
  if (generations.get(track)?.key !== key) generations.set(track, { key, gen: (generations.get(track)?.gen ?? 0) + 1 });
  rig.poke(at + PB_W_LIVE, generations.get(track)!.gen);
}

interface Played {
  out: number[][];
  instructions: number[];
  /** the whole call per block (the DT2 voice adapter included) and its class: a note-on block, a block whose parameter set is new
   * to the track (the voice unpacks), or a steady block */
  calls: { n: number; kind: 'note-on' | 'unpack' | 'steady' }[];
  /** the four operators' u24 phases after each block (record words 5 + 0x21 k) */
  phases: number[][];
}

/** Play the voices block by block, in turn: each voice's block k after every voice's block k - 1. */
async function play(rig: MachineRig, voices: Case[], fresh = true): Promise<Record<string, Played>> {
  const res: Record<string, Played> = Object.fromEntries(voices.map((c) => [c.name, { out: [], instructions: [], calls: [], phases: [] }]));
  const [lo, hi] = [rig.built.moduleCode[0]![0], rig.built.moduleCode.at(-1)![1]];
  const n = Math.max(...voices.map((c) => (c.start ?? 0) + c.blocks.length));
  const gate: Record<string, number> = {};
  if (fresh) for (const c of voices) rig.select(c.track);
  for (let g = 0; g < n; g++)
    for (const c of voices) {
      const k = g - (c.start ?? 0);
      const b = c.blocks[k];
      if (!b) continue;
      const beat = (beats.get(c.track) ?? 0) + 1;
      beats.set(c.track, beat);
      if (b.idle) continue;
      rig.use(c.track);
      // voice 0 adds one to the count in its call (core/dsp-voice's heartbeat): every voice reads beat + 1 or beat, one rule per track
      rig.poke(nw(rig.built.data._dv_diag!), beat);
      const gen = generations.get(c.track)?.gen;
      writeBlock(rig, c.track, b);
      const unpack = b.params !== null && generations.get(c.track)?.gen !== gen;
      rig.setNote(b.note >> 8, 100);
      if (b.trig) rig.trigger();
      if (b.release) rig.release();
      const state = rig.built.state + rig.built.stride * c.track;
      const blk = await rig.block(c.hostile ? undefined : 'friendly', [
        [OUT + 0x80 * rig.voice, 32],
        [state + 4 * REC_NOTE, 1],
        [state + 4 * ST_GATE, 1],
        ...[0, 1, 2, 3].map((op): [number, number] => [state + 4 * (5 + 0x21 * op), 1]),
      ]);
      const where = `${c.name} block ${k}`;
      expect(blk.returned, `${where}: returned (${blk.halt} at ${blk.finalPc})`).toBe(true);
      expect(blk.contextBad, `${where}: context registers`).toEqual([]);
      expect(blk.faults, `${where}: guard faults`).toBe(0);
      expect(blk.extra[1]![0], `${where}: the record's note`).toBe(b.note >>> 0);
      expect(blk.foreign.join('; '), `${where}: stores outside the module's memory`).toBe('');
      // the gate: 1 from the note-on, 0 from the release block on, where the adapter sets the release byte
      gate[c.name] = b.trig ? 1 : b.release ? 0 : (gate[c.name] ?? 0);
      expect(blk.extra[2]![0], `${where}: the gate`).toBe(gate[c.name]);
      res[c.name]!.out.push(bits(blk.extra[0]!));
      res[c.name]!.phases.push(blk.extra.slice(3, 7).map((x) => x[0]! >>> 0));
      res[c.name]!.instructions.push(blk.profile.reduce((s, [pc, cnt]) => (pc >= lo && pc < hi ? s + cnt : s), 0));
      res[c.name]!.calls.push({ n: blk.instructions, kind: b.trig ? 'note-on' : unpack ? 'unpack' : 'steady' });
    }
  return res;
}

/** The reference's blocks without the idle ones (the rig does not render them). */
const rendered = (blocks: Block[], out: number[][]): number[][] => out.filter((_, k) => !blocks[k]!.idle);

function compare(name: string, got: number[][], want: number[][]): void {
  expect(got.length, name).toBe(want.length);
  for (let k = 0; k < want.length; k++)
    for (let i = 0; i < 32; i++)
      if (got[k]![i] !== want[k]![i])
        expect.fail(
          `${name}: block ${k} sample ${i}: module 0x${got[k]![i]!.toString(16)}, DN2 0x${want[k]![i]!.toString(16)}`,
        );
}

describe.skipIf(spec === null)(`${MODULE}: the DN2 FM TONE voice, bit for bit`, () => {
  it('every algorithm, the parameter ranges and extremes, trig, retrigger, release, mid-note changes, hostile contexts', async () => {
    const all = cases();
    // the cases of a track play one after the other on its voice, which keeps its record across notes as the DN2's does: the
    // reference plays them as one voice too
    const byTrack: Record<string, Block[]> = {};
    for (const c of all) (byTrack[`track ${c.track}`] ??= []).push(...c.blocks);
    const ref = reference(byTrack);
    const want: Record<string, number[][]> = {};
    const used: Record<string, number> = {};
    for (const c of all) {
      const t = `track ${c.track}`;
      want[c.name] = ref[t]!.slice(used[t] ?? 0, (used[t] = (used[t] ?? 0) + c.blocks.length));
    }
    const rig = await MachineRig.open(spec!, { profile: true, recordStores: true });
    const costs: number[] = [];
    const calls: Played['calls'] = [];
    const unwritten: Played['calls'] = [];
    try {
      for (const c of all) rig.select(c.track);
      for (const c of all) {
        const got = await play(rig, [c], false);
        compare(c.name, got[c.name]!.out, want[c.name]!);
        costs.push(...got[c.name]!.instructions);
        if (c.name === 'default sound') unwritten.push(...got[c.name]!.calls);
        else calls.push(...got[c.name]!.calls);
      }
    } finally {
      await rig.close();
    }
    const words = all.reduce((n, c) => n + 32 * c.blocks.length, 0);
    const of = (kind: string): number[] => calls.filter((x) => x.kind === kind).map((x) => x.n);
    const stat = (v: number[]): string => `max ${Math.max(...v)}, mean ${Math.round(v.reduce((a, b) => a + b, 0) / v.length)}`;
    console.log(
      `${all.length} cases, ${words} output words bit-exact; module instructions per block: ${stat(costs)}; ` +
        `with the voice adapter: steady ${stat(of('steady'))}, unpack ${stat(of('unpack'))}, note-on ${stat(of('note-on'))}`,
    );
    // D13 (finding 176 section 6): a block that unpacks a new parameter set stays inside the per-voice budget, as a steady one
    // An unwritten block (generation 0, no machine type in word 21) exists on the device only before the machines service's first block
    // pass for the track; for it the dispatch computes the six parameter words a FM voice never reads (finding 184 section 4), which
    // the written blocks skip. Held to the budget since the adapter's own path was shortened (finding 187 section 6); the note-on block, a
    // one-off as on the DN2, is reported.
    const voiceBlock = budget('dt2').voiceBlock;
    expect(Math.max(...of('unpack')), 'unpack block, budget per voice').toBeLessThanOrEqual(voiceBlock);
    expect(Math.max(...of('steady')), 'steady block, budget per voice').toBeLessThanOrEqual(voiceBlock);
    const unwrittenSteady = unwritten.filter((x) => x.kind !== 'note-on').map((x) => x.n);
    console.log(`unwritten block: ${stat(unwrittenSteady)}; its note-on block ${stat(unwritten.filter((x) => x.kind === 'note-on').map((x) => x.n))}`);
    expect(Math.max(...unwrittenSteady), 'unwritten block, budget per voice').toBeLessThanOrEqual(voiceBlock);
  });

  // The DN2 runs the MIX reset `0x1c4e5c` once per note, in the note's first block (finding 181 section 4): a held note struck
  // again, note-ons in consecutive blocks and a stolen voice (a sounding note taken over by a new note with another sound, no release),
  // on one voice whose record carries over. The reference without the reset differs, so the comparison sees it.
  it('the MIX reset: a retrigger, note-ons in consecutive blocks, a stolen voice', async () => {
    const rng = new PyRandom(181);
    const a = draw(rng, 2, 0.2);
    const b = draw(rng, 5, 0.2);
    a[32 - 25] = 0x7f00; // MIX (struct word 8, the reset's source) apart in the two sounds
    b[32 - 25] = 0x1000;
    const blocks: Block[] = Array.from({ length: 20 }, (_, k) => ({
      params: k < 12 ? a : b,
      bpm: 120,
      note: (k < 12 ? 57 : 70) << 8,
      // a note at 0, struck again at 4, note-ons at 8 and 9, the voice stolen by the other sound at 12, released at 17
      trig: [0, 4, 8, 9, 12].includes(k),
      release: k === 17,
    }));
    const c: Case = { name: 'mix reset', track: 6, hostile: true, blocks };
    const want = reference({ [c.name]: blocks })[c.name]!;
    const without = reference({ [c.name]: blocks }, false)[c.name]!;
    const rig = await MachineRig.open(spec!, { profile: true, recordStores: true });
    let got: Played;
    try {
      got = (await play(rig, [c]))[c.name]!;
    } finally {
      await rig.close();
    }
    compare(c.name, got.out, want);
    // without the reset the first note ramps its X/Y gain up from 0 and the stolen voice from the other sound's MIX
    const differ = want.map((w, k) => w.some((x, i) => x !== without[k]![i]));
    expect([differ[0], differ[12]], 'blocks 0 and 12 differ without the reset').toEqual([true, true]);
    const notes = got.calls.filter((x) => x.kind === 'note-on').map((x) => x.n);
    console.log(
      `blocks that differ without the reset: ${differ.flatMap((d, k) => (d ? [k] : [])).join(', ')}; ` +
        `note-on blocks with the voice adapter: ${notes.join(', ')}`,
    );
  });

  // The DN2 renders an idle FM TONE voice every block (finding 185 section 2): its operator phases move on while no note plays. The DT2
  // dispatch renders no idle voice; the note-on advances the phases by the blocks the voice missed (finding 187). A note, its release, 37
  // blocks the DT2 does not render, then a note with PHRT OFF (no phase reset; A and B envelopes reset): equal to the DN2 voice that
  // rendered the 37 blocks.
  it('PHRT OFF after idle blocks: the phases move on as on the DN2', async () => {
    const rng = new PyRandom(187);
    const p = draw(rng, 3, 0);
    p[33 - 25] = 0; // PHRT OFF
    for (const s of [44, 45, 47, 48]) p[s - 25] = 0x100; // ATRG, ARST, BTRG, BRST on
    for (const s of [36, 40]) p[s - 25] = 0x1000; // A and B decay short: the first note is silent before the gap
    for (const s of [37, 41]) p[s - 25] = 0; // A and B end 0
    const blocks: Block[] = Array.from({ length: 64 }, (_, k) => ({
      params: p,
      bpm: 120,
      note: (k < 50 ? 57 : 64) << 8,
      trig: k === 0 || k === 50,
      release: k === 3 || k === 60,
      idle: k >= 13 && k < 50,
    }));
    const c: Case = { name: 'phrt off idle', track: 9, hostile: false, blocks };
    const ref = reference({ [c.name]: blocks }) as unknown as Record<string, number[][]> & { phases: Record<string, number[][]> };
    const want = rendered(blocks, ref[c.name]!);
    const wantPhases = rendered(blocks, ref.phases[c.name]!);
    const rig = await MachineRig.open(spec!, { profile: true, recordStores: true });
    let got: Played;
    try {
      got = (await play(rig, [c]))[c.name]!;
    } finally {
      await rig.close();
    }
    // the operator phases equal the DN2's in every rendered block, the second note's included (13 on: after the 37 idle blocks)
    expect(got.phases, 'the four operator phases, block for block').toEqual(wantPhases);
    // the output: the first note bit for bit. The second note is not: the voice's float state other than the phases (the decimator's history, the
    // envelopes' and ramps' last values) went on through 37 blocks of the released voice on the DN2 and stayed at the last rendered block on the DT2
    // (finding 187 section 4); the difference is a fraction of the difference a note from the old phases makes
    compare(c.name, got.out.slice(0, 13), want.slice(0, 13));
    const f32 = (w: number) => new Float32Array(new Uint32Array([w]).buffer)[0]!;
    const dist = (a: number[][], b: number[][]) => Math.max(...a.flatMap((r, k) => r.map((x, i) => Math.abs(f32(x) - f32(b[k]![i]!)))));
    const peakOf = Math.max(...want.slice(13).flat().map((x) => Math.abs(f32(x))));
    const without = reference({ [c.name]: blocks.filter((b) => !b.idle) })[c.name]!;
    const [first, advanced, old] = [dist(got.out.slice(13, 14), want.slice(13, 14)), dist(got.out.slice(14), want.slice(14)), dist(without.slice(14), want.slice(14))];
    expect(advanced, 'the second note with the advanced phases is far closer to the DN2 than one from the old phases').toBeLessThan(old / 10);
    console.log(
      `phrt off idle: phases equal in ${got.phases.length} blocks; second note first block max difference ${first.toExponential(2)}, later blocks ${advanced.toExponential(2)} (from the old phases ${old.toExponential(2)}, peak ${peakOf.toFixed(3)}); ` +
        `note-on blocks with the advance: ${got.calls.filter((x) => x.kind === 'note-on').map((x) => x.n).join(', ')}`,
    );
  });

  it('three voices of three tracks, rendered in turn, each equal to its own DN2 voice', async () => {
    const rng = new PyRandom(1760);
    const voices: Case[] = [0, 1, 2].map((v) => {
      const p = draw(rng, [6, 1, 4][v]!, 0.3);
      return {
        name: `voice ${v}`,
        track: [3, 8, 15][v]!,
        hostile: v === 1,
        // staggered notes: voice v starts at block 2v, and voice 0 plays a second note at block 9
        start: 2 * v,
        blocks: Array.from({ length: 14 }, (_, k) => ({
          params: p,
          bpm: 120,
          note: [48, 64, 79][v]! << 8,
          trig: k === 0 || (v === 0 && k === 9),
          release: k === 12,
        })),
      };
    });
    const want = reference(Object.fromEntries(voices.map((c) => [c.name, c.blocks])));
    const rig = await MachineRig.open(spec!, { profile: true, recordStores: true });
    try {
      const got = await play(rig, voices);
      for (const c of voices) compare(c.name, got[c.name]!.out, want[c.name]!);
    } finally {
      await rig.close();
    }
  });
});
