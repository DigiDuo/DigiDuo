/**
 * DN2 1.12 FM TONE / FM DRUM reference captures on the stock emulator with the SHARC DSP (scenarios/fmref.md, finding 170).
 * Per case: ready state, machine select (panel, FUNC+SYN selector), every machine and fixed parameter written as raw words into
 * track 1's sound array, MIDI notes on channel 1 at fixed DSP frames, PCM tap capture. Analysis: `tools/emulator/fmref.py`.
 * Selection: FMREF_SET=golden (the 62-case subset, default) | tier (the golden storage tier, 468 cases) | all | watch (the MIX-reset
 * watch, finding 181); FMREF_MATCH=<regex> narrows the case sets. FMREF_OUT names the output directory.
 * FMREF_TRACE=<addr:len,...> with FMREF_TRACE_FRAMES=<n> also dumps those DSP ranges after each of the first n frames of a note.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'vitest';
import { repoRoot, type Session } from '@digi/test-support';
import { withSession } from '../support.ts';
import { frames, runToFrame } from '../runtime/dsp-state.ts';
import { rpc } from '../runtime/guest-access.ts';
import { BLOCK, RATE, cases, golden, loadMatrix, matrixFile, type Case, type Matrix } from './fmref.ts';

const KIT_PTR = 0x800052a0; // kit_t (finding 02); track 1's Sound is kit_t + 0x34
const SOUND_ARRAY = 0x34 + 0x14; // 101 s16 (finding 163 §3)
const SOUND_TYPE = 0x34 + 0xde; // machine type byte (finding 165 §1)
const TX_FRAME = 0x80005e60; // vector-191 frame; voice v slot block at 0xda + 0x92 v, slots 25..65 (finding 163 §4)
const MIN_FREE_GB = 5;
/** Voice 0's record (DN2 1.12): FM TONE `0x2412a0` (0x240 bytes, finding 168 section 3), FM DRUM `0x246760` (0x2e8 bytes, finding 166). */
const VOICE_RECORD: Record<string, [number, number]> = { tone: [0x2412a0, 0x240], drum: [0x246760, 0x2e8] };

const root = repoRoot();
const matrix: Matrix = loadMatrix();
const all = cases(matrix);
const set = process.env.FMREF_SET ?? 'golden';
const match = process.env.FMREF_MATCH ? new RegExp(process.env.FMREF_MATCH) : undefined;
const pick = (): Case[] => {
  if (set === 'all') return all;
  if (set === 'tier') return all.filter((c) => c.tier === 'golden');
  if (set === 'watch') return [];
  return golden(matrix, all);
};
const selected = pick().filter((c) => !match || match.test(c.id));
const out = process.env.FMREF_OUT
  ? path.resolve(root, process.env.FMREF_OUT)
  : path.join(root, 'out/refs-dn2-fm', `${set}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
const trace = (process.env.FMREF_TRACE ?? '')
  .split(',')
  .filter(Boolean)
  .map((r) => r.split(':').map(Number) as [number, number]);
const traceFrames = Number(process.env.FMREF_TRACE_FRAMES ?? 0);

fs.mkdirSync(out, { recursive: true });
const h = withSession({ device: 'dn2', firmware: '1.12', dsp: 'sharc', restart: false, runDir: path.join(out, 'run') });

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const word = async (s: Session, a: number) => {
  const v = await s.client.memPeek(a >>> 0);
  if (v === null) throw new Error(`unmapped CF word ${a.toString(16)}`);
  return v >>> 0;
};
/** LEN bytes at ADDR (any alignment), read through aligned words. */
async function bytes(s: Session, addr: number, len: number): Promise<Buffer> {
  const start = (addr & ~3) >>> 0;
  const buf = Buffer.alloc(addr - start + len + 3);
  for (let o = 0; o < buf.length - 3; o += 4) buf.writeUInt32BE(await word(s, start + o), o);
  return buf.subarray(addr - start, addr - start + len);
}
/** Index of sound slot S in a voice's 73-halfword frame block: slots 25..65, 66..79, 80..92, 95..99 (finding 163 §4). */
function blockIndex(s: number): number | undefined {
  if (s >= 25 && s <= 92) return s - 25;
  if (s >= 95 && s <= 99) return 68 + s - 95;
  return undefined;
}
const halves = (b: Buffer) => Array.from({ length: b.length / 2 }, (_, i) => b.readUInt16BE(2 * i));

/** The raw words a case writes: the machine's parameters and the fixed dry-path settings. */
function writes(c: Case): Map<number, number> {
  const mc = matrix.machines[c.machine]!;
  const w = new Map<number, number>();
  for (const p of mc.params) w.set(p.slot, c.params[p.name]!);
  for (const f of matrix.fixed) w.set(f.slot, f.value);
  return w;
}

/** SYN rows of the FUNC+SYN selector by machine type (finding 02, "The selector"); the cursor opens on the current machine. */
const SELECTOR_ROW: Record<number, number> = { 0: 0, 2: 1, 1: 2, 3: 3 };

/**
 * Select the case's machine on the panel. The ColdFire copies the sound array into a voice only after a change it saw (a
 * selection, a knob): words written into an untouched sound do not reach the voice. So the target is always selected through
 * the selector, after another machine when it is already the current one, and the parameters are written after that.
 */
async function selectMachine(s: Session, c: Case, kit: number) {
  const type = async () => ((await word(s, kit + SOUND_TYPE - 2)) >>> 8) & 0xff;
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
  const first = await type();
  if (first === c.type) await pick(first, c.type === 0 ? 2 : 0);
  await pick(await type(), c.type);
  const now = await type();
  if (now !== c.type) {
    fs.writeFileSync(path.join(out, 'select-fail.png'), await s.framePng());
    throw new Error(`${c.id}: machine type ${now} after the selector, want ${c.type}`);
  }
}

/** One case; `variant` names a DSP patch applied after the restart (the file gets the suffix `@<name>`). */
async function run(s: Session, c: Case, variant?: { name: string; patch: string }) {
  const caseFile = path.join(out, 'cases', `${c.id.replaceAll('/', '__')}${variant ? `@${variant.name}` : ''}`);
  fs.mkdirSync(path.dirname(caseFile), { recursive: true });
  await s.restart();
  await rpc(s, 'run.mode', { mode: 'paused' });
  if (variant) await rpc(s, 'dsp.patch', { text: variant.patch });
  const kit = await word(s, KIT_PTR);
  await selectMachine(s, c, kit);
  const w = writes(c);
  for (const [slot, value] of w) {
    const hex = (value & 0xffff).toString(16).padStart(4, '0');
    await rpc(s, 'mem.cf.write', { addr: kit + SOUND_ARRAY + 2 * slot, hex });
  }
  const sound = halves(await bytes(s, kit + SOUND_ARRAY, 202));
  const soundMismatch = [...w].filter(([slot, v]) => sound[slot] !== (v & 0xffff)).map(([slot]) => slot);
  if (soundMismatch.length) throw new Error(`${c.id}: sound array readback differs at slots ${soundMismatch}`);
  await rpc(s, 'pcm.tap', { action: 'start' });
  const start = (await frames(s)) + Math.round((matrix.capture.settleMs * RATE) / 1000 / BLOCK);
  await runToFrame(s, start);
  const at = await frames(s);
  const wav = `${caseFile}.wav`;
  await rpc(s, 'pcm.tap', { action: 'capture', path: wav });
  const events = c.notes
    .flatMap((n) => [
      { frame: n.on, bytes: [0x90, n.note, n.velocity], kind: 'on' },
      { frame: n.off, bytes: [0x80, n.note, 0], kind: 'off' },
    ])
    .sort((a, b) => a.frame - b.frame || (a.kind === 'off' ? -1 : 1));
  const sent: { kind: string; note: number; frame: number }[] = [];
  const probeAt = c.notes[0]!.on + 150; // 100 ms into the first note: read the voice slot blocks of the frame
  let voice: { slot: number | null; mismatches: { slot: number; want: number; got: number }[] } | undefined;
  const traceLog: { frame: number; ranges: string[] }[] = [];
  const stateLog: { frame: number; words: number[] }[] = [];
  const checked = [...w.keys()].filter((slot) => blockIndex(slot) !== undefined);
  const readVoice = async () => {
    const block = halves(await bytes(s, TX_FRAME + 0xda, 16 * 0x92));
    let best = { slot: null as number | null, mismatches: checked.map((slot) => ({ slot, want: 0, got: 0 })) };
    for (let v = 0; v < 16; v++) {
      const mism = checked
        .map((slot) => ({ slot, want: w.get(slot)! & 0xffff, got: block[v * 0x49 + blockIndex(slot)!]! }))
        .filter((x) => x.want !== x.got);
      if (mism.length < best.mismatches.length) best = { slot: v, mismatches: mism };
    }
    voice = best;
  };
  for (const e of [...events, { frame: probeAt, bytes: [], kind: 'probe' }].sort((a, b) => a.frame - b.frame)) {
    await runToFrame(s, at + e.frame);
    if (e.kind === 'probe') {
      await readVoice();
      continue;
    }
    sent.push({ kind: e.kind, note: e.bytes[1]!, frame: (await frames(s)) - at });
    await rpc(s, 'midi.in', { bytes: Buffer.from(e.bytes).toString('hex') });
    // FMREF_STATE_FRAMES=<n>: voice 0's record at every DSP frame for n frames after the first note-on (ColdFire steps of
    // FMREF_STATE_STEP instructions): the machine tap of the A/B (finding 185 section 2)
    if (e.kind === 'on' && sent.length === 1 && process.env.FMREF_STATE_FRAMES) {
      const [addr, len] = VOICE_RECORD[c.machine]!;
      const end = at + e.frame + Number(process.env.FMREF_STATE_FRAMES);
      let lastFrame = -1;
      for (let f = await frames(s); f < end; f = await frames(s)) {
        if (f !== lastFrame) {
          const { hex } = await rpc<{ hex: string }>(s, 'dsp.peek', { addr, len });
          const buf = Buffer.from(hex, 'hex');
          stateLog.push({ frame: f - at, words: Array.from({ length: len / 4 }, (_, i) => buf.readUInt32LE(4 * i)) });
          lastFrame = f;
        }
        await s.client.step(Number(process.env.FMREF_STATE_STEP ?? 40_000), { timeout_wall_s: 60 });
      }
    }
    if (e.kind === 'on' && trace.length && traceFrames && sent.filter((x) => x.kind === 'on').length === 1)
      for (let i = 0; i < traceFrames; i++) {
        await runToFrame(s, (await frames(s)) + 1);
        const ranges = [];
        for (const [addr, len] of trace) ranges.push((await rpc<{ hex: string }>(s, 'dsp.peek', { addr, len })).hex);
        traceLog.push({ frame: (await frames(s)) - at, ranges });
      }
  }
  await runToFrame(s, at + c.frames);
  await rpc(s, 'pcm.tap', { action: 'capture_stop' });
  if (voice?.mismatches.length)
    throw new Error(`${c.id}: the voice block differs from the written words: ${JSON.stringify(voice)}`);
  if (stateLog.length) fs.writeFileSync(`${caseFile}.state.json`, JSON.stringify(stateLog));
  if (traceLog.length) fs.writeFileSync(`${caseFile}.trace.json`, JSON.stringify({ ranges: trace, frames: traceLog }));
  const pcm = fs.readFileSync(wav);
  const mc = matrix.machines[c.machine]!;
  fs.writeFileSync(
    `${caseFile}.json`,
    JSON.stringify(
      {
        id: c.id,
        variant: variant?.name,
        tier: c.tier,
        machine: mc.label,
        type: c.type,
        params: c.params,
        slots: Object.fromEntries(mc.params.map((p) => [p.name, p.slot])),
        notes: c.notes.map((n) => ({ ...n, onSample: n.on * BLOCK, offSample: n.off * BLOCK })),
        midi: sent.map((x) => ({ ...x, sample: x.frame * BLOCK })),
        triggerSample: (sent.find((x) => x.kind === 'on')?.frame ?? 0) * BLOCK,
        captureStartFrame: at,
        captureFrames: c.frames,
        wav: path.basename(wav),
        wavSha256: sha(pcm),
        voiceBlock: voice,
        trace: traceLog.length ? path.basename(`${caseFile}.trace.json`) : undefined,
      },
      null,
      1,
    ),
  );
  fs.writeFileSync(path.join(root, 'out/dn2-fm.heartbeat'), '');
  const { bavail, bsize } = fs.statfsSync(out);
  if ((bavail * bsize) / 1e9 < MIN_FREE_GB) throw new Error(`under ${MIN_FREE_GB} GB free: stopping`);
}

fs.writeFileSync(
  path.join(out, 'manifest.json'),
  JSON.stringify(
    {
      firmware: 'DN2 1.12 stock',
      dsp: 'sharc',
      daemon: process.env.DIGI_EMUD_DN2 ?? 'dist/daemons.json',
      matrixSha256: sha(fs.readFileSync(matrixFile)),
      set,
      match: process.env.FMREF_MATCH ?? null,
      route:
        'parameters: mem.cf.write of raw s16 words into track 1 sound array (kit_t+0x48); machine: FUNC+SYN selector; notes: MIDI DIN channel 1',
      capture: { rate: RATE, channels: 2, format: 'float32 WAV, PCM tap of the main mix', ...matrix.capture },
      fixed: matrix.fixed,
      cases: selected.map((c) => c.id),
      tiers: Object.fromEntries(selected.map((c) => [c.id, c.tier])),
    },
    null,
    1,
  ),
);
for (const c of selected) test(c.id, () => run(h.session, c));
if (set === 'watch-trig') test('watch/trig', () => trigWatch(h.session), 1_800_000);
if (set === 'watch') {
  test('watch/mix-reset', () => mixWatch(h.session), 1_800_000);
  test('watch/fine', () => fineWatch(h.session), 1_800_000);
  // The reset's only store (0x1c4e70 `DM(I5 + 0x88) = R2`, record w0x88 = MIX gain x 0.3162) made a NOP: a PCM change proves the
  // reset ran in that case.
  const nop = { name: 'no-mix-reset', patch: 'PM 1c4e70 000000000000 was ab0200000088\n' };
  for (const id of ['tone/algo0/A4-v127', 'tone/MIX=max/algo0', 'tone/modes/ATRG1-ARST1-BTRG1-BRST1/PHRT0']) {
    const c = all.find((x) => x.id === id)!;
    test(`watch/${id}`, () => run(h.session, c));
    test(`watch/${id}@${nop.name}`, () => run(h.session, c, nop));
  }
}

/**
 * The MIX-reset watch (finding 181). The DSP has no write watch on L1 (the daemon's `dsp.ddr_monitor` covers DDR only), so the
 * reset flag bytes are read at every step the run makes (one to three DSP frames) over the events that could set them; a change is
 * logged with the frame and the last event. Ranges (DN2 1.12, engine 0x241298, finding 180 section 4): engine + 0x138fc / 0x1390c
 * (the flag) / 0x1391c, 16 voice bytes each; engine + 0x13508 (the gating word at + 0x14); engine + 0x138bc (the per-voice velocity
 * gain T[c][v], finding 178 section 6, which checks the address mapping).
 */
const ENGINE = 0x241298;
const WATCH: Record<string, [number, number]> = {
  arrays: [ENGINE + 0x138fc, 48],
  gate: [ENGINE + 0x13508, 32],
  velgain: [ENGINE + 0x138bc, 64],
};
async function mixWatch(s: Session) {
  const log: { frame: number; event: string; name: string; hex: string }[] = [];
  const events: { frame: number; event: string }[] = [];
  const last: Record<string, string> = {};
  const hits: { frame: number; event: string; voice: number; value: number }[] = [];
  let event = 'start';
  let steps = 0;
  const snap = async () => {
    const f = await frames(s);
    steps++;
    for (const [name, [addr, len]] of Object.entries(WATCH)) {
      const { hex } = await rpc<{ hex: string }>(s, 'dsp.peek', { addr, len });
      if (hex === last[name]) continue;
      last[name] = hex;
      log.push({ frame: f, event, name, hex });
      if (name === 'arrays') {
        const flag = Buffer.from(hex, 'hex').subarray(16, 32);
        flag.forEach((value, voice) => value && hits.push({ frame: f, event, voice, value }));
      }
    }
  };
  const track = async (n: number) => {
    const end = (await frames(s)) + n;
    while ((await frames(s)) < end) {
      await runToFrame(s, (await frames(s)) + 1);
      await snap();
    }
  };
  const mark = async (e: string) => {
    event = e;
    events.push({ frame: await frames(s), event: e });
    await snap();
  };
  const midi = async (e: string, bytes: number[], n = 60) => {
    await rpc(s, 'midi.in', { bytes: Buffer.from(bytes).toString('hex') });
    await mark(e);
    await track(n);
  };
  const shot = async (name: string) => fs.writeFileSync(path.join(out, `watch-${name}.png`), await s.framePng());
  const panel = async (e: string, key: Parameters<Session['press']>[0], n = 60) => {
    await s.press(key);
    await mark(e);
    await track(n);
  };

  await s.restart();
  await rpc(s, 'run.mode', { mode: 'paused' });
  const kit = await word(s, KIT_PTR);
  const base = all.find((c) => c.id === 'tone/algo0/A4-v127')!;
  await selectMachine(s, base, kit);
  for (const [slot, value] of writes(base))
    await rpc(s, 'mem.cf.write', {
      addr: kit + SOUND_ARRAY + 2 * slot,
      hex: (value & 0xffff).toString(16).padStart(4, '0'),
    });
  await mark('ready, FM TONE selected and written');
  await track(60);
  // notes and velocities
  for (const v of [127, 1, 64]) {
    await midi(`note-on A4 v${v}`, [0x90, 69, v], 150);
    await midi(`note-off A4 v${v}`, [0x80, 69, 0], 150);
  }
  // legato retrigger of a held note, then a second note over it
  await midi('note-on A4 (held)', [0x90, 69, 100]);
  await midi('note-on A4 again while held', [0x90, 69, 100]);
  await midi('note-on C5 over the held A4', [0x90, 72, 100]);
  await midi('notes off', [0x80, 69, 0, 0x80, 72, 0], 150);
  // parameter changes during a note: MIDI CC 47 (MIX), CC of another row, a knob turn on the SYN page
  await midi('note-on A4 for parameter changes', [0x90, 69, 100]);
  for (const v of [0, 127, 64]) await midi(`CC 47 (MIX) = ${v}`, [0xb0, 47, v]);
  await panel('SYN page', 'SYN');
  await shot('syn');
  for (const enc of ['ENC A', 'ENC B', 'ENC H'] as const) {
    await s.turn(enc, 5);
    await mark(`knob ${enc} +5`);
    await track(60);
  }
  await midi('note-off A4', [0x80, 69, 0], 150);
  // voice stealing: 20 notes, one per step
  for (let n = 0; n < 20; n++) await midi(`chord note-on ${48 + n}`, [0x90, 48 + n, 100], 2);
  await track(150);
  for (let n = 0; n < 20; n++) await midi(`chord note-off ${48 + n}`, [0x80, 48 + n, 0], 1);
  await track(150);
  // machine change: FM DRUM and back, idle and with a held note
  const drum = all.find((c) => c.machine === 'drum')!;
  await selectMachine(s, drum, kit);
  await mark('machine change to FM DRUM');
  await track(100);
  await selectMachine(s, base, kit);
  await mark('machine change back to FM TONE');
  await track(100);
  await midi('note-on A4 after machine change', [0x90, 69, 100]);
  await midi('note-off', [0x80, 69, 0], 150);
  await midi('note-on A4 held over a machine change', [0x90, 69, 100]);
  await selectMachine(s, drum, kit);
  await mark('machine change to FM DRUM, note held');
  await track(60);
  await selectMachine(s, base, kit);
  await mark('machine change to FM TONE, note held');
  await track(60);
  await midi('note-off after machine change', [0x80, 69, 0], 150);
  // pattern change on the panel (PTN + TRIG) from the SYN page (the machine selector closed first), then a note; PLAY/STOP
  await panel('selector closed (NO), SYN page', 'NO', 30);
  await panel('SYN page', 'SYN', 30);
  await shot('before-ptn');
  await panel('pattern change PTN+TRIG 2', ['PTN', 'TRIG 2'], 100);
  await shot('ptn2');
  await midi('note-on A4 after pattern change', [0x90, 69, 100]);
  await midi('note-off', [0x80, 69, 0], 150);
  await panel('pattern change PTN+TRIG 1', ['PTN', 'TRIG 1'], 100);
  await shot('ptn1');
  await panel('PLAY', 'PLAY', 1500);
  await panel('STOP', 'STOP', 150);
  // sound load: PRESET > LOAD lists the +Drive presets (none in the ready state); KIT > LOAD reloads a kit (the track's sound)
  await panel('PRESET menu', 'PRESET', 100);
  await shot('preset');
  await panel('PRESET LOAD', 'YES', 150);
  await shot('preset-yes');
  await panel('NO', 'NO', 60);
  await panel('PRESET menu again', 'PRESET', 60);
  await panel('KIT column', 'RIGHT', 60);
  await panel('KIT LOAD', 'YES', 150);
  await shot('kit-load');
  await panel('KIT LOAD YES', 'YES', 300);
  await shot('kit-load-yes');
  await panel('NO', 'NO', 60);
  await panel('SYN page', 'SYN', 30);
  await shot('after-kit-load');
  await midi('note-on A4 after kit load', [0x90, 69, 100]);
  await midi('note-off', [0x80, 69, 0], 150);
  // program change on channel 1 (pattern or sound change by MIDI when the device takes it)
  await midi('program change 3 on channel 1', [0xc0, 3], 150);
  await midi('note-on A4 after program change', [0x90, 69, 100]);
  await midi('note-off', [0x80, 69, 0], 150);

  fs.writeFileSync(
    path.join(out, 'watch.json'),
    JSON.stringify({ engine: ENGINE, ranges: WATCH, steps, hits, events, log }, null, 1),
  );
}

/**
 * The order within the note-on blocks: after each note-on, ColdFire steps of 2,000 instructions until 8 DSP frames have passed,
 * reading the flag arrays and the MIX gain w0x88 (record + 0x220, finding 168 section 3) of voices 0..2 (records 0x2412a0 + 0x240 v).
 */
async function fineWatch(s: Session) {
  await s.restart();
  await rpc(s, 'run.mode', { mode: 'paused' });
  const kit = await word(s, KIT_PTR);
  const base = all.find((c) => c.id === 'tone/algo0/A4-v127')!;
  await selectMachine(s, base, kit);
  for (const [slot, value] of writes(base))
    await rpc(s, 'mem.cf.write', {
      addr: kit + SOUND_ARRAY + 2 * slot,
      hex: (value & 0xffff).toString(16).padStart(4, '0'),
    });
  await runToFrame(s, (await frames(s)) + 60);
  const rows: { note: string; frame: number; icount: number; arrays: string; mixGain: number[] }[] = [];
  for (const [note, bytes] of [
    ['first note', [0x90, 69, 127]],
    ['off', [0x80, 69, 0]],
    ['off', [0x80, 69, 0]],
    ['third note, MIX changed by CC 47 = 127 before it', [0xb0, 47, 127, 0x90, 69, 127]],
  ] as const) {
    await rpc(s, 'midi.in', { bytes: Buffer.from(bytes).toString('hex') });
    const start = await frames(s);
    let icount = 0;
    while ((await frames(s)) < start + 8) {
      const arrays = (await rpc<{ hex: string }>(s, 'dsp.peek', { addr: ENGINE + 0x138fc, len: 48 })).hex;
      const mixGain: number[] = [];
      for (let v = 0; v < 3; v++) {
        const rec = Buffer.from(
          (await rpc<{ hex: string }>(s, 'dsp.peek', { addr: 0x2412a0 + 0x240 * v + 0x220, len: 4 })).hex,
          'hex',
        );
        mixGain.push(rec.readFloatLE(0));
      }
      rows.push({ note, frame: await frames(s), icount, arrays, mixGain });
      await s.client.step(2000, { timeout_wall_s: 60 });
      icount += 2000;
    }
    await runToFrame(s, (await frames(s)) + 150);
  }
  fs.writeFileSync(path.join(out, 'watch-fine.json'), JSON.stringify(rows, null, 1));
}

/**
 * The trigger bytes of voice 0 at note-on (finding 185 section 4.1): ColdFire steps of 500 instructions from the note-on until 6 DSP
 * frames have passed, reading record bytes +0x224..+0x227 and operator C's envelope words +7..+16 (record w3 + 7).
 */
async function trigWatch(s: Session) {
  await s.restart();
  await rpc(s, 'run.mode', { mode: 'paused' });
  const kit = await word(s, KIT_PTR);
  const base = all.find((c) => c.id === 'tone/algo0/A4-v127')!;
  await selectMachine(s, base, kit);
  for (const [slot, value] of writes(base))
    await rpc(s, 'mem.cf.write', {
      addr: kit + SOUND_ARRAY + 2 * slot,
      hex: (value & 0xffff).toString(16).padStart(4, '0'),
    });
  await runToFrame(s, (await frames(s)) + 60);
  const rows: { frame: number; icount: number; trig: string; env: string; rec?: string }[] = [];
  await rpc(s, 'midi.in', { bytes: Buffer.from([0x90, 69, 127]).toString('hex') });
  const start = await frames(s);
  const n = Number(process.env.FMREF_WATCH_FRAMES ?? 6);
  let icount = 0;
  let last = '';
  let lastFrame = -1;
  while ((await frames(s)) < start + n) {
    const f = await frames(s);
    const trig = (await rpc<{ hex: string }>(s, 'dsp.peek', { addr: 0x2412a0 + 0x224, len: 4 })).hex;
    const env = (await rpc<{ hex: string }>(s, 'dsp.peek', { addr: 0x2412a0 + 4 * 10, len: 40 })).hex;
    // the whole record once per DSP frame
    const rec =
      f !== lastFrame ? (await rpc<{ hex: string }>(s, 'dsp.peek', { addr: 0x2412a0, len: 0x240 })).hex : undefined;
    if (trig + env !== last || rec) rows.push({ frame: f, icount, trig, env, rec });
    last = trig + env;
    lastFrame = f;
    const step = Number(process.env.FMREF_WATCH_STEP ?? 500);
    await s.client.step(step, { timeout_wall_s: 60 });
    icount += step;
  }
  fs.writeFileSync(path.join(out, 'watch-trig.json'), JSON.stringify(rows, null, 1));
}
