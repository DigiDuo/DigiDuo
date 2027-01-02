import assert from 'node:assert/strict';
import { sha256 } from '../src/archive.mjs';
import { verifiedLibrary, fillBanks } from '../src/usb/library.mjs';

const data = new Uint8Array(427 * 0x45a);
for (let i = 0; i < 427; i++) {
  data.set([i >> 8, i & 255], i * 0x45a);
  data.set([0xc5, 65 + i % 26], i * 0x45a + 17); // shared names, including Å
}
data.set(new TextEncoder().encode('ABCDEFGHIJKLMNOP'), 0x45a + 17);
const hash = await sha256(data);
await assert.rejects(verifiedLibrary(data.subarray(1), hash));
await assert.rejects(verifiedLibrary(data, 'bad'));
const sounds = await verifiedLibrary(data, hash);
const slots = new Map();
let writes = 0;
const decoder = new TextDecoder('windows-1252');
const store = {
  async list(bank) {
    return Array.from({length:256}, (_, slot) => {
      const bytes = slots.get(bank * 256 + slot);
      return {slot, exists:!!bytes, name:bytes ? decoder.decode(bytes.subarray(17, 32)).split('\0')[0] : ''};
    });
  },
  async read(bank, slot) { return slots.get(bank * 256 + slot).slice(); },
  async write(bank, slot, sound) {
    const id = bank * 256 + slot;
    assert(!slots.has(id));
    slots.set(id, sound.slice());
    writes++;
  },
};
const run = (backend = store) => fillBanks(backend, sounds, () => {});
const user = sounds[0].slice();
user[2] = 42;
for (let n = 0; n < 2048 - 426; n++) slots.set(n, user);
await assert.rejects(run(), /Free 1 more/);
assert.equal(writes, 0);
slots.clear();
slots.set(6 * 256, user);
await assert.rejects(run({...store, async read(bank, slot) {
  if (writes === 30) throw Error('Disconnected');
  return store.read(bank, slot);
}}), /Disconnected/);
await run();
await run();
assert.equal(writes, 427);
assert.equal(slots.get(6 * 256), user);
sounds.forEach((sound, i) => assert.deepEqual(slots.get(6 * 256 + 1 + i), sound));
// A transient empty index at boot must not duplicate the library.
let loading = true;
await fillBanks({
  ...store,
  async list(bank) {
    const rows = await store.list(bank);
    return loading ? rows.map(row => ({...row, exists: false})) : rows;
  },
  async write() { assert.fail('Unexpected preset write after restart'); },
}, sounds, () => {}, 1, async () => { loading = false; });
assert(!loading);
slots.clear();
await assert.rejects(run({...store, read: async () => user}), /verification failed/);
assert.equal(slots.size, 1);
