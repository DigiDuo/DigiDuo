/** DN2 1.12 FM TONE / FM DRUM reference matrix: expands `fmref-matrix.json` into capture cases (scenarios/fmref.md). */
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

export const RATE = 48_000;
/** One DSP frame (`status.dsp_frames`) is a block of 32 samples. */
export const BLOCK = 32;

export interface Param {
  name: string;
  slot: number;
  min: number;
  max: number;
  default: number;
  step: number;
  kind?: 'algo' | 'mode';
}
export interface Machine {
  label: string;
  type: number;
  algo: string;
  keytrack: string[];
  /** Retrigger cases: on/off switches, an optional enum row, and rows set in every mode case (FM DRUM: a noise level). */
  modes: { switches: string[]; enum?: string; set?: Record<string, number> };
  params: Param[];
  base: Record<string, number>;
  golden: string[];
}
export interface Fixed {
  slot: number;
  name: string;
  value: number;
  why: string;
}
export interface Matrix {
  capture: { seconds: number; settleMs: number; noteMs: number };
  notes: Record<string, number>;
  velocities: number[];
  probe: { note: string; velocity: number };
  retrig: { secondAtMs: number; firstMs: number; secondMs: number };
  fixed: Fixed[];
  machines: Record<string, Machine>;
}
/** A MIDI note of a case; `on`/`off` are capture-relative DSP frames (blocks of 32 samples). */
export interface Note {
  name: string;
  note: number;
  velocity: number;
  on: number;
  off: number;
}
/**
 * Storage tier of a case: `golden` keeps its PCM (mono when L = R) as the reference for the level-matched null test; `metrics`
 * keeps only the stored metrics (hash, level, spectral fingerprint; `tools/emulator/fmref_ab.py`) and its PCM is deleted.
 */
export type Tier = 'golden' | 'metrics';
/**
 * One case of the matrix. Device-neutral: the DT2 side drives the same cases (parameters by row name, raw DN2 words; notes in DSP
 * frames from the capture start) and writes the same run layout (scenarios/fmref.md "Run layout").
 */
export interface Case {
  id: string;
  tier: Tier;
  machine: string;
  type: number;
  /** Every parameter of the machine, raw. */
  params: Record<string, number>;
  notes: Note[];
  /** Capture length in DSP frames. */
  frames: number;
}

export const matrixFile = new URL('./fmref-matrix.json', import.meta.url);
export const loadMatrix = (): Matrix => JSON.parse(fs.readFileSync(matrixFile, 'utf8')) as Matrix;

const frame = (ms: number) => Math.round((ms * RATE) / 1000 / BLOCK);
/** The mid value of a range, on the parameter's step grid. */
const mid = (p: Param) => p.min + Math.round((p.max - p.min) / 2 / p.step) * p.step;
const level = (p: Param, l: 'min' | 'mid' | 'max') => (l === 'min' ? p.min : l === 'max' ? p.max : mid(p));

/** Every case of the matrix, in a stable order. */
export function cases(m: Matrix): Case[] {
  const out: Case[] = [];
  const frames = frame(m.capture.seconds * 1000);
  const one = (name: string, velocity: number): Note[] => [
    { name, note: m.notes[name]!, velocity, on: 0, off: frame(m.capture.noteMs) },
  ];
  const retrig = (): Note[] => {
    const { note, velocity } = m.probe;
    const r = m.retrig;
    return [
      { name: note, note: m.notes[note]!, velocity, on: 0, off: frame(r.firstMs) },
      { name: note, note: m.notes[note]!, velocity, on: frame(r.secondAtMs), off: frame(r.secondAtMs + r.secondMs) },
    ];
  };
  for (const [key, mc] of Object.entries(m.machines)) {
    const base: Record<string, number> = Object.fromEntries(
      mc.params.map((p) => [p.name, mc.base[p.name] ?? p.default]),
    );
    const algo = mc.params.find((p) => p.name === mc.algo)!;
    const algos = Array.from({ length: (algo.max - algo.min) / algo.step + 1 }, (_, i) => algo.min + i * algo.step);
    const add = (id: string, set: Record<string, number>, notes: Note[], tier: Tier = 'golden') =>
      out.push({
        id: `${key}/${id}`,
        tier,
        machine: key,
        type: mc.type,
        params: { ...base, ...set },
        notes,
        frames,
      });
    // 1. every algorithm x note x velocity
    algos.forEach((a, i) => {
      for (const n of Object.keys(m.notes))
        for (const v of m.velocities) add(`algo${i}/${n}-v${v}`, { [mc.algo]: a }, one(n, v));
    });
    // 2. every continuous parameter at min/mid/max x algorithm, at the probe note; key tracking also over the notes.
    //    Golden tier: the first algorithm; the other algorithms keep metrics only.
    for (const p of mc.params) {
      if (p.kind) continue;
      for (const l of ['min', 'mid', 'max'] as const)
        algos.forEach((a, i) => {
          const set = { [mc.algo]: a, [p.name]: level(p, l) };
          const tier: Tier = i === 0 ? 'golden' : 'metrics';
          add(`${p.name}=${l}/algo${i}`, set, one(m.probe.note, m.probe.velocity), tier);
          if (mc.keytrack.includes(p.name))
            for (const n of Object.keys(m.notes))
              if (n !== m.probe.note) add(`${p.name}=${l}/algo${i}/${n}`, set, one(n, m.probe.velocity), tier);
        });
    }
    // 3. trig/reset switches x phase reset modes, on a retrigger of the probe note
    const sw = mc.modes.switches;
    const en = mc.modes.enum ? mc.params.find((p) => p.name === mc.modes.enum)! : undefined;
    const enumValues = en
      ? Array.from({ length: (en.max - en.min) / en.step + 1 }, (_, i) => en.min + i * en.step)
      : [undefined];
    for (let bits = 0; bits < 1 << sw.length; bits++) {
      const flags = sw.map((_, i) => (bits >> (sw.length - 1 - i)) & 1);
      const label = sw.map((s, i) => `${s}${flags[i]}`).join('-');
      const set: Record<string, number> = {
        ...mc.modes.set,
        ...Object.fromEntries(sw.map((s, i) => [s, flags[i]! * 256])),
      };
      enumValues.forEach((e, i) => {
        if (e === undefined) add(`modes/${label}`, set, retrig());
        else add(`modes/${label}/${en!.name}${i}`, { ...set, [en!.name]: e }, retrig());
      });
    }
  }
  return out;
}

/** The golden subset, checked against the expansion. */
export function golden(m: Matrix, all: Case[]): Case[] {
  const byId = new Map(all.map((c) => [c.id, c]));
  return Object.values(m.machines).flatMap((mc) =>
    mc.golden.map((id) => {
      const c = byId.get(id);
      if (!c) throw new Error(`golden case ${id} is not in the matrix`);
      return c;
    }),
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const m = loadMatrix();
  const all = cases(m);
  const per = Object.fromEntries(Object.keys(m.machines).map((k) => [k, all.filter((c) => c.machine === k).length]));
  const tier = all.filter((c) => c.tier === 'golden').length;
  console.log(JSON.stringify({ total: all.length, per, golden: golden(m, all).length, goldenTier: tier }));
}
