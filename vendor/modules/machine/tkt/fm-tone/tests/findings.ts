// The evidence the FM row tables are checked against (finding 180 section 5): the Digitone II row tables of findings 163 (FM TONE) and
// 165 (FM DRUM), the storage map and the MIDI moves of finding 174 (sections 4 and 6, decisions D8 and D9) and the Digitakt II frame of
// devices/digitakt-ii.toml. Read from those files at test time, so a row table is never checked against a copy of itself.
// FM DRUM's tests/rows.test.ts imports this file too: the two machines are one port.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse } from 'smol-toml';

export const ROOT = path.resolve(import.meta.dirname, '../../../../..');

export function finding(n: number): string {
  const dir = path.join(ROOT, 'docs/findings');
  const file = fs.readdirSync(dir).find((f) => f.startsWith(`${n}-`))!;
  return fs.readFileSync(path.join(dir, file), 'utf8');
}

/** The text of the section whose heading starts with `heading`, up to the next heading of the same or a higher level. */
export function section(md: string, heading: string): string {
  const lines = md.split('\n');
  const at = lines.findIndex((l) => /^#+ /.test(l) && l.replace(/^#+ /, '').startsWith(heading));
  if (at < 0) throw new Error(`no section ${heading}`);
  const level = lines[at]!.match(/^#+/)![0].length;
  const end = lines.findIndex((l, i) => i > at && /^#+ /.test(l) && l.match(/^#+/)![0].length <= level);
  return lines.slice(at + 1, end < 0 ? undefined : end).join('\n');
}

/** The body rows (cells, trimmed, backticks removed) of the first markdown table in `md` whose header row contains `header`. */
export function table(md: string, header: string): string[][] {
  const lines = md.split('\n');
  const at = lines.findIndex((l) => l.startsWith('|') && l.includes(header));
  if (at < 0) throw new Error(`no table with ${header}`);
  const out: string[][] = [];
  for (let i = at + 2; i < lines.length && lines[i]!.startsWith('|'); i++)
    out.push(lines[i]!.slice(1, -1).split('|').map((c) => c.trim().replaceAll('`', '')));
  return out;
}

export const num = (s: string): number => Number(s.trim());

/** "35..38" or "c8..cb" (hex with `hex`), "26, 27", "24" as numbers. */
export function list(s: string, hex = false): number[] {
  const one = (x: string): number => (hex ? parseInt(x, 16) : num(x));
  return s
    .split(/,\s*|\s+and\s+/)
    .filter((p) => p.trim() !== '')
    .flatMap((p) => {
      const m = p.trim().match(/^(\S+)\s*\.\.\s*(\S+)$/);
      if (!m) return [one(p.trim())];
      const out: number[] = [];
      for (let v = one(m[1]!); v <= one(m[2]!); v++) out.push(v);
      return out;
    });
}

/** Knob letters "A", "A..C", "B, C", "A..D, G, H" as 0..7. */
export function knobs(s: string): number[] {
  return s.split(/,\s*/).flatMap((p) => {
    const m = p.trim().match(/^([A-H])(?:\.\.([A-H]))?$/);
    if (!m) throw new Error(`knobs ${s}`);
    const a = m[1]!.charCodeAt(0) - 65;
    const b = (m[2] ?? m[1]!).charCodeAt(0) - 65;
    return Array.from({ length: b - a + 1 }, (_, i) => a + i);
  });
}

export interface Place {
  /** 'S' stock slot n, 'X' extended row n */
  at: 'S' | 'X';
  n: number;
  /** an LFO and mod destination (174's Mod column is not "-") */
  lfo: boolean;
}

/** Finding 174 section 4: where each row lives, by "page:knob" (page 0..3, knob 0..7) and, for the rows on no page, in their order. */
export function storage(md174: string, title: string): { byKnob: Map<string, Place>; noKnob: Place[] } {
  const rows = table(section(md174, title), 'Page/knob');
  const byKnob = new Map<string, Place>();
  const noKnob: Place[] = [];
  for (const [where, row, at, , mod] of rows) {
    const m = at!.match(/^([SX]) ([^[]+)/)!;
    const ns = list(m[2]!);
    const lfo = mod!.trim() !== '-';
    if (where === 'none') {
      row!.split(/,\s*/).forEach((_, i) => noKnob.push({ at: m[1] as 'S' | 'X', n: ns[i]!, lfo }));
      continue;
    }
    const pk = where!.match(/^(?:SYN)?(\d) (.+)$/)!;
    const ks = knobs(pk[2]!);
    if (ks.length !== ns.length) throw new Error(`174: ${where} has ${ks.length} knobs, ${ns.length} places`);
    ks.forEach((k, i) => byKnob.set(`${Number(pk[1]) - 1}:${k}`, { at: m[1] as 'S' | 'X', n: ns[i]!, lfo }));
  }
  return { byKnob, noKnob };
}

/** Finding 174 section 6: the Digitakt II track sound CCs and the moves of one machine's colliding CCs (D9), and the NRPN move. */
/** CC numbers the Digitakt II's MIDI input keeps for itself (finding 186 section 2): no row may use them. */
export const MIDI_TAKEN = new Set([6, 33, 34, 38, 98, 99, 100, 101]);

export function midi(md174: string, machine: 'FM TONE' | 'FM DRUM'): { dt2: Set<number>; moves: Map<number, number>; nrpn: [number, number] } {
  const s = section(md174, '6. MIDI CC and NRPN').replaceAll('`', '').replace(/\s+/g, ' ');
  const dt2 = new Set(list(s.match(/track sound CCs, read from T1 \+0x18: (.+?)\. - Kept/)![1]!));
  const proposal = s.match(/Proposal: FM TONE (.+?)\. FM DRUM (.+?)\. -/)!;
  // "52..55 to 32..35, 56 and 57 to 36 and 37, ...": one segment per "<from> to <to>"
  const pairs = (t: string): Map<number, number> => {
    const out = new Map<number, number>();
    for (const seg of t.split(/,\s*(?=[\d.]+(?: and \d+)? to )/)) {
      const [from, to] = seg.split(' to ');
      const f = list(from!);
      const v = list(to!);
      f.forEach((c, i) => out.set(c, v[i]!));
    }
    return out;
  };
  const tone = pairs(proposal[1]!);
  let moves = tone;
  if (machine === 'FM DRUM') {
    // "52..57 the same, 70..77 to ...": FM TONE's moves of 52..57, then its own
    const same = proposal[2]!.match(/^([\d.]+) the same,\s*(.+)$/)!;
    moves = new Map([...list(same[1]!).map((c): [number, number] => [c, tone.get(c)!]), ...pairs(same[2]!)]);
  }
  // [C] finding 186 section 2: the Digitakt II takes CC 33 and 34 as the low bytes of CC 1 and 2, CC 38 and 98 as NRPN data and select; those of 174's
  // proposals move again (CC 8 and 11 are no track CC; 60, 61 and 63 are free CCs of the DN2's own numbers that the machine does not use)
  const again = machine === 'FM TONE' ? new Map([[33, 8], [34, 11], [38, 63]]) : new Map([[33, 8], [34, 11], [38, 60], [98, 61]]);
  for (const [from, to] of moves) if (again.has(to)) moves.set(from, again.get(to)!);
  const n = s.match(/except 1:(\d+) \(DT2 track level\)\. FM TONE B2OF and FM DRUM T\.LEV move to 1:(\d+)/)!;
  return { dt2, moves, nrpn: [128 + Number(n[1]), 128 + Number(n[2])] };
}

/** The mirror index (stock slot) of module parameter word `w` on the Digitakt II: knob `param_slots[w]` of [adapter.machine] through
 * the frame layout of [modules.frame]. */
export function paramMirror(w: number): number {
  const dev = parse(fs.readFileSync(path.join(ROOT, 'devices/digitakt-ii.toml'), 'utf8')) as Record<string, any>;
  const f = dev.modules.frame;
  const j = dev.adapter.machine.param_slots[w] as number;
  return f.mirror_base + j + Math.floor(j / f.group) * f.gap;
}

/** Build a module's host dump (tests/rows-host.c with src/rows.c) and return its JSON. */
export function dump<T>(moduleDir: string): T {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-rows-'));
  try {
    const bin = path.join(dir, 'rows');
    execFileSync(
      'cc',
      ['-std=c11', '-Wall', '-Wextra', '-Werror', '-I', path.join(ROOT, 'sdk/include'), '-I', path.join(moduleDir, 'src'),
        path.join(moduleDir, 'tests/rows-host.c'), path.join(moduleDir, 'src/rows.c'), '-o', bin],
      { timeout: 25_000 },
    );
    return JSON.parse(execFileSync(bin, { timeout: 10_000 }).toString()) as T;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** The display of a DN2 formatter (findings 163 section 1, 165 section 2) as the class, flags and argument of <dk/page/ext.h>. */
export const FORMATTER: Record<string, [cls: number, flags: number, arg: number]> = {
  '0x400e3262': [0, 0, 1], // INT, +1 (ALGO)
  '0x400e304e': [0, 0, 1], // INT, +1 (FM DRUM ALGO)
  '0x400e3030': [0, 0, 0], // INT
  // no plus sign: the DN2 draws "-26.00 .. 26.00", "-64 .. 63", "-60.00 .. 60.00" (finding 186 section 1, the DN2 screen)
  '0x400e3254': [1, 0, 0x4000], // SIGNED around 0x4000
  '0x400e3246': [2, 0, 0x3f00], // DEC2 around 0x3f00 (HARM)
  '0x400e3224': [2, 0, 0x4000], // DEC2 around 0x4000 (FM DRUM TUNE)
  '0x400e305a': [2, 0, 0], // DEC2
  '0x400e30e8': [3, 0, 0], // DEC1
  '0x400e3858': [2, 2, 0], // DEC2, INF at the maximum (finding 182: the INF flag on DEC2)
  '0x400e3568': [4, 0, 0], // ONOFF
  '0x400e3954': [5, 0, 0], // TEXT (PHRT)
  '0x400e38c4': [5, 0, 0], // TEXT (ratio C)
  '0x400e3896': [5, 0, 0], // TEXT (ratio A)
  '0x400e38f2': [6, 0, 0], // PAIR (ratio B)
  '0x400e39c0': [7, 1, 0], // MILLI, signed ("+0.%03d" / "-0.%03d")
  '0x400e3198': [8, 0, 0], // RATIO
};
