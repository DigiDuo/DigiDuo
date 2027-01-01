import { expect } from 'vitest';
import { liveArtifacts, record } from '@digi/regression/runtime/artifacts.ts';
import { memory } from '@digi/regression/runtime/memory.ts';
import { sendMidi } from '@digi/regression/runtime/midi.ts';
import { panelKeys } from '@digi/regression/runtime/flows/panel-keys.ts';
import { runtimeTests } from '@digi/regression/runtime/ready.ts';
import { setup } from './fm-device.ts';

/**
 * The mod sources on extended rows of FM TONE (finding 187, the device run 186 section 3 left open), what only the firmware shows: the sound's mod config
 * names five extended rows, one per source (velocity and the four sources of the track: aftertouch, mod wheel, pitch bend, breath); after the sound reaches the
 * track (a machine change copies it into the track state) each MIDI source moves exactly its row's halfword of the track's DSP block, and each source a
 * different row. Which config source is which MIDI message is recorded. The arithmetic is the unit tests' (`ext/modulation`).
 */
const KIT = 0x80004704; // devices/digitakt-ii.toml [fx] kit_ptr; track 1's Sound at kit + 0x34
/** The sound's mod config (copied with the sound's bytes from +0xa2 into the track state, finding 182 section 1): 6 sources of 4 (depth, destination) halfwords. */
const MOD_CONFIG = 0xa2 + 8;
const TRACK_CONFIG = 0x80003cd8; // track 1's copy in the track state
/** Five FM TONE extended rows with MOD (A DEC, A END, B DEC, B END, A DEL): mirror index, DSP block halfword (`slot - 25`). */
const ROWS: [number, number][] = [
  [0x47 + 5, 36 - 25],
  [0x47 + 6, 37 - 25],
  [0x47 + 8, 40 - 25],
  [0x47 + 9, 41 - 25],
  [0x47 + 10, 43 - 25],
];
const DEPTH = 0x3f00;

runtimeTests(
  'FM TONE: velocity, aftertouch, mod wheel, pitch bend and breath on extended rows',
  async (runtime) => {
    const { session } = runtime;
    const artifacts = liveArtifacts(session, 'fm-mods');
    const ui = panelKeys(runtime);
    const fm = await setup(runtime, artifacts);
    const mem = memory(session);
    await fm.machine('tkt/fm-tone', 'fm_tone');
    const sound = (await mem.cf(KIT)) + 0x34;
    // source s (0 velocity, 1..4 the track's sources) entry 0 on row s; the other entries off
    let hex = '';
    for (let s = 0; s < 6; s++)
      for (let i = 0; i < 4; i++) {
        const [x] = s < 5 && i === 0 ? ROWS[s]! : [0];
        hex += (s < 5 && i === 0 ? DEPTH : 0).toString(16).padStart(4, '0') + x.toString(16).padStart(4, '0');
      }
    await session.client.call('mem.cf.write', { addr: sound + MOD_CONFIG, hex });
    // the sound reaches the track state at a machine change (the stock sound copy of the track)
    await fm.machine('tkt/fm-drum', 'fm_drum');
    await fm.machine('tkt/fm-tone', 'fm_tone');
    const config: number[] = [];
    for (let k = 0; k < 12; k++) config.push(await mem.cf(TRACK_CONFIG + 4 * k));
    const halves = async () => Promise.all(ROWS.map(([, k]) => fm.half(k)));
    const quiet = async () => {
      await sendMidi(runtime, [0xd0, 0, 0xb0, 1, 0, 0xe0, 0, 0x40, 0xb0, 2, 0]);
      await ui.settle(800, 'the sources at rest and the glide');
    };
    const stimuli: [string, number[]][] = [
      ['velocity', []],
      ['aftertouch', [0xd0, 0x7f]],
      ['mod wheel', [0xb0, 1, 0x7f]],
      ['pitch bend', [0xe0, 0x7f, 0x7f]],
      ['breath', [0xb0, 2, 0x7f]],
    ];
    const seen: Record<string, { base: number[]; moved: number[] }> = {};
    for (const [name, msg] of stimuli) {
      await quiet();
      await sendMidi(runtime, [0x90, 60, name === 'velocity' ? 1 : 100]);
      await ui.settle(300, 'the note');
      const base = await halves();
      if (name === 'velocity') {
        await sendMidi(runtime, [0x80, 60, 0, 0x90, 60, 127]);
      } else await sendMidi(runtime, msg);
      await ui.settle(300, 'the source moves its row');
      const now = await halves();
      await sendMidi(runtime, [0x80, 60, 0]);
      seen[name] = { base, moved: now.flatMap((v, k) => (v !== base[k] ? [k] : [])) };
    }
    await quiet();
    record(artifacts, 'report', { config, seen });
    console.info(`mods: ${JSON.stringify({ config, seen })}`);
    for (const [name] of stimuli) expect(seen[name]!.moved.length, `${name} moves exactly one row: ${JSON.stringify(seen)}`).toBe(1);
    expect(new Set(stimuli.map(([n]) => seen[n]!.moved[0])).size, 'each source its own row').toBe(5);
    await session.expectNoFault('mod sources');
  },
  { dsp: 'sharc', devices: ['dt2'], patchSet: 'devtest' },
);
