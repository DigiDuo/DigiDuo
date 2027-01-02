import { sha256 } from '../archive.mjs';
import { SoundBanks } from './soundbanks.mjs';

const size = 0x45a;
const count = 427;
// Prefer two consecutive banks. Leave the factory bank until last.
const order = [6, 7, 5, 4, 3, 2, 1, 0];
const same = (a, b) => a.length === b.length && a.every((byte, i) => byte === b[i]);

export async function verifiedLibrary(data, hash) {
  if (data?.length !== count * size || await sha256(data) !== hash)
    throw Error('Invalid Digitone II preset library.');
  return Array.from({length:count}, (_, i) => data.subarray(i * size, (i + 1) * size));
}

export async function installLibrary(session, sounds, progress) {
  return fillBanks(new SoundBanks(session), sounds, progress, 6);
}

export async function fillBanks(store, sounds, progress, retries = 0, pause = ms => new Promise(resolve => setTimeout(resolve, ms))) {
  const byName = new Map(), free = [];
  const decoder = new TextDecoder('windows-1252');
  // ListData exposes only 15 bytes even for a 16-byte name.
  const key = name => name.slice(0, 15).split('\0')[0].trim().toUpperCase();
  for (const sound of sounds) {
    const name = key(decoder.decode(sound.subarray(17, 33)));
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push(sound);
  }
  const missing = new Set(sounds);
  for (const bank of order) {
    progress('Checking preset bank ' + String.fromCharCode(65 + bank));
    for (const {slot, name, exists} of await store.list(bank)) {
      if (!exists) {
        free.push({bank, slot});
        continue;
      }
      // A user sound can have the same name. Only skip byte-for-byte matches.
      const candidates = byName.get(key(name));
      if (!candidates) continue;
      progress('Checking existing presets · ' + (sounds.length - missing.size) + ' of ' + sounds.length,
        sounds.length - missing.size, sounds.length, 0);
      const existing = await store.read(bank, slot);
      const match = candidates.find(sound => missing.has(sound) && same(sound, existing));
      if (match) missing.delete(match);
    }
  }
  // After a restart the DT2 can report all 2,048 slots empty while
  // loading its index. Discard that snapshot before planning any writes.
  if (free.length === order.length * 256 && retries > 0) {
    progress('Waiting for the preset browser');
    await pause(3000);
    return fillBanks(store, sounds, progress, retries - 1, pause);
  }
  if (missing.size > free.length)
    throw Error('Free ' + (missing.size - free.length) + ' more +Drive preset slots and try again.');
  let i = 0;
  for (const sound of missing) {
    const {bank, slot} = free[i++];
    progress('Installing Digitone II preset ' + i + ' of ' + missing.size, sounds.length - missing.size + i - 1, sounds.length, 0);
    await store.write(bank, slot, sound);
    if (!same(sound, await store.read(bank, slot)))
      throw Error('Preset verification failed at ' + String.fromCharCode(65 + bank) + (slot + 1) + '. Retry setup.');
  }
  progress('Digitone II presets verified', sounds.length, sounds.length, 0);
}
