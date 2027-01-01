/**
 * The Digitone II's per-block smoother on the FM rows (DN2 1.12 stock emulator, SHARC): the reference the DT2 port's extended-row glide is matched to
 * (finding 187). Per machine (FM TONE, FM DRUM) and row (a decay and ALGO), the frame halfword vector 191 sends for voice 0 (finding 163 section 4), one
 * reading per DSP block, after each event that changes the row:
 *
 * - `ram`: the word written into the sound array with no event, then a note-on (the reference rig's path, scenarios/fmref.test.ts);
 * - `cc`: a CC on a held note;
 * - `turn`: a knob turn on a held note (16 encoder counts);
 * - `retrig`: a CC, then 20 blocks later a new note-on (does a trig end the glide);
 *
 * written to `out/runs/dn2-fm-smoother/trace.json`. A proof run on request, in no gate:
 * `pnpm exec vitest run --project proofs runtime/dn2-fm-smoother.test.ts` (with `DIGI_EMUD_DN2` as scenarios/fmref.md says).
 */
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'vitest';
import { repoRoot, type Session } from '@digi/test-support';
import { withSession } from '../support.ts';
import { rpc } from './guest-access.ts';
import { frames, runToFrame } from './dsp-state.ts';

const KIT_PTR = 0x800052a0;
const SOUND_ARRAY = 0x34 + 0x14;
const SOUND_TYPE = 0x34 + 0xde;
const TX_FRAME = 0x80005e60;
const SELECTOR_ROW: Record<number, number> = { 0: 0, 2: 1, 1: 2, 3: 3 };
const out = path.join(repoRoot(), 'out/runs/dn2-fm-smoother');
fs.mkdirSync(out, { recursive: true });
const h = withSession({ device: 'dn2', firmware: '1.12', dsp: 'sharc', restart: false, runDir: path.join(out, 'run') });

const word = async (s: Session, a: number) => (await s.client.memPeek(a >>> 0))! >>> 0;
const half = async (s: Session, a: number) => ((await word(s, a & ~3)) >>> (a & 2 ? 0 : 16)) & 0xffff;
/** Voice v's frame halfword of sound slot `slot` (slots 25..92). */
const frameWord = (s: Session, v: number, slot: number) => half(s, TX_FRAME + 0xda + 0x92 * v + 2 * (slot - 25));

async function select(s: Session, type: number) {
  const kit = await word(s, KIT_PTR);
  const now = async () => ((await word(s, kit + SOUND_TYPE - 2)) >>> 8) & 0xff;
  const pick = async (from: number, to: number) => {
    await s.press('AMP');
    await s.wait(200);
    await s.press(['FUNC', 'SYN']);
    await s.wait(300);
    const d = SELECTOR_ROW[to]! - SELECTOR_ROW[from]!;
    for (let i = 0; i < Math.abs(d); i++) await s.press(d > 0 ? 'DOWN' : 'UP');
    await s.press('YES');
    await s.wait(400);
  };
  if ((await now()) === type) await pick(type, type === 0 ? 2 : 0);
  await pick(await now(), type);
  if ((await now()) !== type) throw new Error(`machine type ${await now()}, want ${type}`);
  return kit;
}

/** `n` blocks of voice v's word of `slot`, one per DSP frame. */
async function trace(s: Session, v: number, slot: number, n: number) {
  const words: number[] = [];
  let f = await frames(s);
  for (let i = 0; i < n; i++) {
    words.push(await frameWord(s, v, slot));
    await runToFrame(s, ++f);
  }
  return words;
}

test('DN2 1.12: the smoother on FM rows, per block after a RAM write and note, a CC, a turn and a retrigger', async () => {
  const s = h.session;
  const result: Record<string, unknown> = {};
  // [machine, type, row, slot, DN2 CC, SYN page (1-based), knob]
  for (const [m, type, row, slot, cc, page, knob] of [
    ['tone', 0, 'ADEC', 36, 49, 2, 'B'],
    ['tone', 0, 'ALGO', 25, 40, 1, 'A'],
    ['drum', 2, 'DECA', 33, 49, 2, 'B'],
    ['drum', 2, 'ALGO', 29, 43, 1, 'D'],
  ] as const) {
    await s.restart();
    const kit = await select(s, type);
    const key = `${m}/${row}`;
    const before = await half(s, kit + SOUND_ARRAY + 2 * slot);
    const all = async () => Promise.all(Array.from({ length: 16 }, (_, v) => frameWord(s, v, slot)));
    // ram: the sound word to its maximum with no event, 20 blocks, then a note-on and 60 blocks
    const top = row === 'ALGO' ? (m === 'tone' ? 0x700 : 0x600) : 0x7f00;
    await rpc(s, 'mem.cf.write', { addr: kit + SOUND_ARRAY + 2 * slot, hex: top.toString(16).padStart(4, '0') });
    const ramIdle = await trace(s, 0, slot, 20);
    await rpc(s, 'midi.in', { bytes: '904564' });
    const ramNote = await trace(s, 0, slot, 60);
    const voicesAfterNote = await all();
    // cc: CC value 0 on the held note, 700 blocks
    await rpc(s, 'midi.in', { bytes: Buffer.from([0xb0, cc, 0]).toString('hex') });
    const ccDown = await trace(s, 0, slot, 700);
    // turn: 16 encoder counts up on the held note, 700 blocks
    await s.press('AMP');
    await s.wait(100);
    for (let i = 0; i < page; i++) {
      await s.press('SYN');
      await s.wait(100);
    }
    const settledBeforeTurn = await frameWord(s, 0, slot);
    await s.turn(`ENC ${knob}`, 16);
    const turnUp = await trace(s, 0, slot, 700);
    const soundAfterTurn = await half(s, kit + SOUND_ARRAY + 2 * slot);
    // retrig: CC 127, 20 blocks, a new note-on (the same note), 60 blocks; every voice's word after
    await rpc(s, 'midi.in', { bytes: Buffer.from([0xb0, cc, 127]).toString('hex') });
    const retrigCc = await trace(s, 0, slot, 20);
    await rpc(s, 'midi.in', { bytes: '804500904564' });
    const retrigNote = await trace(s, 0, slot, 60);
    const voicesAfterRetrig = await all();
    const soundAfterRetrig = await half(s, kit + SOUND_ARRAY + 2 * slot);
    await rpc(s, 'midi.in', { bytes: '804500' });
    result[key] = {
      slot,
      before,
      top,
      ramIdle,
      ramNote,
      voicesAfterNote,
      ccDown,
      settledBeforeTurn,
      turnUp,
      soundAfterTurn,
      retrigCc,
      retrigNote,
      voicesAfterRetrig,
      soundAfterRetrig,
    };
    fs.writeFileSync(path.join(out, 'trace.json'), JSON.stringify(result));
  }
});
