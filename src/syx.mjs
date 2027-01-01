// Fixed-format SysEx transport for the two accepted releases. Ported from
// digikit's container and packet codecs. See LICENSE and NOTICE.
import { unpack, pack } from './codec.mjs';

const offsets = [5, 2, 3, 4, 7, 8];
const align = (n) => (n + 15) & ~15;

export function transport(file, product, sizes) {
  const blocks = (file.byteLength - 32) / 128;
  if (!Number.isInteger(blocks) || blocks < 1 || blocks > 20000 || file[4] !== product) {
    throw Error('Unexpected SysEx layout');
  }
  const data = new Uint8Array(blocks * 101);
  let q = 0;
  for (let i = 16; i < file.length - 16; i += 128) {
    if (file[i] !== 240 || file[i + 4] !== product || file[i + 6] !== 126 || file[i + 127] !== 247) {
      throw Error('Unexpected SysEx packet');
    }
    let at = i + 10;
    const end = i + 126;
    while (at < end) {
      const msb = file[at++];
      for (let k = 6; k >= 0 && at < end; k--) data[q++] = file[at++] | (((msb >> k) & 1) << 7);
    }
  }
  const head = new DataView(data.buffer);
  const size = head.getUint32(0);
  if (size + 8 > data.length || head.getUint32(8) !== 0x454c4533 || head.getUint32(36) !== 6) {
    throw Error('Invalid container');
  }
  const sections = {};
  let previous = 144;
  offsets.forEach((id, i) => {
    const pos = 40 + i * 16;
    const offset = head.getUint32(pos + 4),
      n = head.getUint32(pos + 8);
    if (head.getUint32(pos) !== id || offset !== previous || offset + n > size) {
      throw Error('Invalid section directory');
    }
    sections[id] = data.subarray(8 + offset, 8 + offset + n);
    previous = align(offset + n);
  });
  if (previous + 32 !== size) throw Error('Invalid container length');
  const lengths = sizes ?? (product === 20 ? [3275616, 321016] : [3196288, 836956]);
  return {
    size,
    main: unpack(sections[3], lengths[0]),
    dsp: unpack(sections[7], lengths[1]),
    sections,
    header: data.subarray(8, 152),
    suffix: data.subarray(size - 24, size + 8),
  };
}

function counter(buffer, index, number) {
  buffer[index] = (number >>> 14) & 127;
  buffer[index + 1] = (number >>> 7) & 127;
  buffer[index + 2] = number & 127;
}

function frame(stream, source) {
  const n = Math.ceil(stream.length / 101);
  const out = new Uint8Array(32 + 128 * n);
  out.set(source.subarray(0, 16));
  out.set(source.subarray(-16), out.length - 16);
  counter(out, 12, n);
  counter(out, out.length - 4, n);
  const k = source[8];
  let at = 0;
  for (let i = 0; i < n; i++) {
    const base = 16 + i * 128;
    out.set(source.subarray(16, 23), base);
    counter(out, base + 7, i + 242);
    let pos = base + 10;
    const end = base + 126;
    while (pos < end) {
      const tag = pos++;
      for (let b = 6; b >= 0 && pos < end; b--) {
        const v = stream[at++] ?? 0;
        out[tag] |= (v >>> 7) << b;
        out[pos++] = v & 127;
      }
    }
    let sum = k;
    for (let j = 0; j < 119; j++) sum += out[base + 7 + j] ^ (k + j);
    out[end] = sum & 127;
    out[end + 1] = 247;
  }
  return out;
}

// This is a delta for a single already-tested image. Its unmodified sections
// come from the input. Its fixed final 32 bytes are part of that exact delta.
// The builder contains no signing key or facility for arbitrary firmware.
export function assemble(source, original, main, dsp, tail, progress, packedSize) {
  const payload = { ...original.sections };
  payload[3] = pack(main, (fraction) => progress('main', fraction));
  progress('dsp');
  if (dsp !== original.dsp) payload[7] = pack(dsp);
  const size = 144 + offsets.reduce((n, id) => n + align(payload[id].length), 0) + 32;
  if (size !== packedSize || tail.length !== 32) throw Error('Incorrect assembled image size');
  const stream = new Uint8Array(size + 8);
  const header = new DataView(stream.buffer);
  header.setUint32(0, size);
  stream.set(original.header, 8);
  let at = 144;
  offsets.forEach((id, i) => {
    const block = payload[id];
    header.setUint32(44 + i * 16, at);
    header.setUint32(48 + i * 16, block.length);
    stream.set(block, at + 8);
    at += align(block.length);
  });
  stream.set(tail, at + 8);
  let sum = 0;
  for (let i = 0; i < size / 4; i++) sum = (sum + ((i + 1) ^ header.getUint32(i * 4 + 8))) >>> 0;
  header.setUint32(4, sum);
  return frame(stream, source);
}
