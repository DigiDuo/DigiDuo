// Shared setup for the local DT2 synth tests. Install the sample banks
// before the first boot so the machines can open them during init.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Sample, prepareUpload } from '@digi/dk-session/dksample';
import { openSamples } from '@digi/dk-session/samples';
import { encoder, repoRoot } from '@digi/test-support';
import { dspWords } from '@digi/regression/runtime/dsp-state.ts';
import { installModules, moduleArtifact } from '@digi/regression/runtime/install.ts';
import { memory } from '@digi/regression/runtime/memory.ts';
import { sendNote, sendNoteOff } from '@digi/regression/runtime/midi.ts';
import { panelKeys } from '@digi/regression/runtime/flows/panel-keys.ts';
import { dynType, selectDt2 } from '@digi/regression/runtime/project-kit.ts';
import { planSymbol, prepareRuntimePlan, type RuntimePlan } from '@digi/regression/runtime/runtime-plan.ts';
import type { TestRuntime } from '@digi/regression/support.ts';

export const RATE = 48000;
/** The image symbols the tests read: core/voice-pool's VOICES bytes, core/dsp-link's DSP blocks and its take counters. */
export const SYMBOLS = ['vp_voices', '_dk_ext_param', '_dl_ext_early', '_dl_ext_late'];
/** sdk/dsp/contract/dk_ext_param.inc */
export const BLOCK_WORDS = 24;
export const W_GEN = 23;
/** The stock machine list position of the first run-time machine on the Digitakt II; the selected machines follow in load order. */
const FIRST_RUNTIME = 7;
export const OSCILLATORS = path.join(repoRoot(), 'out/dsplift/dn2-oscillators.wav');
export const TRANSIENTS = path.join(repoRoot(), 'out/dsplift/fm-drum.transients.wav');

export interface Fm {
  plan: RuntimePlan;
  /** Track 1's DSP block: 24 words (halfword k of the block is the low (k even) or high half of word k >> 1). */
  block(): Promise<number[]>;
  /** Halfword k of track 1's DSP block. */
  half(k: number): Promise<number>;
  /** Track 1's DSP block once it stands still: extended rows glide into a new value over a few hundred blocks, as the Digitone II's (finding 186 section 3). */
  settled(): Promise<number[]>;
  /** The chunks core/dsp-link took before the first voice (early) and in the block tail (late). */
  takes(): Promise<{ early: number; late: number }>;
  /** Choose a machine on the selected track. */
  machine(module: string, machine: string, track?: number): Promise<void>;
  /** The PCM (left) while `play` runs. */
  capture(name: string, play: () => Promise<void>): Promise<Float32Array>;
  /** Note `n` on channel 1 for `ms` of emulated time, then its release for `tail` ms. */
  note(n: number, ms?: number, tail?: number, vel?: number): Promise<void>;
  /** VOICES of the 16 tracks (core/voice-pool), one write. */
  voices(v: number[]): Promise<void>;
}

export const ALL_SYNTHS = ['tkt/fm-tone', 'tkt/fm-drum', 'tkt/wavetone', 'tkt/swarmer', 'tkt/xfade'];

export async function setup(
  runtime: TestRuntime,
  artifacts: string,
  profile: 'fm' | 'osc' | 'all' = 'fm',
): Promise<Fm> {
  const { session, dk } = runtime;
  const sample = await Sample.create(
    Uint8Array.from(readFileSync(path.join(repoRoot(), 'apps/web/public/dksample.wasm'))),
  );
  const backend = openSamples('stock-rpc', { session: dk, hashOf: (data) => sample.hash(data) });
  await backend.mkdir('TKT');
  const upload = async (bank: string, filename: string) => {
    if (!existsSync(bank)) throw new Error(bank + ' is missing. Generate the samples before installing the modules.');
    await backend.put('TKT', prepareUpload(sample, filename, Uint8Array.from(readFileSync(bank))));
  };
  if (profile !== 'osc') await upload(TRANSIENTS, 'FM-DRUM-TRANSIENTS.wav');
  if (profile !== 'fm') await upload(OSCILLATORS, 'DN2-OSCILLATORS.wav');
  const device = session.options.device;
  const ids =
    profile === 'all'
      ? ALL_SYNTHS
      : profile === 'osc'
        ? ['tkt/wavetone', 'tkt/swarmer', 'tkt/xfade']
        : ['tkt/fm-tone', 'tkt/fm-drum', 'tkt/xfade'];
  await installModules(
    dk,
    ids.map((id) => ({ id, artifact: moduleArtifact(device, id) })),
    { device, session },
  );
  const plan = await prepareRuntimePlan(session, artifacts, SYMBOLS);
  const ui = panelKeys(runtime);
  const sym = (n: string) => planSymbol(plan, n);
  const block = () => dspWords(session, sym('_dk_ext_param'), BLOCK_WORDS);
  return {
    plan,
    block,
    half: async (k) => {
      const w = (await dspWords(session, sym('_dk_ext_param') + 4 * (k >> 1), 1))[0]!;
      return k & 1 ? w >>> 16 : w & 0xffff;
    },
    settled: async () => {
      let last = await block();
      for (let i = 0; i < 40; i++) {
        await ui.settle(100, 'the glide moves on');
        const now = await block();
        if (now.slice(0, 21).every((w, k) => w === last[k])) return now;
        last = now;
      }
      throw new Error('the DSP block still moves after 4 s');
    },
    takes: async () => ({
      early: (await dspWords(session, sym('_dl_ext_early'), 1))[0]!,
      late: (await dspWords(session, sym('_dl_ext_late'), 1))[0]!,
    }),
    machine: async (module, machine, track = 1) => {
      const type = await dynType(session, plan, module, machine);
      await selectDt2(runtime, track, type, FIRST_RUNTIME + ids.indexOf(module));
    },
    capture: async (name, play) => {
      const file = path.join(artifacts, `${name}.wav`);
      await session.client.call('pcm.tap', { action: 'start' });
      await session.client.call('pcm.tap', { action: 'capture', path: file });
      try {
        await play();
      } finally {
        await session.client.call('pcm.tap', { action: 'capture_stop' });
      }
      return readLeft(file);
    },
    note: async (n, ms = 300, tail = 300, vel = 100) => {
      await sendNote(runtime, 1, n, vel);
      await ui.settle(ms, 'the note sounds');
      await sendNoteOff(runtime, 1, n);
      await ui.settle(tail, 'the release');
    },
    voices: async (v) => {
      await session.client.call('mem.cf.write', { addr: sym('vp_voices'), hex: Buffer.from(v).toString('hex') });
    },
  };
}

/** The left channel of a capture (IEEE float stereo WAV at 48 kHz). */
export function readLeft(file: string): Float32Array {
  const w = readFileSync(file);
  const frames = Math.floor((w.length - 44) / 8);
  const l = new Float32Array(frames);
  for (let i = 0; i < frames; i++) l[i] = w.readFloatLE(44 + i * 8);
  return l;
}

export const rms = (x: Float32Array, from = 0, to = x.length): number => {
  let s = 0;
  for (let i = from; i < to; i++) s += x[i]! * x[i]!;
  return Math.sqrt(s / Math.max(1, to - from));
};

export const peak = (x: Float32Array): number => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);

/** The first sample whose level passes `th` (the note's onset), -1 for none. */
export const onset = (x: Float32Array, th = 1e-4, from = 0): number => {
  for (let i = from; i < x.length; i++) if (Math.abs(x[i]!) > th) return i;
  return -1;
};

/** RMS of a - b over `n` samples from each one's onset, relative to the RMS of a: 0 for equal notes. `th` is the onset's level (`rel`: a share of each capture's peak,
 * for a capture that starts in the tail of the note before). */
export function noteDiff(a: Float32Array, b: Float32Array, n = 12_000, rel = 0): number {
  const [oa, ob] = rel ? [onset(a, rel * peak(a)), onset(b, rel * peak(b))] : [onset(a), onset(b)];
  if (oa < 0 || ob < 0) return Infinity;
  const len = Math.min(n, a.length - oa, b.length - ob);
  let s = 0;
  for (let i = 0; i < len; i++) s += (a[oa + i]! - b[ob + i]!) ** 2;
  return Math.sqrt(s / len) / Math.max(1e-12, rms(a, oa, oa + len));
}

/** Turn encoder `name` by `by` detents (at most 8 a call) and let the firmware take it. */
export async function turn(runtime: TestRuntime, name: string, by: number): Promise<void> {
  const ui = panelKeys(runtime);
  for (let left = by; left !== 0;) {
    const d = Math.max(-8, Math.min(8, left));
    await runtime.session.client.inputTurn(encoder(name), d);
    await ui.settle(150, 'the firmware takes the turn');
    left -= d;
  }
}

/** The SRC page's knob page `index` (0: SYN1) of the track's machine: SRC, then UP to the first page, DOWN `index` times. */
export async function synPage(runtime: TestRuntime, index: number): Promise<void> {
  const ui = panelKeys(runtime);
  await ui.tap('SRC');
  for (let i = 0; i < 4; i++) await ui.tap('UP');
  for (let i = 0; i < index; i++) await ui.tap('DOWN');
}

/** LFO 1 of track 1 on mirror index `x` (x < 0: the first extended row from the end) through the stock DEST list (MOD page, encoder D; the extended rows are
 * at its end), its depth and speed up by encoders H and A. `dest` reads the sound's DEST word. */
export async function lfoOn(runtime: TestRuntime, x: number, dest: () => Promise<number>): Promise<void> {
  const rt = runtime;
  await rt.ui.tap('MOD', { until: { ms: 600, why: 'the MOD page draws' } });
  for (let n = 0; n < 40 && (await dest()) !== x && !(x < 0 && (await dest()) >= 0x47); n++) {
    await rt.ui.turn('ENC D', 4, {
      until: { ms: 400, why: 'the DEST list opens (a view with no state a test reads)' },
    });
    for (let k = 0; k < 64; k++) await rt.ui.tap('DOWN', { until: { ms: 20, why: 'the list moves' } });
    for (let k = 0; k < n; k++) await rt.ui.tap('UP', { until: { ms: 40, why: 'the list moves' } });
    await rt.ui.tap('YES', { until: { ms: 400, why: 'the list closes and stores the row' } });
  }
  for (let i = 0; i < 8; i++) {
    await rt.ui.turn('ENC H', 16, { until: { ms: 80, why: 'the depth moves' } });
    await rt.ui.turn('ENC A', 16, { until: { ms: 80, why: 'the speed moves' } });
  }
}

/** LFO 1's DEST of track 1's sound (Sound word 4 = index << 8). */
export const lfoDest = (session: TestRuntime['session']) => async (): Promise<number> =>
  (await memory(session).soundParam(0, 4)) >> 8;

/** Magnitude spectrum of `n` (a power of two) samples of `x` from `from` (radix-2 FFT, Hann window). */
export function spectrum(x: Float32Array, from: number, n = 2048): Float64Array {
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < n; i++) re[i] = (x[from + i] ?? 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const a = (-2 * Math.PI) / len;
    for (let i = 0; i < n; i += len)
      for (let k = 0; k < len / 2; k++) {
        const [c, s] = [Math.cos(a * k), Math.sin(a * k)];
        const [ur, ui] = [re[i + k]!, im[i + k]!];
        const [vr, vi] = [
          re[i + k + len / 2]! * c - im[i + k + len / 2]! * s,
          re[i + k + len / 2]! * s + im[i + k + len / 2]! * c,
        ];
        re[i + k] = ur + vr;
        im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr;
        im[i + k + len / 2] = ui - vi;
      }
  }
  const m = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) m[i] = Math.hypot(re[i]!, im[i]!);
  return m;
}

/** The distance of two spectra, each scaled to unit energy: 0 for the same timbre at any phase and level. */
export function specDiff(a: Float64Array, b: Float64Array): number {
  const norm = (x: Float64Array) => Math.sqrt(x.reduce((s, v) => s + v * v, 0)) || 1;
  const [na, nb] = [norm(a), norm(b)];
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i]! / na - b[i]! / nb) ** 2;
  return Math.sqrt(s);
}
