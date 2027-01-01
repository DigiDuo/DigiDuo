/**
 * The Digitone II's own display of the FM TONE and FM DRUM rows (DN2 1.12 stock emulator): the reference the DT2 port's SYN pages are compared with
 * (finding 186 section 1). Per machine and SYN page, four states (every knob of the page at its row's minimum, default, maximum and a value at 5/8 of the
 * range), each written as raw words into track 1's sound array (finding 163 section 3) and drawn by the firmware; one PNG per state in
 * `out/runs/dn2-fm-display/`. A proof run on request, in no gate: `pnpm exec vitest run --project proofs runtime/dn2-fm-display.test.ts`
 * (with `DIGI_EMUD_DN2` pointing at a daemon with the sharc feature, as scenarios/fmref.md says).
 */
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'vitest';
import { repoRoot, type Session } from '@digi/test-support';
import { withSession } from '../support.ts';
import { rpc } from './guest-access.ts';
import { dump } from '../../../modules/machine/tkt/fm-tone/tests/findings.ts';

const KIT_PTR = 0x800052a0; // kit_t (finding 02); track 1's Sound is kit_t + 0x34
const SOUND_ARRAY = 0x34 + 0x14;
const SOUND_TYPE = 0x34 + 0xde;
const SELECTOR_ROW: Record<number, number> = { 0: 0, 2: 1, 1: 2, 3: 3 };

interface Row {
  short: string;
  min: number;
  max: number;
  def: number;
  page: number;
  knob: number;
  slot: number;
}
const widgets = process.env.FM_WIDGETS === '1';
const out = path.join(repoRoot(), widgets ? 'out/fm-widgets' : 'out/runs/dn2-fm-display');
fs.mkdirSync(out, { recursive: true });
const h = withSession({
  device: 'dn2',
  firmware: '1.12',
  dsp: widgets ? 'zero' : 'sharc',
  restart: false,
  runDir: path.join(out, 'run'),
});

const word = async (s: Session, a: number) => (await s.client.memPeek(a >>> 0))! >>> 0;

/** The four states of a row: minimum, default, maximum, 5/8 of the range (on a multiple of 0x40). */
export const states = (r: { min: number; max: number; def: number }) => ({
  min: r.min,
  def: r.def,
  max: r.max,
  mid: (r.min + Math.floor(((r.max - r.min) * 5) / 8)) & ~0x3f,
});

/** Select machine `type` on track 1 through the FUNC+SYN selector, through another machine when it is the current one (the ColdFire copies the sound array
 * into a voice only after a change it saw, scenarios/fmref.test.ts). */
async function select(s: Session, type: number) {
  const kit = await word(s, KIT_PTR);
  const now = async () => ((await word(s, kit + SOUND_TYPE - 2)) >>> 8) & 0xff;
  const pick = async (from: number, to: number) => {
    await s.press('AMP');
    await s.wait(200);
    await s.press(['FUNC', 'SYN']);
    await s.wait(300);
    const d = SELECTOR_ROW[to]! - SELECTOR_ROW[from]!;
    for (let i = 0; i < Math.abs(d); i++) {
      await s.press(d > 0 ? 'DOWN' : 'UP');
      if (i + 1 < Math.abs(d)) await s.wait(180);
    }
    await s.press('YES');
    await s.wait(400);
  };
  if ((await now()) === type) await pick(type, type === 0 ? 2 : 0);
  await pick(await now(), type);
  if ((await now()) !== type) throw new Error(`machine type ${await now()}, want ${type}`);
  return kit;
}

// The stock ColdFire draws the controls. Run separately from the audio
// proofs, using the same verified 1.12 snapshot without the audio thread.
test.runIf(widgets)('DN2 FM widgets', async () => {
  const s = h.session;
  for (const [name, type] of [
    ['tone', 0],
    ['drum', 2],
  ] as const) {
    const rows = dump<{ rows: Row[] }>(path.join(repoRoot(), 'modules/machine/tkt', 'fm-' + name)).rows;
    const kit = await select(s, type);
    const write = async (r: Row, v: number) => {
      await rpc(s, 'mem.cf.write', {
        addr: kit + SOUND_ARRAY + 2 * r.slot,
        hex: (v & 0xffff).toString(16).padStart(4, '0'),
      });
    };
    const knobs = rows.filter((r) => r.knob < 8);
    fs.writeFileSync(path.join(out, name + '.json'), JSON.stringify(knobs));
    for (let page = 0; page < 4; page++) {
      for (const r of knobs) await write(r, r.def);
      const here = knobs.filter((r) => r.page === page);
      const capture = async (id: string) => {
        await s.press('AMP');
        for (let i = 0; i <= page; i++) await s.press('SYN');
        await s.wait(65);
        fs.writeFileSync(path.join(out, name + page + '-' + id + '.png'), await s.framePng());
      };
      // A stock display update may draw the new operator boxes before
      // the temporary value replaces the label. Wait for both layers.
      const label = async (k: number) => {
        const bytes = Buffer.from((await s.client.framebufferGet()).data_b64!, 'base64');
        const x = (name === 'tone' ? 54 : 33) + (k % 4) * (name === 'tone' ? 20 : 26);
        const shift = k < 4 ? 0 : 3;
        return Array.from({ length: 19 }, (_, i) => (bytes[(x + i - 9) * 8 + (k < 4 ? 3 : 0)]! >> shift) & 31).join(
          ',',
        );
      };
      const edit = async (r: Row, d: number) => {
        const k = r.knob;
        const hasCaption =
          name === 'tone' ? (page === 0 ? k >= 4 : page === 1 || (page === 2 && k !== 3)) : page !== 1 || k % 4 !== 0;
        const before = await label(k);
        for (let attempt = 0; attempt < 3; attempt++) {
          await s.turn('ENC ' + 'ABCDEFGH'[k], d);
          if (!hasCaption) {
            await s.wait(120);
            return;
          }
          for (let n = 0; n < 20; n++) {
            await s.wait(20);
            if ((await label(k)) !== before) return;
          }
        }
        throw new Error('No value redraw for ' + name + page + ' ' + r.short);
      };
      if (process.env.FM_CONTOUR) {
        if (name !== 'tone' || page !== 1) continue;
        // The second page reflects delay, trigger and reset on the third.
        // Probe both envelopes independently, including mixed knob positions.
        for (let i = 0; i < 128; i++) {
          const raw = Array<number>(16).fill(0);
          for (const r of knobs.filter((k) => k.page === 1 || k.page === 2)) {
            const k = 8 * (r.page - 1) + r.knob;
            let v = r.def;
            if (k === 8 || k === 12) v = (k === 8 ? i : 127 - i) << 8;
            else if (k === 9 || k === 13) v = (k === 9 ? i % 2 : 1 - (i % 2)) << 8;
            else if (k === 10 || k === 14) v = ((i >> 1) & 1) << 8;
            else if (r.page === 1 && i > 7) v = ((i * (3 + 2 * k) + 13 * k) % 128) << 8;
            raw[k] = v;
            await write(r, v);
          }
          await capture('contour' + i);
          fs.writeFileSync(path.join(out, 'tone1-contour' + i + '.json'), JSON.stringify(raw));
        }
        continue;
      }
      if (process.env.FM_PANELS) {
        // The DT2 panel sweep sets every page at once, including the
        // algorithm shown at the left on *all* four Tone pages.
        for (const state of ['min', 'max', 'mid', 'def'] as const) {
          for (const r of knobs) await write(r, states(r)[state]);
          await capture('all-' + state);
        }
        continue;
      }
      if (process.env.FM_DIGITS) {
        if (name !== 'drum' || page !== 0) continue;
        const r = here.find((r) => r.short === 'FDBK')!;
        for (let i = 0; i < 10; i++) {
          await write(r, i << 8);
          await capture('digit-idle');
          await edit(r, 4);
          fs.writeFileSync(path.join(out, 'digit' + i + '.png'), await s.framePng());
        }
        continue;
      }
      if (process.env.FM_FOCUS) {
        // Start each edit with the page idle. Consecutive edits can keep
        // more than one value visible and give a false highlight mask.
        for (let a = 0; a < (name === 'tone' ? 8 : 1); a++) {
          if (name === 'tone')
            await write(
              knobs.find((r) => r.short === 'ALGO')!,
              a << 8,
            );
          for (const r of here) {
            const id = name + page + '-edit' + a + '-' + r.knob;
            await capture('idle' + a);
            const d = r.def === r.max || (r.short === 'ALGO' && a === 7) ? -4 : 4;
            await edit(r, d);
            const raw = (await word(s, kit + SOUND_ARRAY + 2 * (r.slot & ~1))) >>> (r.slot & 1 ? 0 : 16);
            fs.writeFileSync(path.join(out, id + '.png'), await s.framePng());
            fs.writeFileSync(path.join(out, id + '.json'), JSON.stringify(raw & 65535));
            await write(r, name === 'tone' && r.short === 'ALGO' ? a << 8 : r.def);
          }
        }
        continue;
      }
      // Independent combinations, separate from all the generator inputs.
      if (process.env.FM_MIXED) {
        for (let i = 0; i < 12; i++) {
          const values = Array<number>(8).fill(0);
          for (const r of here) {
            const step = r.short === 'RTOB' ? 2 : 256;
            const count = 1 + Math.floor((r.max - r.min) / step);
            const v = r.min + ((41 * i + 13 * r.knob + 3 * r.knob * i + 7) % count) * step;
            await write(r, v);
            values[r.knob] = v;
          }
          await capture('mixed' + i);
          fs.writeFileSync(path.join(out, name + page + '-mixed' + i + '.json'), JSON.stringify(values));
        }
        continue;
      }
      // Additional probes isolate coupled controls and fractional positions.
      if (process.env.FM_AXES) {
        for (let i = 0; i < 128; i++) {
          if (name === 'tone' && page === 2) break;
          for (const r of here) {
            const k = r.knob;
            let v = (i << 8) + 128;
            if (page === 1) {
              if (name === 'tone') v = [i, 0, 0, i, 0, i, 0, i][k]! << 8;
              else if (k === 1 || k === 6) v = 0;
            } else if (page === 3 && name === 'drum') {
              if (k === 4) v = 0;
            } else if (page === 0 && name === 'tone') {
              if (k === 3) v = 2 * 19 * (i % 19);
            }
            await write(r, Math.max(r.min, Math.min(r.max, v)));
          }
          await capture('axis' + i);
        }
        continue;
      }
      for (const key of ['def', 'min', 'max', 'mid'] as const) {
        for (const r of here) await write(r, states(r)[key]);
        await capture(key);
      }
      for (let i = 0; i < 128; i++) {
        for (const r of here) {
          const raw = r.short === 'RTOB' ? i : i << 8;
          await write(r, Math.max(r.min, Math.min(r.max, raw)));
        }
        await capture(String(i));
      }
    }
  }
});

test('DN2 1.12: FM TONE and FM DRUM SYN pages at minimum, default, maximum and 5/8', async () => {
  const s = h.session;
  for (const [name, type, module] of [
    ['tone', 0, 'fm-tone'],
    ['drum', 2, 'fm-drum'],
  ] as const) {
    const rows = dump<{ rows: Row[] }>(path.join(repoRoot(), 'modules/machine/tkt', module)).rows;
    const kit = await select(s, type);
    // FM DRUM TUNE is the DT2's stock TUNE: its DN2 row is slot 25, page 0, knob 0
    if (module === 'fm-drum' && !rows.some((r) => r.slot === 25))
      rows.unshift({ short: 'TUNE', min: 0x400, max: 0x7c00, def: 0x4000, page: 0, knob: 0, slot: 25 });
    for (let page = 0; page < 4; page++)
      for (const st of ['min', 'def', 'max', 'mid'] as const) {
        for (const r of rows.filter((x) => x.page === page && x.knob < 8)) {
          const v = states(r)[st] & 0xffff;
          await rpc(s, 'mem.cf.write', { addr: kit + SOUND_ARRAY + 2 * r.slot, hex: v.toString(16).padStart(4, '0') });
        }
        await s.press('AMP');
        await s.wait(250);
        for (let i = 0; i <= page; i++) {
          await s.press('SYN');
          await s.wait(250);
        }
        fs.writeFileSync(path.join(out, `${name}-syn${page + 1}-${st}.png`), await s.framePng());
        // the formatter's text is the value popup of a turn: one detent away from the bound and back, so the value is the written one again
        for (const r of rows.filter((x) => x.page === page && x.knob < 8)) {
          const enc = `ENC ${'ABCDEFGH'[r.knob]}`;
          const d = st === 'max' ? -1 : 1;
          await s.turn(enc, d);
          await s.wait(120);
          await s.turn(enc, -d);
          await s.wait(400);
          fs.writeFileSync(
            path.join(out, `${name}-syn${page + 1}-${st}-${'abcdefgh'[r.knob]}.png`),
            await s.framePng(),
          );
          const got = (await word(s, kit + SOUND_ARRAY + 2 * (r.slot & ~1))) >>> (r.slot & 1 ? 0 : 16);
          fs.appendFileSync(
            path.join(out, 'values.tsv'),
            `${name}\t${page + 1}\t${'ABCDEFGH'[r.knob]}\t${r.short}\t${st}\t${states(r)[st]}\t${got & 0xffff}\n`,
          );
        }
      }
  }
});

/**
 * HARM under an LFO (finding 186 section 3): HARM at its maximum (0x5900, +26.00) and LFO 1 on it at full depth; the frame halfword the DSP gets for slot 29
 * (vector 191's copy, finding 163 section 4) over 300 frames: whether the Digitone II clamps the modulated value to the row (0x2500..0x5900) or to 0..0x7f00.
 */
test('DN2 1.12: HARM and rows under LFO 1, the frame word the DSP gets (clamp)', async () => {
  const s = h.session;
  const kit = await select(s, 0);
  const TX_FRAME = 0x80005e60;
  const set = (slot: number, v: number) =>
    rpc(s, 'mem.cf.write', { addr: kit + SOUND_ARRAY + 2 * slot, hex: (v & 0xffff).toString(16).padStart(4, '0') });
  const seen: Record<string, number[][]> = {};
  // [case, slot, value, LFO depth, knob of the slot on SYN1 or SYN4]: HARM up from its maximum and down from its minimum, ALGO up from 8, COFF (0..0x7ffe) at
  // its maximum with a small positive depth (0x7f00 or 0x7ffe in the frame)
  for (const [name, slot, harm, depth, page, knob] of [
    ['harm-max-up', 29, 0x5900, 0x7f00, 1, 'E'],
    ['harm-min-down', 29, 0x2500, 0x0000, 1, 'E'],
    ['algo-max-up', 25, 0x700, 0x7f00, 1, 'A'],
    ['coff-max-small', 58, 0x7ffe, 0x4400, 4, 'A'],
  ] as const) {
    await set(slot, harm);
    await set(0, 0x7f00); // LFO 1 SPD
    await set(4, slot << 8); // LFO 1 DEST: the row (its mirror index)
    await set(8, depth); // LFO 1 DEP: full, up or down
    // a turn the ColdFire sees (HARM, SYN1 E, one detent away and back) so the written words reach the voice
    await s.press('AMP');
    await s.wait(200);
    for (let i = 0; i < page; i++) {
      await s.press('SYN');
      await s.wait(200);
    }
    const up = depth > 0x4000 ? -1 : 1;
    await s.turn(`ENC ${knob}`, up);
    await s.wait(100);
    await s.turn(`ENC ${knob}`, -up);
    await s.wait(100);
    await rpc(s, 'midi.in', { bytes: '903c64' });
    const words: number[][] = Array.from({ length: 16 }, () => []);
    for (let f = 0; f < 300; f++) {
      await s.wait(2);
      for (let v = 0; v < 16; v++) {
        const a = TX_FRAME + 0xda + 0x92 * v + 2 * (slot - 25);
        const w = (await word(s, a & ~3)) >>> (a & 2 ? 0 : 16);
        words[v]!.push(w & 0xffff);
      }
    }
    await rpc(s, 'midi.in', { bytes: '803c00' });
    await s.wait(300);
    seen[name] = words.map((w) => [Math.min(...w), Math.max(...w)]);
  }
  fs.writeFileSync(path.join(out, 'harm-lfo.json'), JSON.stringify(seen));
});

/**
 * MIDI CC in (finding 186 section 2): the value a CC of each FM TONE row puts in the frame word the DSP gets (a note held on channel 1), for CC values 0, 1,
 * 64 and 127: how the Digitone II scales a CC to a row whose range is not 0..0x7f00 (ALGO, the ratios, the switches, PHRT, HARM, the offsets).
 */
test('DN2 1.12: CC in, the frame word of each FM TONE row', async () => {
  const s = h.session;
  await select(s, 0);
  const TX_FRAME = 0x80005e60;
  const rows = dump<{ rows: (Row & { cc_dn2: number })[] }>(
    path.join(repoRoot(), 'modules/machine/tkt/fm-tone'),
  ).rows.filter((r) => r.cc_dn2 >= 0);
  await rpc(s, 'midi.in', { bytes: '903c64' });
  await s.wait(50);
  const out: Record<string, number[]> = {};
  for (const r of rows) {
    out[r.short + '@' + r.slot] = [];
    for (const v of [0, 1, 64, 127]) {
      await rpc(s, 'midi.in', { bytes: Buffer.from([0xb0, r.cc_dn2, v]).toString('hex') });
      await s.wait(600); // the ColdFire smoother moves the frame word towards the value over a few hundred ms
      // the voice the note plays on: the one whose trig mask word is set is not read here; every voice's word, the one that moved is the note's
      const words: number[] = [];
      for (let vc = 0; vc < 16; vc++) {
        const a = TX_FRAME + 0xda + 0x92 * vc + 2 * (r.slot - 25);
        words.push(((await word(s, a & ~3)) >>> (a & 2 ? 0 : 16)) & 0xffff);
      }
      out[r.short + '@' + r.slot]!.push(words[0]!);
    }
  }
  await rpc(s, 'midi.in', { bytes: '803c00' });
  fs.writeFileSync(path.join(out_dir(), 'cc-in.json'), JSON.stringify(out));
});
const out_dir = () => out;

/** Encoder steps (finding 186 section 1): the raw change of each SYN1 row of FM TONE for 4 and 16 encoder counts, against the DT2's (fm-pages). */
test('DN2 1.12: encoder counts per raw step of the FM TONE SYN1 rows', async () => {
  const s = h.session;
  const kit = await select(s, 0);
  const slot = async (n: number) => ((await word(s, kit + SOUND_ARRAY + 2 * (n & ~1))) >>> (n & 1 ? 0 : 16)) & 0xffff;
  const res: Record<string, number[]> = {};
  await s.press('AMP');
  await s.wait(200);
  await s.press('SYN');
  await s.wait(200);
  for (const [k, n] of [
    ['A', 25],
    ['B', 26],
    ['D', 28],
    ['E', 29],
    ['F', 30],
    ['G', 31],
  ] as const) {
    const a = await slot(n);
    await s.turn(`ENC ${k}`, 4);
    await s.wait(200);
    const b = await slot(n);
    for (let i = 0; i < 3; i++) {
      await s.turn(`ENC ${k}`, 4);
      await s.wait(100);
    }
    await s.wait(200);
    res[`${k}@${n}`] = [a, b - a, (await slot(n)) - a];
  }
  fs.writeFileSync(path.join(out, 'steps.json'), JSON.stringify(res));
});

test.runIf(widgets)('DN2 Wavetone and Swarmer panels', async () => {
  const s = h.session;
  const read = (addr: number) => word(s, addr);
  await select(s, 0);
  const dest = path.join(repoRoot(), 'out/dn2-synth');
  fs.mkdirSync(dest, { recursive: true });
  const string = async (addr: number) => {
    if (!addr) return '';
    let text = '';
    for (let i = 0; i < 48; i += 4) {
      const n = await read(addr + i);
      for (let b = 24; b >= 0; b -= 8) {
        const ch = (n >>> b) & 255;
        if (!ch) return text;
        text += String.fromCharCode(ch);
      }
    }
    return text;
  };
  for (const [name, type] of [
    ['wavetone', 1],
    ['swarmer', 3],
  ] as const) {
    const kit = await read(KIT_PTR);
    const table = 0x42433ad4 + 16 * type;
    const pages = await read(table);
    const start = await read(table + 4);
    const binds = new Map<number, { page: number; knob: number }>();
    if (pages !== (type === 1 ? 3 : 1)) throw new Error(name + ' page count ' + pages);
    for (let page = 0; page < pages; page++) {
      for (let knob = 0; knob < 8; knob++) {
        const code = await read(start + 44 * page + 8 + 4 * knob);
        if (code && code !== 10) binds.set(code, { page, knob });
      }
    }
    const rows: Array<{
      code: number;
      slot: number;
      name: string;
      short: string;
      min: number;
      max: number;
      def: number;
      cc: number;
      mask: number;
      fine: number;
      key: number;
      formatter: number;
      page?: number;
      knob?: number;
    }> = [];
    for (let index = 0; index < 40; index++) {
      const code = await read(0x42c65d18 + 4 * (type * 40 + index));
      if (!code || code >= 321) continue;
      const at = 0x401f83a4 + 60 * code;
      const v = await Promise.all(Array.from({ length: 15 }, (_, i) => read(at + i * 4)));
      if (v[0] !== type || v[1] !== 25 + index) throw new Error(JSON.stringify({ name, code, index, v }));
      rows.push({
        code,
        slot: 25 + index,
        name: await string(v[10]!),
        short: await string(v[12]!),
        min: v[2]!,
        max: v[3]!,
        def: v[4]!,
        cc: v[6]! >>> 16,
        mask: v[9]!,
        fine: v[5]!,
        key: v[7]!,
        formatter: v[13]!,
        ...binds.get(code),
      });
    }
    fs.writeFileSync(path.join(dest, name + '.json'), JSON.stringify(rows, null, 2));
    await select(s, type);
    for (let page = 0; page < pages; page++) {
      const save = async (label: string) => {
        await s.press('AMP');
        for (let i = 0; i <= page; i++) await s.press('SYN');
        await s.wait(65);
        fs.writeFileSync(path.join(dest, name + page + '-' + label + '.png'), await s.framePng());
      };
      const write = async (r: (typeof rows)[number], v: number) =>
        rpc(s, 'mem.cf.write', {
          addr: kit + SOUND_ARRAY + 2 * r.slot,
          hex: (v & 65535).toString(16).padStart(4, '0'),
        });
      for (const state of ['min', 'max', 'mid', 'def'] as const) {
        for (const r of rows) await write(r, states(r)[state]);
        await save(state);
      }
      if (process.env.DN2_EDITS) {
        for (const r of rows.filter((r) => r.page === page)) {
          const k = r.knob!;
          const label = async () => {
            const bytes = Buffer.from((await s.client.framebufferGet()).data_b64!, 'base64');
            const x = 33 + (k % 4) * 26;
            return Array.from(
              { length: 23 },
              (_, i) => (bytes[(x + i - 11) * 8 + (k < 4 ? 3 : 0)]! >> (k < 4 ? 0 : 3)) & 31,
            ).join(',');
          };
          const values =
            r.max <= 768 ? Array.from({ length: 1 + (r.max >> 8) }, (_, j) => j * 256) : [r.def, r.min, r.max];
          for (const [i, raw] of values.entries()) {
            for (const knob of rows) await write(knob, knob === r ? raw : knob.def);
            await save('idle' + k + '-' + i);
            const before = await label();
            const key = 'edit' + k + '-' + i;
            const addr = kit + SOUND_ARRAY + 2 * r.slot;
            const current = async () => ((await read(addr & ~3)) >>> (addr & 2 ? 0 : 16)) & 65535;
            for (let j = 0; j < 4; j++) {
              await s.turn('ENC ' + 'ABCDEFGH'[k]!, raw === r.max ? -4 : 4);
              await s.wait(105);
              if ((await label()) !== before) break;
            }
            fs.writeFileSync(
              path.join(dest, name + page + '-' + key + '.json'),
              JSON.stringify({ v: await current(), raw, active: (await label()) !== before }),
            );
            fs.writeFileSync(path.join(dest, name + page + '-' + key + '.png'), await s.framePng());
          }
        }
        for (const r of rows) await write(r, r.def);
      }
      if (process.env.DN2_MIXED) {
        for (let i = 0; i < 32; i++) {
          for (const r of rows) {
            const n = (i * 37 + r.slot * 61 + i * r.slot * 3) % (1 + ((r.max - r.min) >> 8));
            await write(r, r.min + n * 256);
          }
          await save('mix' + i);
        }
        if (name === 'swarmer') {
          for (let i = 0; i < 128; i++) {
            for (const r of rows) await write(r, r.slot === 26 ? 32512 : r.slot === 29 ? i * 256 : r.def);
            await save('level' + i);
          }
        }
        for (const r of rows) await write(r, r.def);
      }
      if (process.env.DN2_AXES) {
        for (let k = 0; k < 128; k++) {
          for (const r of rows.filter((r) => r.page === page))
            await write(r, Math.min(r.max, Math.max(r.min, k * 256)));
          await save(String(k));
        }
        if (name === 'wavetone' && page === 0) {
          for (const r of rows.filter((r) => r.slot === 27 || r.slot === 33)) await write(r, 256);
          for (let k = 0; k <= 120; k++) {
            for (const r of rows.filter((r) => r.page === 0)) await write(r, Math.min(r.max, Math.max(r.min, k * 256)));
            await save('harm' + k);
          }
        }
      }
    }
  }
});

// The four pitch-dependent banks are initialized by the stock boot loop.
// Use bytes from a running SHARC, never the zero-fill in the load stream.
test.runIf(process.env.DN2_BANKS === '1')('DN2 oscillator banks', async () => {
  const { dspBytes } = await import('./dsp-state.ts');
  const dest = path.join(repoRoot(), 'out/dn2-synth');
  fs.mkdirSync(dest, { recursive: true });
  const s = h.session;
  const start = 0x2001e888,
    end = 0x200779f8;
  const data = Buffer.alloc(end - start);
  for (let addr = start; addr < end; addr += 2048) {
    const chunk = await dspBytes(s, addr, Math.min(2048, end - addr));
    chunk.copy(data, addr - start);
  }
  for (const [addr, count] of [
    [start, 33],
    [0x2002f0d0, 1],
    [0x2002f8d8, 48],
    [0x20047938, 48],
    [0x2005f998, 48],
  ] as const) {
    for (let i = 0; i < count; i++) {
      const at = addr - start + 2050 * i;
      const frame = data.subarray(at, at + 2050);
      if (!frame.some((x) => x !== 0)) throw new Error('Empty bank at ' + addr.toString(16) + ' frame ' + i);
    }
  }
  fs.writeFileSync(path.join(dest, 'shapes.raw'), data);
});

test.runIf(process.env.DN2_OSC_AUDIO === '1')('DN2 oscillator reference notes', async () => {
  const s = h.session;
  const dest = path.join(repoRoot(), 'out/dn2-synth');
  fs.mkdirSync(dest, { recursive: true });
  await select(s, 0);
  for (const [name, type] of [
    ['wavetone', 1],
    ['swarmer', 3],
  ] as const) {
    await select(s, type);
    await rpc(s, 'pcm.tap', { action: 'start' });
    await rpc(s, 'pcm.tap', { action: 'capture', path: path.join(dest, name + '.wav') });
    try {
      await rpc(s, 'midi.in', { bytes: '903c64' });
      await s.wait(160);
      await rpc(s, 'midi.in', { bytes: '803c00' });
      await s.wait(90);
    } finally {
      await rpc(s, 'pcm.tap', { action: 'capture_stop' });
    }
  }
});
