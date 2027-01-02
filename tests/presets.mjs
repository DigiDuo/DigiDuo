// node tests/presets.mjs path/to/Digitone_II_OS1.12.syx
import assert from 'node:assert/strict';
import { catalog, checked } from '../tools/edition.mjs';
import { transport } from '../src/syx.mjs';
import { factoryPresets, presetMessages } from '../src/presets.mjs';
import { arpInstructions, sendPreset } from '../src/picker.mjs';

const original = checked(process.argv[2], catalog.inputs[1]);
const { main } = transport(original, 21);
const bank = factoryPresets(main);
assert.equal(new Set(bank.map(p => p.slot)).size, 427);
assert.deepEqual([0, 1, 2, 3].map(m => bank.filter(p => p.machine === m).length), [124, 124, 139, 40]);
assert.equal(bank.filter(p => p.arp).length, 14);
assert.equal(bank.filter(p => p.arp?.[1] === 13).length, 13);
const destinations = [45, 53, 61];
assert.deepEqual(bank.flatMap(p => p.skipped.map(lane => [p.slot, lane])), [[224, 2], [228, 1]]);
let routes = 0;
for (const p of bank) {
  assert(p.name && p.filter < 6);
  if (p.arp) assert.doesNotMatch(arpInstructions(p.arp), /undefined|NaN/);
  const ids = new Set(p.values.map(([id]) => id));
  assert.equal(ids.size, [79, 72, 79, 57][p.machine]);
  const values = new Map(p.values);
  destinations.forEach((key, lane) => {
    const target = values.get(key) / 128;
    assert(Number.isInteger(target));
    if (p.skipped.includes(lane + 1)) assert.equal(target, 0);
    if (target) routes++;
    assert(target === 0 || (target <= lane * 8 && target % 8 !== 4) ||
      [25, 26, 27, 31, 32, 33, 34, 64, 65, 67].includes(target) ||
      (target >= 35 && target <= 59) || (target >= 71 && target <= 94));
  });
  assert(!ids.has(100)); // Track level
  assert.equal(ids.has(0), p.machine >= 2); // Stock tune
  for (const ch of [1, 16]) {
    const commands = presetMessages(p, ch);
    assert.deepEqual(commands.pop(), [175 + ch, 99, 127, 175 + ch, 98, 127]);
    assert.equal(commands.length, ids.size + 3);
    for (const [lane, key] of destinations.entries()) {
      assert.deepEqual(commands[lane].filter((_, i) => i % 3 === 2), [1, key, 0, 0]);
      assert.deepEqual(commands.at(lane - 3).filter((_, i) => i % 3 === 2), [1, key, values.get(key) >> 7, 0]);
    }
    for (const bytes of commands) {
      assert.equal(bytes.length, 12);
      bytes.forEach((b, i) => assert(i % 3 ? b >= 0 && b < 128 : b === 175 + ch));
    }
  }
}
assert.equal(routes, 868);
assert.throws(() => presetMessages(bank[0], 17));
assert.throws(() => factoryPresets(main.subarray(0, 2000)));
const messages = [];
const port = {
  name: 'Elektron Digitakt II', state: 'connected',
  async open() {}, async close() {}, send(data, at) { messages.push([data, at]); },
};
await assert.rejects(sendPreset({ outputs: [port, port] }, bank[0], 1, false));
await assert.rejects(sendPreset({ outputs: [{ ...port, name: 'Digitone II' }] }, bank[0], 1, false));
assert.equal(messages.length, 0);
await sendPreset({ outputs: [port] }, bank[0], 11, false);
assert.deepEqual(messages.map(([bytes]) => bytes), presetMessages(bank[0], 11));
await sendPreset({ outputs: [port] }, bank[0], 11, true);
assert.deepEqual(messages.slice(-2).map(([bytes]) => bytes), [[154, 48, 48], [138, 48, 0]]);
assert.equal(messages.at(-1)[1], messages.at(-2)[1] + 350);
console.log('427 presets across four machines, 14 arp patterns, 868 LFO routes, MIDI routing and audition passed.');
