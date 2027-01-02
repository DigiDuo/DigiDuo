import { factoryPresets, lfoDestination, synthDestinations } from './presets.mjs';

// DN2 machine order. Counts match the four modules' extended row tables.
const nativeTypes = [16, 18, 17, 19];
const nativeRows = [32, 19, 23, 1];
// Storage IDs from services/machines/src/ext/id.rs, rows 0..23.
const extendedIds = [
  77, 78, 80, 81, 83, 86, 87, 89, 90, 92, 95, 96,
  98, 99, 101, 102, 104, 105, 107, 110, 111, 113, 114, 116,
];
const slices = 0x139;

function storeArp(sound, arp) {
  const config = new Uint8Array(24);
  if (arp) {
    const [mode, speed, range, nlen, last, high, low] = arp;
    config.set([mode, speed, range + 1, nlen, last + 1, mode, ~high, ~low]);
    config.set(arp.subarray(7), 8);
  } else config.set([0, 13, 1, 14, 16, 1]);
  sound.setUint32(slices + 60 * 12, 0x41525031); // ARP1
  config.forEach((byte, i) => sound.setUint8(slices + (61 + (i >> 3)) * 12 + i % 8, byte));
  // Stock loader requires loop == start to preserve each DKX1 and ARP1 entry.
  for (let at = slices; at < slices + 64 * 12; at += 12)
    sound.setUint32(at + 8, sound.getUint32(at));
}

// DT2 1.17 single-sound saver 0x400dbd44. Each +Drive sound has a five-byte
// wrapper around a v3 record. No sample references or project state are needed.
export function nativeSounds(dtMain, dnMain) {
  const dt = new DataView(dtMain.buffer, dtMain.byteOffset, dtMain.byteLength);
  const slots = Array.from({ length: 69 }, (_, i) => dt.getUint32(0x213650 + i * 4));
  if (slots[25] !== 33 || slots[68] !== 76 || new Set(slots).size !== 69 ||
      slots.some(id => id > 76) || dt.getUint32(0x2ab108) !== 0xffffffff)
    throw Error('Unexpected Digitakt II sound format.');

  return factoryPresets(dnMain, ({ machine, filter, arp }, source) => {
    const bytes = new Uint8Array(0x45a);
    bytes[3] = 3;
    const sound = new DataView(bytes.buffer, 5);
    sound.setUint32(0, 0xbeefbace);
    sound.setUint32(4, 3);
    sound.setUint32(0x451, 0xbacef00c);
    bytes.set(new Uint8Array(source.buffer, source.byteOffset + 8, 20), 5 + 8); // tags and name
    const version = source.getUint32(4);
    const settings = version ? 0xf4 : 0xf0;
    const type = nativeTypes[machine];
    sound.setUint8(0xd2, type);
    sound.setUint8(0xd3, filter);
    for (let i = 2; i < 8; i++) sound.setUint8(0xd2 + i, source.getUint8(settings + i));
    sound.setUint32(0x129, 0xffffffff); // no sample
    bytes.set([0, 13, 0, 14, 15, 255, 255], 5 + 0x439); // stock arp off
    sound.setUint32(slices, 0x444b5831); // DKX1
    sound.setUint32(slices + 4, type << 24 | nativeRows[machine] << 16 | 1);
    const value = slot => source.getUint16(0x1c + 2 * slot);
    const write = (slot, raw) => sound.setUint16(0x1c + 2 * slot, raw);
    write(33, 0x4000); // neutral tune unless the machine maps it below
    // The FM Tone switches and key tracking rows hold values but aren't destinations.
    const rows = synthDestinations[machine].slice();
    if (machine === 0) {
      rows[8] = 97;
      rows[19] = 95;
      rows[20] = 96;
      rows[22] = 98;
      rows[23] = 99;
      rows.push(100, 101, 102);
    }
    rows.forEach((target, i) => {
      if (!target) return;
      let raw = value(33 + i);
      if (machine === 1 && (i === 2 || i === 8)) raw = Math.min(raw, 256);
      if (target < 71) write(slots[target], raw);
      else {
        const e = target - 71;
        sound.setUint16(slices + 12 * (1 + (e >> 2)) + 2 * (e % 4), raw);
      }
    });
    // Shared filter, amplifier and FX slots follow 40 DN2 vs 10 DT2 source slots.
    for (let slot = 73; slot <= (version ? 106 : 104); slot++)
      write(slot - 30, slot === 98 || slot === 103 ? Math.min(value(slot), 256) : value(slot));
    function destination(slot, lane) {
      const index = lfoDestination(machine, lane, slot);
      return index < 71 ? slots[index] : extendedIds[index - 71];
    }
    for (let lane = 0; lane < 3; lane++) {
      for (let control = 0; control < 8; control++) {
        const slot = 1 + lane + 4 * control;
        write(slot, control === 3 ? destination(value(slot) >> 8, lane) << 8 : value(slot));
      }
    }
    const groups = version ? 6 : 5;
    const mods = settings + 8;
    for (let i = 0; i < groups * 12; i += 3) {
      sound.setUint16(0xda + i, source.getUint16(mods + i));
      sound.setUint8(0xdc + i, destination(source.getUint8(mods + i + 2), 3));
    }
    for (let i = 0; i < 7; i++) sound.setUint8(0x122 + i, source.getUint8(mods + 12 * groups + i));
    storeArp(sound, arp);
    return bytes;
  });
}
