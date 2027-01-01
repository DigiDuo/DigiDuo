// tkt/fm-drum: the row table the ColdFire declares (src/rows.c, built and dumped on the host) against the evidence: the FM DRUM rows
// and pages of the Digitone II 1.12 (finding 165 section 2), the storage map and the MIDI moves (finding 174 sections 4.2 and 6), the
// Digitakt II parameter slots (devices/digitakt-ii.toml) and the DSP parameter block (src/dsp/fm_drum_params.inc). Finding 180.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FORMATTER, MIDI_TAKEN, dump, finding, knobs, midi, num, paramMirror, section, storage, table } from '../../fm-tone/tests/findings.ts';

interface Row {
  name: string;
  short: string;
  min: number;
  max: number;
  def: number;
  display: number;
  flags: number;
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
  params: number;
  ext: number;
}

const MODULE = path.resolve(import.meta.dirname, '..');
const got = dump<Dump>(MODULE);
const AT_PARAM = 1;
const AT_EXT = 2;
const AT_TUNE = 3;

/** The rows of finding 165 section 2 (the empty knobs 3 E and 3 F left out). */
const dn2 = table(section(finding(165), '2. The parameters'), '| code |')
  .filter((c) => c[0] !== '-')
  .map(([code, slot, short, long, pk, range, def, flag, cc, display]) => {
    const [lo, hi] = range!.split('..').map(num);
    const [page, knob] = pk!.split(' ');
    return {
      code: code!,
      slot: num(slot!),
      short: short!,
      name: long!,
      page: num(page!) - 1,
      knob: knobs(knob!)[0]!,
      min: lo!,
      max: hi!,
      def: num(def!),
      fine: num(flag!),
      cc: num(cc!),
      display: FORMATTER[display!.match(/0x400e[0-9a-f]{4}/)![0]]!,
    };
  });

describe('tkt/fm-drum rows', () => {
  it('has the 30 DN2 rows with their names, pages, knobs, ranges, defaults, fine flags, CCs and displays (finding 165)', () => {
    expect(dn2).toHaveLength(30);
    expect(got.rows).toHaveLength(30);
    for (const d of dn2) {
      const r = got.rows.find((x) => x.slot === d.slot)!;
      const where = `slot ${d.slot} (code ${d.code})`;
      expect(r, where).toBeDefined();
      expect([r.name, r.short], where).toEqual([d.name, d.short]);
      expect([r.page, r.knob], where).toEqual([d.page, d.knob]);
      expect([r.min, r.max, r.def], where).toEqual([d.min, d.max, d.def]);
      expect(r.fine, where).toBe(d.fine);
      expect(r.cc_dn2, where).toBe(d.cc);
      expect([r.display, r.flags, r.arg], where).toEqual(d.display);
      // every FM DRUM row is an LFO destination (T1 +0x24 = 0x1e00, finding 165 section 2)
      expect(r.lfo, where).toBe(1);
    }
  });

  it('stores each row where finding 174 section 4.2 puts it: TUNE on the stock tune, six parameter words, 23 extended rows', () => {
    const { byKnob } = storage(finding(174), '4.2 FM DRUM');
    for (const r of got.rows) {
      const p = byKnob.get(`${r.page}:${r.knob}`)!;
      expect(p, r.name).toBeDefined();
      if (p.at === 'S' && p.n === 25) expect(r.at, r.name).toBe(AT_TUNE);
      else if (p.at === 'S') {
        expect(r.at, r.name).toBe(AT_PARAM);
        expect(paramMirror(r.index), `${r.name}: the stock slot of parameter word ${r.index}`).toBe(p.n);
      } else expect([r.at, r.index], r.name).toEqual([AT_EXT, p.n]);
      expect(r.lfo === 1, r.name).toBe(p.lfo);
    }
    const sorted = (at: number): number[] => got.rows.filter((r) => r.at === at).map((r) => r.index).toSorted((a, b) => a - b);
    expect(sorted(AT_PARAM)).toEqual([...Array(got.params).keys()]);
    expect(sorted(AT_EXT)).toEqual([...Array(got.ext).keys()]);
  });

  it('moves the CC numbers that are Digitakt II track CCs and the NRPN of the track level (D9, finding 174 section 6)', () => {
    const m = midi(finding(174), 'FM DRUM');
    for (const r of got.rows) {
      expect(r.cc, r.name).toBe(m.dt2.has(r.cc_dn2) ? m.moves.get(r.cc_dn2)! : r.cc_dn2);
      expect(m.dt2.has(r.cc), `${r.name}: CC ${r.cc} is a track CC`).toBe(false);
      expect(MIDI_TAKEN.has(r.cc), `${r.name}: CC ${r.cc} is one the MIDI input keeps`).toBe(false);
      expect(r.nrpn, r.name).toBe(r.nrpn_dn2 === m.nrpn[0] ? m.nrpn[1] : r.nrpn_dn2);
    }
    expect(new Set(got.rows.map((r) => r.cc)).size).toBe(30);
    // the DN2's NRPNs run 1:73 .. 1:104 skipping two values where page 3 knobs E and F are empty (finding 165 section 2; they run in
    // page order, not code order: finding 180 section 6)
    const byKnob = dn2.toSorted((a, b) => a.page * 8 + a.knob - (b.page * 8 + b.knob));
    const nrpns = byKnob.map((d) => got.rows.find((r) => r.slot === d.slot)!.nrpn_dn2 - 128);
    expect(nrpns).toEqual([...Array(32).keys()].map((i) => 73 + i).filter((n) => n !== 93 && n !== 94));
  });

  it('maps every row to a halfword of the DSP parameter block that the voice reads', () => {
    const inc = fs.readFileSync(path.join(MODULE, 'src/dsp/fm_drum_params.inc'), 'utf8');
    const slots = Number(inc.match(/#define FMD_PB_SLOTS (\d+)/)![1]);
    expect(got.rows.map((r) => r.slot - 25).toSorted((a, b) => a - b)).toEqual([...Array(slots).keys()]);
  });

  it('fits the records: names within their fields, one row per knob', () => {
    for (const r of got.rows) {
      expect(r.name.length, r.name).toBeLessThan(20);
      expect(r.short.length, r.name).toBeLessThan(8);
    }
    expect(new Set(got.rows.map((r) => `${r.page}:${r.knob}`)).size).toBe(30);
  });
});
