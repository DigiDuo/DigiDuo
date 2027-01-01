// tkt/fm-tone: the row table the ColdFire declares (src/rows.c, built and dumped on the host) against the evidence: the FM TONE rows
// and pages of the Digitone II 1.12 (finding 163 sections 1 and 2), the storage map and the MIDI moves (finding 174 sections 4.1 and 6),
// the Digitakt II parameter slots (devices/digitakt-ii.toml) and the DSP parameter block (src/dsp/fm_tone_params.inc). Finding 180.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FORMATTER, MIDI_TAKEN, dump, finding, list, midi, num, paramMirror, section, storage, table } from './findings.ts';

interface Row {
  name: string;
  short: string;
  min: number;
  max: number;
  def: number;
  display: number;
  flags: number;
  list: number;
  arg: number;
  at: number;
  index: number;
  page: number;
  knob: number;
  slot: number;
  fine: number;
  lfo: number;
  cc: number;
  nrpn: number;
  cc_dn2: number;
  nrpn_dn2: number;
}
interface Dump {
  rows: Row[];
  lists: { count: number; text: string }[];
  params: number;
  ext: number;
}

const MODULE = path.resolve(import.meta.dirname, '..');
const got = dump<Dump>(MODULE);
const AT_PARAM = 1;
const AT_EXT = 2;
const NO_KNOB = 0xff;

/** One DN2 row of finding 163 section 1. */
interface Dn2 {
  code: number;
  slot: number;
  name: string;
  short: string | null;
  min: number;
  max: number;
  def: number;
  display: [number, number, number];
  cc: number;
  nrpn: number | null;
  lfo: boolean;
}

/** "A Env Attack, Decay, End, A Level" and "Ratio C / A / B1 / B2 Offset" as the long names they abbreviate. */
function longNames(cell: string): string[] {
  const s = cell.replace(/\s*\([^)]*\)\s*$/, '');
  if (s.includes(' / ')) {
    const parts = s.split(' / ');
    const first = parts[0]!.split(' ');
    const last = parts.at(-1)!.split(' ');
    const prefix = first.slice(0, -1).join(' ');
    const suffix = last.slice(1).join(' ');
    const items = [first.at(-1)!, ...parts.slice(1, -1), last[0]!];
    return items.map((i) => [prefix, i, suffix].filter(Boolean).join(' '));
  }
  const parts = s.split(/,\s*/);
  const prefix = parts[0]!.split(' ').slice(0, -1).join(' ');
  return parts.map((p) => (p.includes(' ') || !prefix ? p : `${prefix} ${p}`));
}

function dn2Rows(): Dn2[] {
  const rows = table(section(finding(163), '1. The rows'), '| code |');
  const out: Dn2[] = [];
  let prev: { min: number; max: number; defs: number[] } | null = null;
  for (const [code, name, slot, range, display, midiCell, lfo] of rows) {
    const codes = list(code!, true);
    const slots = list(slot!);
    const longs = longNames(name!);
    const shorts = name!.match(/\(([A-Z0-9 ]+)\)\s*$/)?.[1]!.split(' ') ?? null;
    let r: { min: number; max: number; defs: number[] };
    if (range === 'same as A') r = prev!;
    else {
      const m = range!.match(/^(\S+)\.\.([^,;]+)[,;]\s*(?:defaults\s+)?(.+)$/)!;
      r = { min: num(m[1]!), max: num(m[2]!), defs: m[3]!.split(/,\s*/).map(num) };
    }
    prev = r;
    const fmt = display!.match(/0x400e[0-9a-f]{4}/)?.[0];
    const shown: [number, number, number] = fmt
      ? FORMATTER[fmt]!
      : display!.startsWith('OFF/ON')
        ? FORMATTER['0x400e3568']!
        : display!.startsWith('-64..+63')
          ? FORMATTER['0x400e3254']!
          : FORMATTER['0x400e3030']!; // "0..127"
    const cc = midiCell!.startsWith('none') ? [] : list(midiCell!.split(' / ')[0]!);
    const nrpn = midiCell!.match(/ \/ (\d+):(\d+)/);
    codes.forEach((c, i) =>
      out.push({
        code: c,
        slot: slots[i]!,
        name: longs[i]!,
        short: shorts ? shorts[i]! : null,
        min: r.min,
        max: r.max,
        def: r.defs.length === 1 ? r.defs[0]! : r.defs[i]!,
        display: shown,
        cc: cc.length ? cc[i]! : -1,
        nrpn: nrpn ? Number(nrpn[1]) * 128 + Number(nrpn[2]) : midiCell!.includes('NRPN none') ? -1 : null,
        lfo: lfo === 'yes',
      }),
    );
  }
  return out;
}

const dn2 = dn2Rows();
const bySlot = (slot: number): Row => {
  const r = got.rows.find((x) => x.slot === slot);
  if (!r) throw new Error(`no row of slot ${slot}`);
  return r;
};

describe('tkt/fm-tone rows', () => {
  it('has the 38 DN2 rows, one per DN2 slot, with their names, ranges, defaults, displays and LFO mask (finding 163)', () => {
    expect(dn2).toHaveLength(38);
    expect(got.rows).toHaveLength(38);
    expect(new Set(got.rows.map((r) => r.slot)).size).toBe(38);
    for (const d of dn2) {
      const r = bySlot(d.slot);
      const where = `slot ${d.slot} (code ${d.code.toString(16)})`;
      expect(r.name, where).toBe(d.name);
      if (d.short) expect(r.short, where).toBe(d.short);
      expect([r.min, r.max, r.def], where).toEqual([d.min, d.max, d.def]);
      expect([r.display, r.flags, r.arg], where).toEqual(d.display);
      expect(r.lfo === 1, where).toBe(d.lfo);
      expect(r.cc_dn2, where).toBe(d.cc);
      if (d.nrpn !== null) expect(r.nrpn_dn2, where).toBe(d.nrpn);
    }
  });

  it('puts every row with a knob on its SYN page and knob (finding 163 section 2)', () => {
    const pages = table(section(finding(163), '2. Pages'), '| page |');
    const codeSlot = new Map(dn2.map((d) => [d.code, d.slot]));
    expect(pages.map((p) => p[0])).toEqual(['SYN1', 'SYN2', 'SYN3', 'SYN4']);
    pages.forEach((cells, page) =>
      cells.slice(1, 9).forEach((cell, knob) => {
        const on = got.rows.filter((r) => r.page === page && r.knob === knob);
        const code = cell.match(/^([0-9a-f]{2}) /);
        if (!code) expect(on, `SYN${page + 1} ${'ABCDEFGH'[knob]}`).toEqual([]);
        else expect(on.map((r) => r.slot), `SYN${page + 1} ${'ABCDEFGH'[knob]}`).toEqual([codeSlot.get(parseInt(code[1]!, 16))]);
      }),
    );
    // the rows on no DN2 page are the eight macro rows
    expect(got.rows.filter((r) => r.knob === NO_KNOB).map((r) => r.slot)).toEqual([50, 51, 52, 53, 54, 55, 56, 57]);
  });

  it('stores each row where finding 174 section 4.1 puts it: six parameter words on the stock slots, 32 extended rows', () => {
    const { byKnob, noKnob } = storage(finding(174), '4.1 FM TONE');
    for (const r of got.rows) {
      const p = r.knob === NO_KNOB ? noKnob[r.slot - 50]! : byKnob.get(`${r.page}:${r.knob}`)!;
      const where = `${r.name}`;
      expect(p, where).toBeDefined();
      if (p.at === 'S') {
        expect(r.at, where).toBe(AT_PARAM);
        expect(paramMirror(r.index), `${where}: the stock slot of parameter word ${r.index}`).toBe(p.n);
      } else expect([r.at, r.index], where).toEqual([AT_EXT, p.n]);
      expect(r.lfo === 1, `${where}: LFO destination`).toBe(p.lfo);
    }
    const params = got.rows.filter((r) => r.at === AT_PARAM).map((r) => r.index);
    const ext = got.rows.filter((r) => r.at === AT_EXT).map((r) => r.index);
    expect(params.toSorted((a, b) => a - b)).toEqual([...Array(got.params).keys()]);
    expect(ext.toSorted((a, b) => a - b)).toEqual([...Array(got.ext).keys()]);
  });

  it('moves the CC numbers that are Digitakt II track CCs and the NRPN of the track level (D9, finding 174 section 6)', () => {
    const m = midi(finding(174), 'FM TONE');
    for (const r of got.rows) {
      const want = r.cc_dn2 < 0 ? -1 : m.dt2.has(r.cc_dn2) ? m.moves.get(r.cc_dn2)! : r.cc_dn2;
      expect(r.cc, r.name).toBe(want);
      if (r.cc >= 0) expect(m.dt2.has(r.cc), `${r.name}: CC ${r.cc} is a track CC`).toBe(false);
      expect(MIDI_TAKEN.has(r.cc), `${r.name}: CC ${r.cc} is one the MIDI input keeps`).toBe(false);
      expect(r.nrpn, r.name).toBe(r.nrpn_dn2 === m.nrpn[0] ? m.nrpn[1] : r.nrpn_dn2);
    }
    const ccs = got.rows.filter((r) => r.cc >= 0).map((r) => r.cc);
    expect(new Set(ccs).size).toBe(ccs.length);
  });

  it('maps every row to a halfword of the DSP parameter block that the voice reads', () => {
    const inc = fs.readFileSync(path.join(MODULE, 'src/dsp/fm_tone_params.inc'), 'utf8');
    const slots = Number(inc.match(/#define FMT_PB_SLOTS (\d+)/)![1]);
    // slots 34, 49 and 65 are read by no FM TONE word (finding 176 section 4)
    for (const r of got.rows) {
      expect(r.slot - 25, r.name).toBeGreaterThanOrEqual(0);
      expect(r.slot - 25, r.name).toBeLessThan(slots);
      expect([34, 49, 65], r.name).not.toContain(r.slot);
    }
  });

  it('has the text lists the displays name: ratios of C and B (19), of A (36), the PHRT names (finding 163)', () => {
    const md = section(finding(163), '1. The rows');
    expect(got.lists.map((l) => l.count)).toEqual([19, 36, 5]);
    for (const l of got.lists) expect(l.text.split('|')).toHaveLength(l.count);
    expect(md).toMatch(/C: `0x401fe154`, 19/);
    expect(md).toMatch(/A: `0x401fe1a0`, 36/);
    expect(md).toMatch(/B: `0x401fe108`, 19 `char\*`, the same values as list C/);
    const phrt = table(md, '| code |').find((c) => c[0] === 'e2')![4]!.match(/^(.+); default/)![1]!.split(/,\s*/);
    expect(got.lists[2]!.text.split('|')).toEqual(phrt);
    // RTOC and RTOB share list 0 (C and B are the same list); RTOA uses list 1, PHRT list 2
    expect([bySlot(26).list, bySlot(28).list, bySlot(27).list, bySlot(33).list]).toEqual([0, 0, 1, 2]);
  });

  it('fits the records: names within their fields, one row per knob', () => {
    for (const r of got.rows) {
      expect(r.name.length, r.name).toBeLessThan(20);
      expect(r.short.length, r.name).toBeLessThan(8);
    }
    const knobsUsed = got.rows.filter((r) => r.knob !== NO_KNOB).map((r) => `${r.page}:${r.knob}`);
    expect(new Set(knobsUsed).size).toBe(knobsUsed.length);
  });
});
