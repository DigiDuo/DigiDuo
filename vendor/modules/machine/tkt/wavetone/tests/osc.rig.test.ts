import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { MachineRig, OUT, ROOT, machineSpec, nw, publish } from '@digi/sharc-rig-kit';

const dir = path.join(ROOT, 'out/dn2-synth');
const pcm = path.join(dir, 'shapes.raw');

for (const name of ['swarmer', 'wavetone']) {
  const spec = machineSpec('tkt/' + name, 'dt2');
  it.skipIf(spec === null || !existsSync(pcm))(
    name + ' matches the original DN2 engine',
    async () => {
      const rig = await MachineRig.open(spec!, { profile: true, recordStores: true });
      const rows = JSON.parse(readFileSync(path.join(dir, name + '.json'), 'utf8')) as {
        slot: number;
        def: number;
        min: number;
        max: number;
      }[];
      const notes = [
        60, 60, 60, 60, 60, 24, 60.5, 96, 127, 0, 36.25, 69, 108, 72.75, 45, 84, 21, 67, 58, 88, 105, 40.25, 62, 36,
      ];
      const scenarios = Array.from({ length: notes.length }, (_, k) =>
        rows.map((r) =>
          k === 0
            ? r.def
            : k === 1
              ? r.max
              : k === 2
                ? r.min
                : r.min + ((k * 57 + r.slot * 29) % ((r.max - r.min) / 256 + 1)) * 256,
        ),
      );
      const outputs: number[][] = [];
      const params: number[][] = [];
      const costs: number[] = [];
      try {
        const raw = readFileSync(pcm);
        const base = 0x10180000;
        for (let k = 0; k < raw.length; k += 4) rig.poke(base + k / 4, raw.readUInt32LE(k));
        const rec = nw(rig.built.data['_' + name + '_sample_rec']!);
        publish((a, w) => rig.poke(a, w), rec, 0, raw.length / 2, 48000, 1, 7, base);
        rig.select(0);
        const at = nw(rig.built.data._dk_ext_param!);
        const p = rig.built.data._osc_params!;
        const [lo, hi] = [rig.built.moduleCode[0]![0], rig.built.moduleCode.at(-1)![1]];
        for (const [index, words] of scenarios.entries()) {
          for (let k = 0; k < words.length; k += 2)
            rig.poke(at + k / 2, (words[k]! | ((words[k + 1] ?? 0) << 16)) >>> 0);
          rig.poke(at + 21, rig.spec.machineType);
          rig.poke(at + 23, index + 1);
          rig.setNote(notes[index]!, 100);
          rig.trigger();
          for (let i = 0; i < 6; i++) {
            const b = await rig.block(i % 2 ? 'friendly' : undefined, [
              [OUT + 0x80 * rig.voice, 32],
              [p, name === 'wavetone' ? 28 : 10],
            ]);
            expect(b.returned, JSON.stringify([index, i, b.halt, b.finalPc])).toBe(true);
            expect(b.contextBad).toEqual([]);
            expect(b.faults).toBe(0);
            expect(b.foreign, 'case ' + index + ' block ' + i).toEqual([]);
            outputs.push(b.extra[0]!.map((v) => (v ?? -1) >>> 0));
            if (!i) params.push(b.extra[1]!.map((v) => (v ?? -1) >>> 0));
            costs.push(b.profile.reduce((s, [pc, c]) => s + (pc >= lo && pc < hi ? c : 0), 0));
          }
        }
      } finally {
        await rig.close();
      }
      console.log(name, 'peak instructions', Math.max(...costs));
      expect(Math.max(...costs)).toBeLessThanOrEqual(11000);
      expect(outputs.flat().some((v) => v !== 0)).toBe(true);
      const ref = JSON.parse(
        execFileSync(path.join(ROOT, '.venv', 'bin', 'python'), ['-m', 'tools.dsplift.osc_ref', name], {
          cwd: ROOT,
          input: JSON.stringify({ notes, scenarios }),
          encoding: 'utf8',
        }),
      );
      expect(params).toEqual(ref.params);
      for (const [k, data] of outputs.entries()) expect(data, 'block ' + k).toEqual(ref.outputs[k]);
    },
    180000,
  );
}
