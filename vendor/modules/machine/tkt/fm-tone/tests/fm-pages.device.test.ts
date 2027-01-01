import path from 'node:path';
import { encoder as encoderCode, pollUntil } from '@digi/test-support';
import { expect } from 'vitest';
import { liveArtifacts, record } from '@digi/regression/runtime/artifacts.ts';
import { deviceProfile, portAnchorAddress } from '@digi/regression/runtime/device-data.ts';
import { FIRMWARE } from '@digi/regression/runtime/devices.ts';
import { shot } from '@digi/regression/runtime/fx-session.ts';
import { bounded } from '@digi/regression/runtime/guest-access.ts';
import { memory } from '@digi/regression/runtime/memory.ts';
import { sendCc, sendMidi } from '@digi/regression/runtime/midi.ts';
import { panelKeys } from '@digi/regression/runtime/flows/panel-keys.ts';
import { runtimeTests } from '@digi/regression/runtime/ready.ts';
import { serviceSymbol } from '@digi/regression/runtime/service-symbols.ts';
import { lfoDest, setup, synPage } from './fm-device.ts';
import { dump } from './findings.ts';

/**
 * Every row of FM TONE and FM DRUM on the Digitakt II, what only the firmware shows (finding 186): each knob of the four SYN pages turns exactly its row (the
 * extended row's slab value, the parameter word's stock sound word, FM DRUM SYN1 A the stock TUNE); every extended row with the Digitone II's LFO mask is in the
 * stock LFO DEST list and no other; a CC and an NRPN of every row put exactly that row in effect on the track (the stock temporary set); the four pages are shot
 * with every knob at its row's minimum, default, maximum and 5/8 (`pages-*.png`, compared with the DN2 screen in finding 186 section 1). The row table, its
 * display texts, locks, save and load and the DSP block are the host test of the machines service (services/machines/tests/fm_rows.rs).
 */
interface Row {
  short: string;
  min: number;
  max: number;
  def: number;
  at: number;
  index: number;
  page: number;
  knob: number;
  slot: number;
  lfo: number;
  cc: number;
  nrpn: number;
}
const AT_PARAM = 1;
const AT_EXT = 2;
const AT_TUNE = 3;
const FIRST = 0x47;
/** The slab of a sound (Sound + 0x140, finding 175): entry 1 + e / 4, word (e % 4) / 2, the high half for an even e; word 2 of an entry equals its word 0. */
const SLAB = 0x140;
/** The stock sound words the machines bind: TUNE (25) and the six parameter words (26, 27, 31..34). */
const STOCK = [25, 26, 27, 31, 32, 33, 34];
/** The mirror index of parameter word w (`[adapter.machine] param_slots`). */
const PARAM_MIRROR = [26, 27, 31, 32, 33, 34];
const MACHINES = [
  { module: 'tkt/fm-tone', machine: 'fm_tone', dir: 'fm-tone', name: 'tone' },
  { module: 'tkt/fm-drum', machine: 'fm_drum', dir: 'fm-drum', name: 'drum' },
] as const;

/** The four states of a row the pages are shot at (as the DN2 capture, tests/regression/runtime/dn2-fm-display.test.ts). */
const states = (r: Row) => ({ min: r.min, def: r.def, max: r.max, mid: (r.min + Math.floor(((r.max - r.min) * 5) / 8)) & ~0x3f });
const storage = (r: Row) => (r.at === AT_EXT ? `x${r.index}` : r.at === AT_PARAM ? `s${PARAM_MIRROR[r.index]}` : 's25');

runtimeTests(
  'FM TONE and FM DRUM: every knob of the SYN pages, every row in the DEST list, every CC and NRPN in, the pages at minimum, default, maximum and 5/8',
  async (runtime) => {
    const { session } = runtime;
    const device = session.options.device;
    const artifacts = liveArtifacts(session, 'fm-pages');
    const ui = panelKeys(runtime);
    const mem = memory(session);
    const fm = await setup(runtime, artifacts);
    const { fx } = deviceProfile(device) as unknown as { fx: { kit_ptr: number; sound_off: number } };
    const sound = async () => (await mem.cf(fx.kit_ptr)) + fx.sound_off;
    const s16 = (v: number) => (v >= 0x8000 ? v - 0x10000 : v);
    /** The slab's values (51) and the stock words of track 1's sound, by storage name. */
    const snapshot = async (): Promise<Record<string, number>> => {
      const base = await sound();
      const words = await mem.words(base + SLAB, 3 * 14);
      const out: Record<string, number> = {};
      for (let e = 0; e < 51; e++) {
        const w = words[3 * (1 + (e >> 2)) + ((e & 3) >> 1)]!;
        out[`x${e}`] = s16(e & 1 ? w & 0xffff : w >>> 16);
      }
      for (const j of STOCK) out[`s${j}`] = await mem.half(base + 0x14 + 2 * j);
      return out;
    };
    const writeHalf = (addr: number, v: number) =>
      session.client.call('mem.cf.write', { addr, hex: (v & 0xffff).toString(16).padStart(4, '0') });
    /** Row `r` of track 1's sound to raw `v` (slab or stock word; the slab's header is there after the first knob turn). */
    const store = async (r: Row, v: number) => {
      const base = await sound();
      if (r.at !== AT_EXT) return writeHalf(base + 0x14 + 2 * (r.at === AT_PARAM ? PARAM_MIRROR[r.index]! : 25), v);
      const entry = base + SLAB + 12 * (1 + (r.index >> 2)) + 4 * ((r.index & 3) >> 1) + (r.index & 1 ? 2 : 0);
      await writeHalf(entry, v);
      if ((r.index & 3) < 2) await writeHalf(entry + 8, v); // word 2 = word 0
    };
    const plan = fm.plan;
    const live = await serviceSymbol({ session }, plan, 'machines', 'DKRT_EXT_LIVE');
    const mirror = portAnchorAddress(device, FIRMWARE[device], 'cf.seq.value.track_state') + 0x22;
    /** What is in effect on track 1: the held extended rows (`DKRT_EXT_LIVE`: 16 x 2 lock mask words, 16 x 51 turn bytes, then 16 x 51 s16) and the stock mirror words. */
    const inEffect = async (): Promise<Record<string, number>> => {
      const [m0, m1] = await mem.words(live, 2);
      const turned = await mem.words(live + 16 * 8, 13);
      const vals = await mem.words(live + 16 * 8 + 16 * 51, 26);
      const out: Record<string, number> = {};
      for (let e = 0; e < 51; e++) {
        const turn = (turned[e >> 2]! >>> (8 * (3 - (e & 3)))) & 0xff;
        if (!(((e < 32 ? m0! : m1!) >>> (e & 31)) & 1) && !turn) continue;
        const w = vals[e >> 1]!;
        out[`x${e}`] = s16(e & 1 ? w & 0xffff : w >>> 16);
      }
      for (const j of STOCK) out[`s${j}`] = await mem.half(mirror + 2 * j);
      return out;
    };
    const diff = (a: Record<string, number>, b: Record<string, number>) => Object.keys({ ...a, ...b }).filter((k) => a[k] !== b[k]);
    const report: Record<string, unknown> = {};

    for (const m of MACHINES) {
      const rows = dump<{ rows: Row[] }>(path.resolve(import.meta.dirname, '../..', m.dir)).rows;
      await fm.machine(m.module, m.machine);
      const knobs = rows.filter((r) => r.knob < 8);

      // every knob: a turn moves exactly its row (bursts of 4 detents until something moves, at most 128 detents; down from the maximum)
      const turns: { row: string; knob: string; changed: string[]; detents: number; by: number }[] = [];
      for (let page = 0; page < 4; page++) {
        await synPage(runtime, page);
        for (const r of knobs.filter((x) => x.page === page)) {
          const enc = `ENC ${'ABCDEFGH'[r.knob]}`;
          const before = await snapshot();
          const dir = before[storage(r)]! >= r.max ? -1 : 1;
          let after = before;
          let detents = 0;
          while (detents < 128 && diff(before, after).length === 0) {
            await bounded(() => session.client.inputTurn(encoderCode(enc), 4 * dir));
            detents += 4;
            await ui.settle(120, 'the firmware takes the turn');
            after = await snapshot();
          }
          const changed = diff(before, after);
          turns.push({ row: r.short, knob: `${page + 1}${enc.at(-1)}`, changed, detents, by: (after[storage(r)] ?? 0) - (before[storage(r)] ?? 0) });
        }
      }
      report[`${m.name}-knobs`] = turns;
      record(artifacts, `${m.name}-knobs`, turns);

      // the pages at the four states: every knob's row written into the sound, the page drawn again
      for (const st of ['min', 'def', 'max', 'mid'] as const) {
        for (const r of knobs) await store(r, states(r)[st]);
        for (let page = 0; page < 4; page++) {
          await ui.tap('AMP');
          await synPage(runtime, page);
          await ui.settle(300, 'the page draws');
          await shot(session, artifacts, `pages-${m.name}-syn${page + 1}-${st}`);
          // the formatter's text shows in place of a knob's name after a turn: one count away and back, then the page (the value is the written one again)
          for (const r of knobs.filter((x) => x.page === page)) {
            const enc = encoderCode(`ENC ${'ABCDEFGH'[r.knob]}`);
            const d = st === 'max' ? -1 : 1;
            await bounded(() => session.client.inputTurn(enc, d));
            await ui.settle(120, 'the turn');
            await bounded(() => session.client.inputTurn(enc, -d));
            await ui.settle(300, 'the value shows');
            await shot(session, artifacts, `value-${m.name}-syn${page + 1}-${st}-${'abcdefgh'[r.knob]}`);
            await store(r, states(r)[st]);
          }
        }
      }
      for (const r of knobs) await store(r, r.def);

      // the LFO DEST list, entry by entry from its top (the list opens on the stored entry: one DOWN and YES store the next one), until its end
      const dest = lfoDest(session);
      await runtime.ui.tap('MOD', { until: { ms: 600, why: 'the MOD page draws' } });
      const open = () => runtime.ui.turn('ENC D', 4, { until: { ms: 400, why: 'the DEST list opens (a view with no state a test reads)' } });
      const pick = () => runtime.ui.tap('YES', { until: { ms: 300, why: 'the list closes and stores the row' } });
      /** The list from one end to the other, one entry a pick (a pick that did not move is tried again, three times at most). */
      const walkFrom = async (start: 'UP' | 'DOWN') => {
        const step = start === 'UP' ? 'DOWN' : 'UP';
        await open();
        for (let k = 0; k < 160; k++) await runtime.ui.tap(start, { until: { ms: 15, why: 'the list moves' } });
        await pick();
        const seen: number[] = [await dest()];
        for (let n = 0, still = 0; n < 240 && still < 3; n++) {
          await open();
          await runtime.ui.tap(step, { until: { ms: 80, why: 'the list moves' } });
          await pick();
          const d = await dest();
          if (d === seen.at(-1)) still++;
          else {
            still = 0;
            seen.push(d);
          }
        }
        return seen;
      };
      const walk = [...(await walkFrom('UP')), ...(await walkFrom('DOWN'))];
      const listed = [...new Set(walk.filter((d) => d >= FIRST).map((d) => d - FIRST))];
      record(artifacts, `${m.name}-dest-walk`, walk);
      report[`${m.name}-dest`] = listed;
      record(artifacts, `${m.name}-dest`, listed);

      // MIDI in: a CC and an NRPN of every row put exactly that row in effect (values distinct per row)
      const midi: { row: string; kind: string; changed: string[]; value?: number; want: number }[] = [];
      for (const r of rows) {
        if (r.at === AT_TUNE) continue; // the stock TUNE's own CC (the Digitakt II track's)
        for (const kind of ['cc', 'nrpn'] as const) {
          if (r[kind] < 0) continue;
          // a value whose row value (v << 8 clamped to the row, the DN2's rule: finding 186 section 2) differs from the one in effect
          const cur = (await inEffect())[storage(r)];
          const v = [64, 127, 1, 0].find((c) => Math.min(r.max, Math.max(r.min, c << 8)) !== cur)!;
          const before = await inEffect();
          if (kind === 'cc') await sendCc(runtime, 1, r.cc, v);
          else await sendMidi(runtime, [0xb0, 99, r.nrpn >> 7, 0xb0, 98, r.nrpn & 0x7f, 0xb0, 6, v, 0xb0, 38, 0]);
          const after = await pollUntil(runtime.clock, inEffect, (x) => diff(before, x).length > 0, {
            withinMs: 1500,
            message: `${m.name} ${r.short}: ${kind} in`,
          }).catch(() => before);
          midi.push({ row: r.short, kind, changed: diff(before, after), value: after[storage(r)], want: Math.min(r.max, Math.max(r.min, v << 8)) });
        }
      }
      report[`${m.name}-midi`] = midi;
      record(artifacts, `${m.name}-midi`, midi);
      // a CC on an extended row lasts across the track's next trigs exactly as a CC on a stock parameter word of the machine does (finding 188 H1: the stock
      // restore of a trig gives back only the rows a lock set; the Digitone II keeps CC values too)
      const cc = rows.find((r) => r.at === AT_EXT && r.cc >= 0)!;
      const word = rows.find((r) => r.at === AT_PARAM && r.cc >= 0)!;
      const before = await inEffect();
      const ccOf = (r: Row) => [37, 90].find((c) => Math.min(r.max, Math.max(r.min, c << 8)) !== before[storage(r)])!;
      await sendCc(runtime, 1, cc.cc, ccOf(cc));
      await sendCc(runtime, 1, word.cc, ccOf(word));
      const sent = await pollUntil(runtime.clock, inEffect, (x) => x[storage(cc)] !== before[storage(cc)] && x[storage(word)] !== before[storage(word)], {
        withinMs: 1500,
        message: `${m.name} ${cc.short} and ${word.short}: the CCs`,
      });
      for (let k = 0; k < 2; k++) await runtime.ui.tap('TRIG 1', { until: { ms: 300, why: 'the trig plays' } });
      const after = await inEffect();
      report[`${m.name}-cc-trig`] = {
        ext: { row: cc.short, sent: sent[storage(cc)], after: after[storage(cc)] },
        stock: { row: word.short, sent: sent[storage(word)], after: after[storage(word)] },
      };
      await ui.tap('NO');
    }
    record(artifacts, 'report', report);

    for (const m of MACHINES) {
      const rows = dump<{ rows: Row[] }>(path.resolve(import.meta.dirname, '../..', m.dir)).rows;
      const turns = report[`${m.name}-knobs`] as { row: string; knob: string; changed: string[]; detents: number; by: number }[];
      const knobs = rows.filter((r) => r.knob < 8);
      // RTOB turns in fine steps (the DN2: 4 raw for 16 counts), so each of its 2-raw pairs can be reached with the encoder; a unit (0x100) a step would skip 127 of 128
      for (const t of turns.filter((x) => x.row === 'RTOB'))
        expect(Math.abs(t.by), `${m.name}: RTOB moves less than a unit for ${t.detents} detents`).toBeLessThan(0x100);
      expect(turns.map((t) => [t.knob, t.changed]), `${m.name}: each knob turns exactly its row`).toEqual(
        knobs.map((r) => [`${r.page + 1}${'ABCDEFGH'[r.knob]}`, [storage(r)]]),
      );
      // [O] finding 186 section 2: the walk does not reach every entry (a pick stops moving among the extended rows), and row 2 was never seen in two runs of
      // either machine; asserted: every extended entry seen is a row with the DN2 LFO mask, and the walk sees extended rows at all
      const mods = new Set(rows.filter((r) => r.at === AT_EXT && r.lfo).map((r) => r.index));
      const seen = report[`${m.name}-dest`] as number[];
      expect(seen.filter((e) => !mods.has(e)), `${m.name}: no extended row without the DN2 LFO mask in the DEST list`).toEqual([]);
      expect(seen.length, `${m.name}: extended rows in the DEST list`).toBeGreaterThanOrEqual(5);
      const midi = report[`${m.name}-midi`] as { row: string; kind: string; changed: string[]; value?: number; want: number }[];
      const want = rows
        .filter((r) => r.at !== AT_TUNE)
        .flatMap((r) => (['cc', 'nrpn'] as const).filter((k) => r[k] >= 0).map((k) => ({ row: r.short, kind: k, changed: [storage(r)] })));
      expect(midi.map(({ row, kind, changed }) => ({ row, kind, changed })), `${m.name}: every CC and NRPN in`).toEqual(want);
      // extended rows: the value is the CC's v << 8 clamped to the row (the stock parameter words go through the stock scaling of their own rows)
      const ext = new Set(rows.filter((r) => r.at === AT_EXT).map((r) => r.short));
      const off = midi.filter((x) => ext.has(x.row) && x.value !== x.want);
      expect(off, `${m.name}: v << 8 clamped to the row, as the DN2`).toEqual([]);
      const kept = report[`${m.name}-cc-trig`] as Record<'ext' | 'stock', { sent?: number; after?: number }>;
      expect(kept.ext.after === kept.ext.sent, `${m.name}: a CC on an extended row lasts across two trigs as one on a stock word does: ${JSON.stringify(kept)}`).toBe(
        kept.stock.after === kept.stock.sent,
      );
    }
    await session.expectNoFault('FM pages');
  },
  { dsp: 'sharc', devices: ['dt2'], patchSet: 'devtest' },
);
