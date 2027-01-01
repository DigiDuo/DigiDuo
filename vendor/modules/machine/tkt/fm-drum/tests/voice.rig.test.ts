// tkt/fm-drum on the SHARC-only rig: the voice through the adapter (src/dsp/fm_drum.s, the lifted DN2 code relocated into the module's
// L2 placement, core/dsp-voice around it) gives the same output words, bit for bit, as the Digitone II 1.12 image's own functions run in
// place on the Python SHARC core (tools/dsplift/drum_ref.py): the DN2 unpack, init with the boot noise seeds, setup, trigger, engine and
// voice gain, where the DN2 voice leaves the machine for its chain (finding 178). Every algorithm, the parameter rows at their DN2 minimum,
// maximum and in between, noise with N.RST on and off, the 32 transients from the module's sample pool (played to their end), notes 0 to
// 127 with fractions, retriggers, parameter changes mid-note, the default sound of an unwritten block, a pool without the transient file,
// hostile register contexts, three voices of three tracks in turn, and the unpack over the whole range of every slot.
// Needs the user's DN2 image (out/dsplift/fm-drum.dko.json and fm-drum.transients.bin, `uv run python -m tools.dsplift.lift fm-drum`):
// skipped without it.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MachineRig, OUT, PyRandom, ROOT, machineSpec, nw, publish } from '@digi/sharc-rig-kit';

const MODULE = 'tkt/fm-drum';
const spec = machineSpec(MODULE, 'dt2');
const PCM = path.join(ROOT, 'out/dsplift/fm-drum.transients.bin');

// fm_drum_params.inc and the state layout of src/dsp/fm_drum.s
// the track's DSP block of core/dsp-link (sdk/dsp/contract/dk_ext_param.inc), as the machines service fills it on the device
const PB_BYTES = 96;
const PB_W_LIVE = 23;
const PB_W_TYPE = 21; // the machine type whose DSP map fills the block: the dispatch computes no parameter words for it
const REC_NOTE = 0xb6;
const SLOTS = 30;
// the transients in the rig's DDR, published as pool entry 0 (mono PCM16, 165,600 frames)
const PCM_AT = 0x80600000;
const PCM_FRAMES = 165_600;

/** FM DRUM rows of the DN2 1.12 (finding 165): slot, raw min, raw max. ALGO 0..6, TRAN 0..124, N.RST and N.RM switches. */
const TOP: Record<number, number> = { 29: 0x600, 42: 0x7c00, 51: 0x100, 52: 0x100 };
const ROWS: [number, number, number][] = Array.from({ length: SLOTS }, (_, k) => [25 + k, 0, TOP[25 + k] ?? 0x7f00]);
const ALGO = 29 - 25;
const TRAN = 42 - 25;
const TLEV = 47 - 25;
const NLEV = 46 - 25;
const NRST = 51 - 25;

interface Block {
  params: number[] | null;
  note: number;
  vel: number;
  trig: boolean;
}

/** 30 slot halfwords: each row at its minimum, maximum or a random value (whole steps half of the time), ALGO fixed. */
function draw(rng: PyRandom, algo: number, extreme: number): number[] {
  const hw = Array.from<number>({ length: SLOTS }).fill(0);
  for (const [slot, lo, hi] of ROWS) {
    const pick = rng.random();
    let v: number;
    if (pick < extreme / 2) v = lo;
    else if (pick < extreme) v = hi;
    else {
      v = lo + Math.floor(rng.random() * (hi - lo + 1));
      if (hi <= 0x100 || rng.random() < 0.5) v = Math.min(hi, (v >> 8) << 8);
    }
    hw[slot - 25] = v;
  }
  hw[ALGO] = algo << 8;
  return hw;
}

interface Case {
  name: string;
  track: number;
  start?: number;
  blocks: Block[];
  hostile: boolean;
}

function cases(): Case[] {
  const rng = new PyRandom(178);
  const out: Case[] = [];
  const notes = [24, 60.5, 96, 127, 0, 36.25, 69, 108];
  for (let algo = 0; algo < 7; algo++)
    for (const extreme of [0.2, 0.9]) {
      const a = draw(rng, algo, extreme);
      const b = draw(rng, algo, extreme);
      // noise and the transient audible in most cases; N.RST on in one of two
      for (const p of [a, b]) {
        p[NLEV] = Math.max(p[NLEV]!, 0x3000);
        p[TLEV] = Math.max(p[TLEV]!, 0x3000);
        p[NRST] = (algo + out.length) % 2 ? 0x100 : 0;
      }
      const note = Math.round(notes[(algo + (extreme > 0.5 ? 3 : 0)) % notes.length]! * 256);
      out.push({
        name: `algo ${algo + 1} ${extreme > 0.5 ? 'extremes' : 'ranges'}`,
        track: algo % 4,
        hostile: out.length % 2 === 1,
        // trig at 0, the parameters change at 5, a retrigger at 7
        blocks: Array.from({ length: 12 }, (_, k) => ({
          params: k < 5 ? a : b,
          note,
          vel: 1 + ((k * 37) % 127),
          trig: k === 0 || k === 7,
        })),
      });
    }
  // an unwritten block: the DN2 default sound of the voice init
  out.push({
    name: 'default sound',
    track: 5,
    hostile: false,
    blocks: Array.from({ length: 8 }, (_, k) => ({ params: null, note: 60 << 8, vel: 100, trig: k === 0 })),
  });
  return out;
}

/** Transient pairs played to their end and past it (a 7,200-sample stream takes 225 blocks). */
function longCases(): Case[] {
  const rng = new PyRandom(1780);
  return [30, 10, 31].map((t, j) => {
    const p = draw(rng, j * 3, 0.3);
    p[TRAN] = t << 10;
    p[TLEV] = 0x6000;
    p[NRST] = 0x100;
    return {
      name: `transients ${t}/${Math.min(t + 1, 31)}`,
      track: 6 + j,
      hostile: j === 1,
      blocks: Array.from({ length: 230 }, (_, k) => ({ params: p, note: (48 + 12 * j) << 8, vel: 127, trig: k === 0 })),
    };
  });
}

const bits = (rows: (number | null)[]): number[] => rows.map((w) => (w ?? -1) >>> 0);

interface RefIn {
  voices?: Record<string, { track: number; blocks: Block[] }>;
  unpack?: { mul: number[]; add: number[]; count: number };
}
interface RefOut {
  voices: Record<string, number[][]>;
  unpack?: number[][];
  instructions: Record<string, number[]>;
}

function reference(input: RefIn): RefOut {
  const dir = mkdtempSync(path.join(tmpdir(), 'fm-drum-ref-'));
  try {
    const i = path.join(dir, 'in.json');
    const o = path.join(dir, 'out.json');
    writeFileSync(i, JSON.stringify(input));
    execFileSync('uv', ['run', 'python', '-m', 'tools.dsplift.drum_ref', i, o], {
      cwd: ROOT,
      stdio: 'pipe',
      maxBuffer: 1 << 26,
    });
    return JSON.parse(readFileSync(o, 'utf8')) as RefOut;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The transient file in the rig's DDR and its pool record at entry 0 (what the runtime publishes once the file is loaded). */
function loadPool(rig: MachineRig): void {
  const pcm = readFileSync(PCM);
  for (let k = 0; k < pcm.length; k += 4) rig.poke(0x10000000 + (PCM_AT - 0x80000000 + k) / 4, pcm.readUInt32LE(k));
  publish(
    (a, w) => rig.poke(a, w),
    nw(rig.built.data._fm_drum_sample_rec!),
    0,
    PCM_FRAMES,
    48000,
    1,
    7,
    0x10000000 + (PCM_AT - 0x80000000) / 4,
  );
}

const generations = new Map<number, { key: string; gen: number }>();

/** Write track `track`'s parameter block (halfwords, generation). */
function writeBlock(rig: MachineRig, track: number, params: number[] | null): void {
  const at = nw(rig.built.data._dk_ext_param! + PB_BYTES * track);
  if (params === null) {
    rig.poke(at + PB_W_LIVE, 0);
    return;
  }
  for (let j = 0; j < SLOTS / 2; j++) rig.poke(at + j, ((params[2 * j]! & 0xffff) | ((params[2 * j + 1]! & 0xffff) << 16)) >>> 0);
  rig.poke(at + PB_W_TYPE, rig.spec.machineType);
  const key = params.join(',');
  if (generations.get(track)?.key !== key) generations.set(track, { key, gen: (generations.get(track)?.gen ?? 0) + 1 });
  rig.poke(at + PB_W_LIVE, generations.get(track)!.gen);
}

interface Played {
  out: number[][];
  module: number[];
  total: number[];
}

/** Play the voices block by block, in turn: each voice's block k after every voice's block k - 1. */
async function play(rig: MachineRig, voices: Case[], fresh = true): Promise<Record<string, Played>> {
  const res: Record<string, Played> = Object.fromEntries(voices.map((c) => [c.name, { out: [], module: [], total: [] }]));
  const [lo, hi] = [rig.built.moduleCode[0]![0], rig.built.moduleCode.at(-1)![1]];
  const n = Math.max(...voices.map((c) => (c.start ?? 0) + c.blocks.length));
  if (fresh) for (const c of voices) rig.select(c.track);
  for (let g = 0; g < n; g++)
    for (const c of voices) {
      const k = g - (c.start ?? 0);
      const b = c.blocks[k];
      if (!b) continue;
      rig.use(c.track);
      writeBlock(rig, c.track, b.params);
      rig.setNote(b.note / 256, b.vel);
      if (b.trig) rig.trigger();
      const state = rig.built.state + rig.built.stride * c.track;
      const blk = await rig.block(c.hostile ? undefined : 'friendly', [
        [OUT + 0x80 * rig.voice, 32],
        [state + 4 * REC_NOTE, 1],
      ]);
      const where = `${c.name} block ${k}`;
      expect(blk.returned, `${where}: returned (${blk.halt} at ${blk.finalPc})`).toBe(true);
      expect(blk.contextBad, `${where}: context registers`).toEqual([]);
      expect(blk.faults, `${where}: guard faults`).toBe(0);
      expect(blk.extra[1]![0], `${where}: the record's note`).toBe(b.note >>> 0);
      expect(blk.foreign.join('; '), `${where}: stores outside the module's memory`).toBe('');
      res[c.name]!.out.push(bits(blk.extra[0]!));
      res[c.name]!.module.push(blk.profile.reduce((s, [pc, cnt]) => (pc >= lo && pc < hi ? s + cnt : s), 0));
      res[c.name]!.total.push(blk.instructions);
    }
  return res;
}

function compare(name: string, got: number[][], want: number[][]): void {
  expect(got.length, name).toBe(want.length);
  for (let k = 0; k < want.length; k++)
    for (let i = 0; i < 32; i++)
      if (got[k]![i] !== want[k]![i])
        expect.fail(
          `${name}: block ${k} sample ${i}: module 0x${got[k]![i]!.toString(16)}, DN2 0x${want[k]![i]!.toString(16)}`,
        );
}

const stats = (xs: number[]): string =>
  `mean ${Math.round(xs.reduce((a, b) => a + b, 0) / xs.length)}, max ${Math.max(...xs)}`;

/** The cases of a track play one after the other on its voice, which keeps its record across notes as the DN2's does. */
function byTrack(all: Case[]): Record<string, { track: number; blocks: Block[] }> {
  const out: Record<string, { track: number; blocks: Block[] }> = {};
  for (const c of all) (out[`track ${c.track}`] ??= { track: c.track, blocks: [] }).blocks.push(...c.blocks);
  return out;
}

function slice(all: Case[], ref: RefOut): Record<string, number[][]> {
  const want: Record<string, number[][]> = {};
  const used: Record<string, number> = {};
  for (const c of all) {
    const t = `track ${c.track}`;
    want[c.name] = ref.voices[t]!.slice(used[t] ?? 0, (used[t] = (used[t] ?? 0) + c.blocks.length));
  }
  return want;
}

describe.skipIf(spec === null || !existsSync(PCM))(`${MODULE}: the DN2 FM DRUM voice, bit for bit`, () => {
  it('every algorithm, ranges and extremes, noise, retrigger, mid-note changes, the transients to their end, hostile contexts', async () => {
    const all = [...cases(), ...longCases()];
    const want = slice(all, reference({ voices: byTrack(all) }));
    const rig = await MachineRig.open(spec!, { profile: true, recordStores: true });
    const steady: number[] = [];
    const trig: number[] = [];
    const total: number[] = [];
    try {
      loadPool(rig);
      for (const c of all) rig.select(c.track);
      for (const c of all) {
        const got = await play(rig, [c], false);
        compare(c.name, got[c.name]!.out, want[c.name]!);
        c.blocks.forEach((b, k) => (b.trig ? trig : steady).push(got[c.name]!.module[k]!));
        total.push(...got[c.name]!.total);
      }
    } finally {
      await rig.close();
    }
    const blocks = all.reduce((n, c) => n + c.blocks.length, 0);
    console.log(
      `${all.length} cases, ${blocks} blocks, ${32 * blocks} output words bit-exact; module instructions per block: ` +
        `steady ${stats(steady)}; note-on ${stats(trig)}; with the DT2 voice adapter ${stats(total)}`,
    );
  }, 1_800_000);

  it('without the transient file the voice plays and the transients are silent: a sound without transient level is unchanged', async () => {
    const rng = new PyRandom(1781);
    const p = draw(rng, 2, 0.3);
    p[TLEV] = 0;
    p[NRST] = 0x100;
    const c: Case = {
      name: 'no pool',
      track: 9,
      hostile: false,
      blocks: Array.from({ length: 10 }, (_, k) => ({ params: p, note: 50 << 8, vel: 90, trig: k === 0 || k === 6 })),
    };
    const want = reference({ voices: { [c.name]: { track: c.track, blocks: c.blocks } } }).voices[c.name]!;
    const rig = await MachineRig.open(spec!, { profile: true, recordStores: true });
    try {
      compare(c.name, (await play(rig, [c]))[c.name]!.out, want);
    } finally {
      await rig.close();
    }
  }, 600_000);

  it('three voices of three tracks, rendered in turn, each equal to its own DN2 voice', async () => {
    const rng = new PyRandom(1782);
    const voices: Case[] = [0, 1, 2].map((v) => {
      const p = draw(rng, [6, 1, 4][v]!, 0.3);
      p[NRST] = 0x100;
      return {
        name: `voice ${v}`,
        track: [3, 8, 15][v]!,
        hostile: v === 1,
        start: 2 * v,
        blocks: Array.from({ length: 14 }, (_, k) => ({
          params: p,
          note: [48, 64, 79][v]! << 8,
          vel: 100,
          trig: k === 0 || (v === 0 && k === 9),
        })),
      };
    });
    const want = reference({ voices: Object.fromEntries(voices.map((c) => [c.name, { track: c.track, blocks: c.blocks }])) });
    const rig = await MachineRig.open(spec!, { profile: true, recordStores: true });
    try {
      loadPool(rig);
      const got = await play(rig, voices);
      for (const c of voices) compare(c.name, got[c.name]!.out, want.voices[c.name]!);
    } finally {
      await rig.close();
    }
  }, 600_000);

  it('the unpack: p[] equals the DN2 unpack for every value -0x8000 .. 0x7fff of every slot', async () => {
    // set i gives slot k the value (i * mul[k] + add[k]) & 0xffff: an odd multiplier walks all 65,536 values in 65,536 sets
    const rng = new PyRandom(1783);
    const mul = Array.from({ length: SLOTS }, () => 2 * Math.floor(rng.random() * 0x8000) + 1);
    const add = Array.from({ length: SLOTS }, () => Math.floor(rng.random() * 0x10000));
    const count = 0x10000;
    const want = reference({ unpack: { mul, add, count } }).unpack!;
    const rig = await MachineRig.open(spec!);
    const track = 11;
    const p = rig.built.data._fmd_p! + 128 * track;
    try {
      rig.select(track);
      for (let i = 0; i < count; i++) {
        const hw = mul.map((m, k) => (Math.imul(i, m) + add[k]!) & 0xffff);
        const at = nw(rig.built.data._dk_ext_param! + PB_BYTES * track);
        for (let j = 0; j < SLOTS / 2; j++) rig.poke(at + j, (hw[2 * j]! | (hw[2 * j + 1]! << 16)) >>> 0);
        rig.poke(at + PB_W_TYPE, rig.spec.machineType);
        rig.poke(at + PB_W_LIVE, (i % 0xffff) + 1);
        rig.trigger(); // a note in every block: the voice adapter ends a silent voice, and the trigger leaves p[] alone
        const blk = await rig.block('friendly', [[p, 32]]);
        expect(blk.returned).toBe(true);
        // p[3] and p[21]: no DN2 routine reads them (finding 178); the DN2 leaves p[3] and stores a frame word of its caller in p[21]
        for (let k = 0; k < 32; k++)
          if (k !== 3 && k !== 21 && blk.extra[0]![k] !== want[i]![k])
            expect.fail(`set ${i} p[${k}] (${hw.map((h) => h.toString(16)).join(' ')}): module ${blk.extra[0]![k]}, DN2 ${want[i]![k]}`);
      }
    } finally {
      await rig.close();
    }
  }, 1_800_000);
});
