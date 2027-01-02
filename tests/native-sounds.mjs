// node tests/native-sounds.mjs path/to/Digitakt_II_OS1.17.syx path/to/Digitone_II_OS1.12.syx
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { catalog, checked } from '../tools/edition.mjs';
import { transport } from '../src/syx.mjs';
import { factoryPresets } from '../src/presets.mjs';
import { nativeSounds } from '../src/native-sounds.mjs';

const [dt, dn] = catalog.inputs.map((input, i) => transport(checked(process.argv[i + 2], input), 20 + i).main);
const sounds = nativeSounds(dt, dn);
assert.equal(sounds.length, 427);
assert.throws(() => nativeSounds(new Uint8Array(dt.length), dn));
assert.throws(() => nativeSounds(dt, dn.subarray(0, 4096)));

// Read the actual module declarations independently of the conversion tables.
const rows = ['fm-tone', 'wavetone', 'fm-drum', 'swarmer'].map((machine, i) => {
  const fm = machine.startsWith('fm-');
  const path = '../vendor/modules/machine/tkt/' + machine + '/src/' + (fm ? 'rows.c' : 'module.c');
  const code = readFileSync(new URL(path, import.meta.url), 'utf8').replace(/NRPN\(\d+\)/g, 'nrpn');
  const matches = [...code.matchAll(fm ? /ROW\(("[^)]*)\)/g : /\{("[^}]+)\}/g)];
  const controls = matches.map(m => m[1].split(',').map(x => x.trim())).filter(r => r.length >= 18);
  assert.equal(controls.length, [38, 25, 30, 8][i]);
  return controls;
});
const ext = readFileSync(new URL('../vendor/services/machines/src/ext/id.rs', import.meta.url), 'utf8')
  .split('pub const ID:')[1].split('= [')[1].split('];')[0].replace(/\/\/.*$/gm, '').match(/\d+/g).map(Number);
const dtView = new DataView(dt.buffer);
let routes = 0, arps = 0, controls = 0;
const bank = factoryPresets(dn, (p, source) => ({ ...p, source }));
for (const [i, { machine, filter, source, values, arp }] of bank.entries()) {
  const bytes = sounds[i];
  const r = new DataView(bytes.buffer, bytes.byteOffset + 5);
  const type = [16, 18, 17, 19][machine];
  assert.equal(bytes.length, 0x45a);
  assert.deepEqual([...bytes.slice(0, 5)], [0, 0, 0, 3, 0]);
  assert.equal(r.getUint32(0), 0xbeefbace);
  assert.equal(r.getUint32(4), 3);
  assert.equal(r.getUint32(0x451), 0xbacef00c);
  for (let j = 8; j < 28; j++) assert.equal(r.getUint8(j), source.getUint8(j));
  assert.equal(r.getUint8(0xd2), type);
  assert.equal(r.getUint8(0xd3), filter);
  assert.equal(r.getUint32(0x129), 0xffffffff);
  const slab = 0x139;
  assert.equal(r.getUint32(slab), 0x444b5831);
  assert.equal(r.getUint8(slab + 4), type);
  assert.equal(r.getUint8(slab + 5), [32, 19, 23, 1][machine]);
  assert.equal(r.getUint16(slab + 6), 1);
  for (let j = slab; j < 0x439; j += 12) assert.equal(r.getUint32(j), r.getUint32(j + 8));
  const word = slot => r.getUint16(28 + 2 * slot);
  assert.equal(word(36), 0); // no sample dependency
  for (const row of rows[machine]) {
    const at = row[9], n = Number(row[10]);
    const raw = source.getUint16(28 + 2 * (Number(row[13]) + 8));
    const actual = at === 'X' || at === 'FM_AT_EXT' ?
      r.getUint16(slab + 12 + 12 * (n >> 2) + 2 * (n % 4)) :
      word(at === 'P' || at === 'FM_AT_PARAM' ? [34, 35, 39, 40, 41, 42][n] : 33);
    assert.equal(actual, Math.max(Number(row[2]), Math.min(raw, Number(row[3]))), i + ' ' + row[0]);
    controls++;
  }
  for (let slot = 73; slot <= 104; slot++) {
    const value = source.getUint16(28 + 2 * slot);
    assert.equal(word(slot - 30), slot === 98 || slot === 103 ? Math.min(value, 256) : value);
  }
  const midi = new Map(values);
  for (let lane = 0; lane < 3; lane++) {
    const id = word(13 + lane) >> 8;
    const target = id < 77 ? dtView.getUint32(0x213764 + 4 * id) : 71 + ext.indexOf(id);
    assert.equal(target, midi.get(45 + 8 * lane) >> 7);
    if (target) routes++;
  }
  const start = slab + 60 * 12;
  assert.equal(r.getUint32(start), 0x41525031);
  const config = Array.from({ length: 24 }, (_, j) => r.getUint8(start + 12 + 12 * (j >> 3) + j % 8));
  if (arp) {
    arps++;
    const [mode, speed, range, nlen, last, high, low, ...offsets] = arp;
    assert.deepEqual(config, [mode, speed, range + 1, nlen, last + 1, mode, high ^ 255, low ^ 255, ...offsets]);
  } else assert.deepEqual(config, [0, 13, 1, 14, 16, 1, ...Array(18).fill(0)]);
}
assert.equal(arps, 14);
assert.equal(routes, 868);
console.log('427 native sounds, %d synth values, %d LFO routes, %d arps passed.', controls, routes, arps);
