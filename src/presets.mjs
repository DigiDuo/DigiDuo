import { unpack } from './codec.mjs';

// Index is the Digitone II machine ID, not the DigiDuo menu order.
export const synthNames = ['FM Tone', 'Wavetone', 'FM Drum', 'Swarmer'];

// Each row lists the DN2 source slots in DigiDuo NRPN order (1:73..105).
// Zero denotes an unassigned control. 1:100 is track level, never send it.
// FM Drum and Swarmer use the Digitakt's own TUNE, 1:0.
const sources = [
  [25, 26, 27, 28, 29, 30, 31, 32, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 33, 46, 47, 48, 0, 58, 59, 60, 0, 0, 62, 63, 64, 61],
  [25, 26, 29, 30, 31, 32, 35, 36, 28, 27, 37, 39, 34, 33, 0, 38, 40, 41, 42, 43, 44, 45, 46, 47],
  [0, 26, 27, 29, 31, 32, 30, 28, 35, 33, 34, 36, 39, 37, 38, 40, 41, 48, 50, 49, 0, 0, 51, 52, 53, 45, 42, 0, 43, 44, 54, 46, 47],
  [0, 28, 26, 29, 30, 27, 31, 32],
];

// Shared filter, amp and send values. Both synth and sampler use the same
// NRPN for these controls. The existing filter machine stays selected.
const common = [
  // NRPN LSB, sound storage slot
  [16, 78], [17, 79], [18, 80], [19, 81], [20, 74], [21, 75], [22, 73],
  [23, 77], [24, 83], [25, 84], [26, 76], [68, 85], [69, 82],
  [30, 87], [31, 88], [32, 89], [33, 90], [34, 91], [35, 92], [36, 93],
  [37, 94], [38, 95], [39, 96], [40, 97], [41, 98],
];

// An LFO destination in a DN2 sound is a storage slot, not the runtime
// parameter number that DT2 expects over MIDI. For slots 33 onward these
// are the targets declared by each synth's rows. Zero means unroutable.
export const synthDestinations = [
  [71, 72, 73, 74, 26, 27, 31, 32, 0, 0, 75, 76, 77, 33, 78, 79, 80, 34, 81, 0, 0, 82, 0, 0,
    0, 87, 88, 89, 90, 91, 92, 93, 94, 83, 84, 85, 86],
  [71, 26, 72, 27, 31, 32, 33, 34, 73, 74, 75, 76, 77, 78, 79, 80, 81, 82, 83, 84, 85, 86, 87, 88, 89],
  [25, 71, 72, 32, 73, 31, 26, 27, 75, 76, 74, 33, 78, 79, 77, 34, 80, 88, 90, 91, 87, 93, 89,
    81, 83, 82, 84, 85, 86, 92],
  [25, 26, 27, 31, 32, 71, 33, 34],
];
// Slots 73..106. No portamento, track level, sample selection or routing
// switches without a verified compatible target.
const sharedDestinations = [
  35, 36, 37, 38, 39, 40, 41, 42, 43, 48, 45, 46, 44, 0, 50, 51, 52, 53,
  54, 57, 55, 56, 58, 59, 0, 0, 0, 0, 64, 65, 0, 67,
];

export function lfoDestination(machine, lane, slot) {
  // LFOs are interleaved in storage. Only later lanes can target earlier
  // lanes and a destination may never itself point at a destination.
  if (slot < 33) {
    const target = (slot & 3) - 1, control = slot >> 2;
    return target >= 0 && target < lane && control !== 3 ? 8 * target + control + 1 : 0;
  }
  if (slot < 73) return synthDestinations[machine][slot - 33] || 0;
  return sharedDestinations[slot - 73] || 0;
}

export function factoryPresets(main, convert = preset => preset) {
  const bank = unpack(main.subarray(0x276700), 512 * 1024);
  const decoder = new TextDecoder('windows-1252');
  const presets = [];
  for (let slot = 0; slot < 512; slot++) {
    const start = slot * 1024 + 5;
    const record = new DataView(bank.buffer, start, 1019);
    if (!record.getUint32(0)) continue;
    const version = record.getUint32(4);
    const machine = record.getUint8(version ? 0xf4 : 0xf0);
    if (record.getUint32(0) !== 0xbeefbace || version > 1 || !sources[machine] ||
        record.getUint32(version ? 0x163 : 0x13b) !== 0xbacef00c)
      throw Error('Unexpected Digitone II preset format.');
    const name = decoder.decode(bank.subarray(start + 12, start + 28)).split('\0')[0].trim();
    // Signed 8.8 words are nonnegative for these controls. MIDI carries
    // the high 14 bits. Clamp legacy enumerations to DigiDuo's range.
    const values = [];
    function add(lsb, storage, max = 0x7ffe) {
      const raw = record.getUint16(0x1c + 2 * storage);
      if (raw > 0x7fff) throw Error('Unexpected preset value.');
      values.push([lsb, Math.min(raw, max) >> 1]);
    }
    if (machine === 2 || machine === 3) add(0, 25 + 8);
    sources[machine].forEach((src, i) => {
      if (!src) return;
      const table = machine === 1 && (src === 27 || src === 33);
      add(73 + i, src + 8, table ? 256 : undefined);
    });
    for (const [lsb, storage] of common)
      add(lsb, storage, lsb === 41 ? 256 : undefined);
    const skipped = [];
    for (let lane = 0; lane < 3; lane++) {
      const base = 42 + 8 * lane;
      const requested = record.getUint8(0x1c + 2 * (13 + lane));
      const target = lfoDestination(machine, lane, requested);
      if (requested && !target) skipped.push(lane + 1);
      for (let control = 0; control < 8; control++) {
        // LFO 3 phase, mode and depth use 1:70..72, not 1:63..65.
        const lsb = base + control + (lane === 2 && control >= 5 ? 7 : 0);
        if (control === 3) values.push([lsb, target << 7]);
        else add(lsb, 1 + lane + 4 * control);
      }
    }
    const filter = record.getUint8(version ? 0xf5 : 0xf1);
    const arp = version && record.getUint8(331) ? bank.slice(start + 331, start + 354) : null;
    // v1 uses the earlier speed numbering. Read the conversion table used
    // by the stock 1.12 sound upgrader rather than guessing from menu text.
    if (arp) arp[1] = new DataView(main.buffer, main.byteOffset + 0x1fcae0, 72).getUint32(arp[1] * 4);
    presets.push(convert({ slot, name, machine, filter, values, arp, skipped }, record));
  }
  if (presets.length !== 427) throw Error('Incomplete preset bank.');
  return presets;
}

// MIDI channel numbers in the UI are one-based. Send no program changes,
// clock, transport or SysEx. Deselect NRPN after the final data entry.
export function presetMessages(preset, channel) {
  if (!Number.isInteger(channel) || channel < 1 || channel > 16) throw Error('Invalid MIDI channel.');
  const cc = 0xb0 + channel - 1;
  // Disconnect the previous patch's LFOs before changing controls. Arm
  // the new routes only after their rates, modes and depths have arrived.
  const destinations = [45, 53, 61];
  const commands = [
    ...destinations.map(key => [key, 0]),
    ...preset.values.filter(([key]) => !destinations.includes(key)),
    ...preset.values.filter(([key]) => destinations.includes(key)),
  ].map(([lsb, v]) =>
    [cc, 99, 1, cc, 98, lsb, cc, 6, v >> 7, cc, 38, v & 127]);
  commands.push([cc, 99, 127, cc, 98, 127]);
  return commands;
}
