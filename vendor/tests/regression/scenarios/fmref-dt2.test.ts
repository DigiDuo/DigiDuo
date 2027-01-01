/**
 * DT2 1.17 side of the FM reference A/B (scenarios/fmref.md, finding 185): the cases of `fmref.ts` played by the port (FM TONE,
 * FM DRUM) on track 1 of the DT2 emulator with the SHARC DSP, written in the run layout `tools/emulator/fmref_ab.py` reads.
 *
 * Per case (finding 185 section 1): 2.5 s of silence; the machine on track 1 (panel, once per machine); every row as the DN2 raw word: the
 * extended rows into the sound's slab (finding 175 section 2), the six parameter words, FM DRUM TUNE and the chain (`DT2_FIXED`, the DN2 rig's
 * dry path) into the Sound with their bits in the track's temporary-set mask, so that the note's trig puts them in effect; 120 BPM; the track's
 * module state zeroed before the note (the dispatch's "zeroed since the load" bit of track 1 cleared: the state the DN2 rig has after its
 * restart); 200 ms settle, USB MIDI notes on channel 1 at the case's DSP frames and a PCM tap capture (main mix). 150 frames into the first note
 * the track's DSP block (`_dk_ext_param`, halfword `slot - 25`; FM DRUM TUNE is the constant 0x4000) and the frame's stock words are checked
 * against the case. FMREF_STATE=<words> with FMREF_STATE_FRAMES=<n> (or FMREF_STATE_AT=<frames>) records the module state per DSP frame
 * (`stateDump`, the machine tap of `fmref_ab tap`).
 * Selection as fmref.test.ts: FMREF_SET=golden | tier | metrics (the metrics tier alone) | all, FMREF_MATCH=<regex>, FMREF_OUT=<dir>. FMREF_REPEAT=n plays each case n times
 * (files `@r<k>`; the determinism check). `fmref_ab reduce` keeps the metrics and deletes the metrics-tier WAVs.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { expect } from 'vitest';
import { repoRoot, type Session } from '@digi/test-support';
import { liveArtifacts } from '../runtime/artifacts.ts';
import { dspWords, frames, runToFrame } from '../runtime/dsp-state.ts';
import { rpc } from '../runtime/guest-access.ts';
import { memory } from '../runtime/memory.ts';
import { dynType } from '../runtime/project-kit.ts';
import { planSymbol, prepareRuntimePlan } from '../runtime/runtime-plan.ts';
import { runtimeTests } from '../runtime/ready.ts';
import { setup } from '../../../modules/machine/tkt/fm-tone/tests/fm-device.ts';
import { BLOCK, RATE, cases, golden, loadMatrix, matrixFile, type Case, type Matrix } from './fmref.ts';

const root = repoRoot();
const matrix: Matrix = loadMatrix();
const all = cases(matrix);
const set = process.env.FMREF_SET ?? 'golden';
const match = process.env.FMREF_MATCH ? new RegExp(process.env.FMREF_MATCH) : undefined;
const repeat = Number(process.env.FMREF_REPEAT ?? 1);
const pick = (): Case[] =>
  set === 'all'
    ? all
    : set === 'tier'
      ? all.filter((c) => c.tier === 'golden')
      : set === 'metrics'
        ? all.filter((c) => c.tier === 'metrics')
        : golden(matrix, all);
const selected = pick().filter((c) => !match || match.test(c.id));
const out = process.env.FMREF_OUT
  ? path.resolve(root, process.env.FMREF_OUT)
  : path.join(root, 'out/refs-dt2-fm', `${set}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
const MIN_FREE_GB = 5;

/** The module and machine of each matrix machine. */
const MODULE: Record<string, [string, string, string]> = {
  tone: ['tkt/fm-tone', 'fm_tone', 'modules/machine/tkt/fm-tone/src/rows.c'],
  drum: ['tkt/fm-drum', 'fm_drum', 'modules/machine/tkt/fm-drum/src/rows.c'],
};
/** The mirror index of parameter word j (`[adapter.machine] param_slots` B C E F G H). */
const PARAM_MIRROR = [26, 27, 31, 32, 33, 34];
const TUNE_MIRROR = 25;

/**
 * The DT2 chain as the DN2 rig's `fixed` words (fmref-matrix.json): DT2 mirror index (finding 02; the 1.17 descriptor table) and value.
 * Not set: the filter machine and its TYPE (the track's default multimode, LP), the filter envelope times (depth 0), amp MODE (default), the
 * kit FX and master (defaults of the harness card). Differences against the DN2 chain: finding 185 section 3.
 */
const DT2_FIXED: [number, number, string][] = [
  [4, 0, 'LFO1 DEST'],
  [8, 0x4000, 'LFO1 DEP'],
  [12, 0, 'LFO2 DEST'],
  [16, 0x4000, 'LFO2 DEP'],
  [20, 0, 'LFO3 DEST'],
  [24, 0x4000, 'LFO3 DEP'],
  [36, 0x7f00, 'FLTR FREQ'],
  [37, 0, 'FLTR RESO'],
  [38, 0x4000, 'FLTR ENV depth'],
  [45, 0, 'FLTR BASE'],
  [46, 0x7f00, 'FLTR WDTH'],
  [48, 0, 'FLTR KEY.T'],
  [49, 0, 'AMP DEL'],
  [50, 0, 'AMP ATK'],
  [51, 0x7f00, 'AMP HOLD'],
  [52, 0x2000, 'AMP DEC'],
  [53, 0x7f00, 'AMP SUS'],
  [54, 0x1800, 'AMP REL'],
  [55, 0, 'DEL send'],
  [56, 0, 'REV send'],
  [57, 0, 'CHR send'],
  [58, 0x4000, 'AMP PAN'],
  // the DN2 rig's 0x6e00, the default: the modules' output gain takes the 10.38 dB by which the DT2 chain is louder (finding 185 section 3,
  // finding 190), so the chains then have the same gain and the DT2's soft clip stays out of the way
  [59, Number(process.env.FMREF_DT2_VOL ?? 0x6e00), 'AMP VOL'],
  [63, 0x3f00, 'PORT off'],
  [64, 0, 'BR'],
  [65, 0, 'SRR'],
  [67, 0, 'OVER'],
];

interface Row {
  short: string;
  def: number;
  at: 'P' | 'X' | 'T';
  index: number;
  slot: number;
}
/** The rows of a module's `src/rows.c`: storage kind (parameter word, extended row, stock TUNE), index and DN2 slot (ROW columns 10, 11, 14). */
function rows(file: string): Row[] {
  const text = fs.readFileSync(path.join(root, file), 'utf8').replace(/NRPN\((\d+)\)/g, '$1');
  const body = text.slice(text.indexOf('_rows[') + 1);
  return [...body.matchAll(/ROW\(("[^"]*"),\s*("[^"]*"),([^)]*)\)/g)].map((m) => {
    const a = m[3]!.split(',').map((s) => s.trim());
    return {
      short: JSON.parse(m[2]!),
      def: Number(a[2]),
      at: a[7] as Row['at'],
      index: Number(a[8]),
      slot: Number(a[11]),
    };
  });
}
const ROWS = Object.fromEntries(Object.entries(MODULE).map(([k, [, , f]]) => [k, rows(f)]));

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const hex16 = (v: number) => (v & 0xffff).toString(16).padStart(4, '0');
const hex32 = (v: number) => (v >>> 0).toString(16).padStart(8, '0');

async function cfWrite(s: Session, addr: number, hex: string) {
  await rpc(s, 'mem.cf.write', { addr, hex });
}
/** Track 1's stock words in the vector-191 frame the DSP gets (`0x80005b50 + 0x22 + 0x8e t`, finding 184 section 2). */
const FRAME = 0x80005b50 + 0x22;
/** Track 1's mask of temporarily set stock words (96 bits), which the stock restore `0x400d9210` reads at a trig. */
const TEMP_MASK = 0x47db461c;

fs.mkdirSync(path.join(out, 'cases'), { recursive: true });
fs.writeFileSync(
  path.join(out, 'manifest.json'),
  JSON.stringify(
    {
      firmware: 'DT2 1.17 patched (devtest), FM TONE + FM DRUM + XFADE',
      dsp: 'sharc',
      matrixSha256: sha(fs.readFileSync(matrixFile)),
      set,
      match: process.env.FMREF_MATCH ?? null,
      repeat,
      route:
        'parameters: mem.cf.write of the DN2 raw words into track 1 sound (stock words Sound+0x14+2i, slab Sound+0x140); machine: SRC list; notes: USB MIDI channel 1; module state zeroed per case',
      fixed: DT2_FIXED.map(([index, value, name]) => ({ index, value, name })),
      cases: selected.map((c) => c.id),
    },
    null,
    1,
  ),
);

runtimeTests(
  `FM reference A/B, DT2 side: ${selected.length} cases (${set})`,
  async (runtime) => {
    const { session } = runtime;
    const artifacts = liveArtifacts(session, 'fmref-dt2');
    const fm = await setup(runtime, artifacts);
    const mem = memory(session);
    const table = planSymbol(await prepareRuntimePlan(session, artifacts, ['voices.rows']), 'voices.rows');
    const types: Record<string, number> = {};
    let current: string | undefined;
    const errors: { id: string; error: string }[] = [];

    /** Clear "track 1's state zeroed since the load" in the dispatch rows of `type`: the next note-on zeroes the whole state (the module's first-use init). */
    /** Set (`seen`) or clear track 1's bit "zeroed since the load" in the dispatch rows of `type`: clear, the next note-on zeroes the whole
     * state (the module's first-use init); set, the state stays as it is. */
    const freshState = async (type: number, seen = false) => {
      const words = await dspWords(session, table, 24 * 16);
      let hit = 0;
      for (let r = 0; r < 16; r++) {
        const w0 = words[24 * r]!;
        if (w0 === 0) break;
        if (w0 !== type) continue;
        const bits = words[24 * r + 23]!;
        await rpc(session, 'dsp.patch', {
          text: `DM ${hex32(table + 4 * (24 * r + 23))} ${hex32(seen ? bits | 1 : bits & ~1)}\n`,
        });
        hit++;
      }
      if (!hit) throw new Error(`no dispatch row of type ${type}`);
    };

    /** The DN2 rig plays at 120 BPM; the harness project of the DT2 at another tempo. FM TONE's setup takes the tempo (record w0x8f), so the
     * clock's tempo word (BPM x 120, `0x402b67fc`, finding 184 section 1) is set to 120 BPM; the DSP block's word 22 then holds 120.0. */
    const TEMPO = 0x402b67fc;
    const setTempo = async () => {
      const w = await mem.cf(TEMPO);
      if (w === 120 * 120 || w >>> 16 === 120 * 120) return;
      if (w >>> 16 === 0) await cfWrite(session, TEMPO, hex32(120 * 120));
      else await cfWrite(session, TEMPO, hex16(120 * 120));
    };
    const runCase = async (c: Case, tag: string) => {
      const [module, machine] = MODULE[c.machine]!;
      if (current !== c.machine) {
        await rpc(session, 'run.mode', { mode: 'free' });
        await fm.machine(module, machine);
        types[c.machine] = await dynType(session, fm.plan, module, machine);
        current = c.machine;
      }
      await rpc(session, 'run.mode', { mode: 'paused' });
      // the release of the case before ends first (the DN2 rig restarts per case; the DT2 amp release of AMP REL 0x1800 is still at about
      // -40 dB when a capture ends): FMREF_QUIET_MS of silence, 2.5 s by default
      await runToFrame(
        session,
        (await frames(session)) + Math.round((Number(process.env.FMREF_QUIET_MS ?? 2500) * RATE) / 1000 / BLOCK),
      );
      const type = types[c.machine]!;
      // the base of the type's state array (row word 17; track 1's state is the first), read once while no DSP frame is in flight
      const rowsAtStart = await dspWords(session, table, 24 * 16);
      const stateArray = rowsAtStart[24 * [...Array(16).keys()].find((k) => rowsAtStart[24 * k] === type)! + 17]!;
      const stateBase = async () => stateArray;
      const sound = (await mem.cf(0x80004704)) + 0x34; // track 1's Sound (kit_t + 0x34, finding 02)
      // the slab: the header names the machine (written here when the machine change left none), then every extended row (default, else the case's word)
      const xrows = ROWS[c.machine]!.filter((r) => r.at === 'X');
      await cfWrite(
        session,
        sound + 0x140,
        hex32(0x444b5831) + hex32(((type & 0xff) << 24) | (xrows.length << 16) | 1) + hex32(0x444b5831),
      );
      const mc = matrix.machines[c.machine]!;
      const byslot = new Map(ROWS[c.machine]!.map((r) => [r.slot, r]));
      const stockWrites = new Map<number, number>();
      const slab = new Map<number, number>(xrows.map((r) => [r.index, r.def]));
      for (const p of mc.params) {
        const r = byslot.get(p.slot);
        if (!r) throw new Error(`${c.id}: no row for ${p.name} (slot ${p.slot})`);
        const v = c.params[p.name]!;
        if (r.at === 'X') slab.set(r.index, v);
        else stockWrites.set(r.at === 'T' ? TUNE_MIRROR : PARAM_MIRROR[r.index]!, v);
      }
      // slab entries: row e in entry 1 + e/4, word (e%4)/2, high half for even e; word 2 = word 0
      const entries = new Map<number, number[]>();
      for (const [e, v] of slab) {
        const entry = 1 + (e >> 2);
        if (!entries.has(entry)) {
          const a = sound + 0x140 + 12 * entry;
          entries.set(entry, [await mem.cf(a), await mem.cf(a + 4)]);
        }
        const ws = entries.get(entry)!;
        const w = (e % 4) >> 1;
        ws[w] =
          e % 2 === 0 ? ((ws[w]! & 0xffff) | ((v & 0xffff) << 16)) >>> 0 : ((ws[w]! & 0xffff0000) | (v & 0xffff)) >>> 0;
      }
      for (const [entry, [w0, w1]] of entries)
        await cfWrite(session, sound + 0x140 + 12 * entry, hex32(w0!) + hex32(w1!) + hex32(w0!));

      // FM TONE has no TUNE row: the stock TUNE word (folded into the pitch by the dispatch: pitch + word - 0x4000) at its centre
      if (c.machine === 'tone') stockWrites.set(TUNE_MIRROR, 0x4000);
      // The stock words reach the track's mirror (the frame the DSP gets) only through the firmware's setters: a word written into the
      // Sound alone stays there. At each trig the stock restore `0x400d9210` copies into the mirror, from the Sound, every word whose bit
      // is set in the track's mask of temporarily set words (3 words at `0x47db461c + 12 t`; a lock or a CC sets it). So the runner
      // writes the Sound words and sets their bits: the case's note-on then puts them in effect, as a sound's values after a trig.
      for (const [index, value] of DT2_FIXED) stockWrites.set(index, value);
      const mask = [await mem.cf(TEMP_MASK), await mem.cf(TEMP_MASK + 4), await mem.cf(TEMP_MASK + 8)];
      for (const [index, value] of stockWrites) {
        await cfWrite(session, sound + 0x14 + 2 * index, hex16(value));
        mask[index >> 5] = (mask[index >> 5]! | (1 << (index & 31))) >>> 0;
      }
      await cfWrite(session, TEMP_MASK, mask.map(hex32).join(''));
      const stock: number[] = [];
      for (let i = 0; i < 71; i++) stock.push((await mem.half(sound + 0x14 + 2 * i)) & 0xffff);
      await freshState(type);
      await setTempo();

      const caseFile = path.join(out, 'cases', `${c.id.replaceAll('/', '__')}${tag}`);
      await rpc(session, 'pcm.tap', { action: 'start' });
      await runToFrame(session, (await frames(session)) + Math.round((matrix.capture.settleMs * RATE) / 1000 / BLOCK));
      const at = await frames(session);
      const wav = `${caseFile}.wav`;
      await rpc(session, 'pcm.tap', { action: 'capture', path: wav });
      const events = c.notes
        .flatMap((n) => [
          { frame: n.on, bytes: [0x90, n.note, n.velocity], kind: 'on' },
          { frame: n.off, bytes: [0x80, n.note, 0], kind: 'off' },
        ])
        .sort((a, b) => a.frame - b.frame || (a.kind === 'off' ? -1 : 1));
      const sent: { kind: string; note: number; frame: number }[] = [];
      const probeAt = c.notes[0]!.on + 150;
      // FMREF_STATE=<words> with FMREF_STATE_AT=<frames after the first note-on, comma separated>: the track's module state at those frames
      const stateAt = (process.env.FMREF_STATE_AT ?? '')
        .split(',')
        .filter(Boolean)
        .map((x) => c.notes[0]!.on + Number(x));
      const stateDump: { frame: number; words: number[] }[] = [];
      const peekErrors: string[] = [];
      let blockCheck:
        | {
            mismatches: { slot: number; want: number; got: number }[];
            frameBad: { index: number; want: number; got: number }[];
          }
        | undefined;
      const marks = [
        ...events,
        { frame: probeAt, bytes: [] as number[], kind: 'probe' },
        ...stateAt.map((frame) => ({ frame, bytes: [] as number[], kind: 'state' })),
        // FMREF_POKE=<json {state word: value}> at FMREF_POKE_AT frames after the first note-on (a diagnostic of finding 185)
        ...(process.env.FMREF_POKE
          ? [{ frame: c.notes[0]!.on + Number(process.env.FMREF_POKE_AT ?? 1), bytes: [] as number[], kind: 'poke' }]
          : []),
      ];
      for (const e of marks.sort((a, b) => a.frame - b.frame)) {
        await runToFrame(session, at + e.frame);
        if (e.kind === 'poke') {
          const base = await stateBase();
          const pokes = JSON.parse(fs.readFileSync(process.env.FMREF_POKE!, 'utf8')) as Record<string, number>;
          const text = Object.entries(pokes)
            .map(([w, v]) => `DM ${hex32(base + 4 * Number(w))} ${hex32(v)}`)
            .join('\n');
          await rpc(session, 'dsp.patch', { text: `${text}\n` });
          continue;
        }
        if (e.kind === 'state') {
          const f = (await frames(session)) - at;
          const base = await stateBase();
          try {
            stateDump.push({ frame: f, words: await dspWords(session, base, Number(process.env.FMREF_STATE ?? 0x90)) });
          } catch (err) {
            throw new Error(`state of type ${type} at ${base}: ${String(err)}`);
          }
          continue;
        }
        if (e.kind === 'probe') {
          const words = await fm.block();
          const half = (k: number) => (k & 1 ? words[k >> 1]! >>> 16 : words[k >> 1]! & 0xffff);
          const mismatches = mc.params
            .map((p) => {
              const want = c.machine === 'drum' && p.name === 'TUNE' ? 0x4000 : c.params[p.name]! & 0xffff;
              return { slot: p.slot, want, got: half(p.slot - 25) };
            })
            .filter((x) => x.want !== x.got);
          const frameBad: { index: number; want: number; got: number }[] = [];
          for (const [index, value] of stockWrites) {
            const got = (await mem.half(FRAME + 2 * index)) & 0xffff;
            if (got !== (value & 0xffff)) frameBad.push({ index, want: value & 0xffff, got });
          }
          if (c.machine === 'tone' && words[22] !== 0x42f00000)
            frameBad.push({ index: -22, want: 0x42f00000, got: words[22]! });
          blockCheck = { mismatches, frameBad };
          continue;
        }
        sent.push({ kind: e.kind, note: e.bytes[1]!, frame: (await frames(session)) - at });
        await rpc(session, 'midi.usb.in', { bytes: Buffer.from(e.bytes).toString('hex') });
        // FMREF_STATE_FRAMES=<n>: after the first note-on, the module state at every DSP frame for n frames (steps of 20,000 instructions)
        if (e.kind === 'on' && sent.length === 1 && process.env.FMREF_STATE_FRAMES) {
          const end = at + e.frame + Number(process.env.FMREF_STATE_FRAMES);
          let lastFrame = -1;
          for (let f = await frames(session); f < end; f = await frames(session)) {
            if (f !== lastFrame)
              try {
                stateDump.push({
                  frame: f - at,
                  words: await dspWords(session, await stateBase(), Number(process.env.FMREF_STATE ?? 0x90)),
                });
                lastFrame = f;
              } catch (err) {
                // a peek while the DSP frame is in flight: the next step reads it
                peekErrors.push(`${String(err)} at 0x${(await stateBase()).toString(16)}`);
              }
            await session.client.step(20_000, { timeout_wall_s: 60 });
          }
        }
      }
      await runToFrame(session, at + c.frames);
      await rpc(session, 'pcm.tap', { action: 'capture_stop' });
      const pcm = fs.readFileSync(wav);
      fs.writeFileSync(
        `${caseFile}.json`,
        JSON.stringify(
          {
            id: c.id,
            variant: tag || undefined,
            tier: c.tier,
            machine: mc.label,
            type,
            params: c.params,
            notes: c.notes.map((n) => ({ ...n, onSample: n.on * BLOCK, offSample: n.off * BLOCK })),
            midi: sent.map((x) => ({ ...x, sample: x.frame * BLOCK })),
            triggerSample: (sent.find((x) => x.kind === 'on')?.frame ?? 0) * BLOCK,
            captureStartFrame: at,
            captureFrames: c.frames,
            wav: path.basename(wav),
            wavSha256: sha(pcm),
            dspBlock: blockCheck,
            stock,
            stateDump: stateDump.length ? stateDump : undefined,
            peekErrors: peekErrors.length ? peekErrors.slice(0, 3) : undefined,
          },
          null,
          1,
        ),
      );
      if (blockCheck?.mismatches.length || blockCheck?.frameBad.length)
        throw new Error(`${c.id}: the DSP block differs from the case: ${JSON.stringify(blockCheck)}`);
    };

    let n = 0;
    for (const c of selected)
      for (let k = 0; k < repeat; k++) {
        try {
          await runCase(c, repeat > 1 ? `@r${k}` : '');
        } catch (e) {
          errors.push({ id: c.id, error: String(e) });
          fs.writeFileSync(path.join(out, 'errors.json'), JSON.stringify(errors, null, 1));
          if (errors.length > 20) throw e;
        }
        if (++n % 10 === 0) {
          fs.writeFileSync(path.join(root, 'out/dn2-fm.heartbeat'), '');
          const { bavail, bsize } = fs.statfsSync(out);
          if ((bavail * bsize) / 1e9 < MIN_FREE_GB) throw new Error(`under ${MIN_FREE_GB} GB free: stopping`);
        }
      }
    fs.writeFileSync(path.join(out, 'errors.json'), JSON.stringify(errors, null, 1));
    expect(errors, 'every case ran').toEqual([]);
  },
  { dsp: 'sharc', devices: ['dt2'], patchSet: 'devtest' },
);
