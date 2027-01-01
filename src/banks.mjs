// Only the first 33 frames are stored. The instrument builds the other 145
// at boot. Each cycle includes the guard sample used for interpolation.
export function oscillators(dsp) {
  const dv = new DataView(dsp.buffer, dsp.byteOffset, dsp.byteLength);
  const f = Math.fround;
  const get = (i) => dv.getFloat32(375076 + i * 4, true);
  function immediate(i) {
    const a = new DataView(new ArrayBuffer(4));
    a.setUint16(0, dv.getUint16(i + 2, true));
    a.setUint16(2, dv.getUint16(i + 4, true));
    return a.getFloat32(0);
  }
  const tau = immediate(411102);
  const cutoff = immediate(411464);
  const tuning = immediate(411418);
  const start = immediate(411348) - immediate(411356);
  const octave = immediate(411366);
  const halfPi = immediate(411508);
  const invPi = get(0),
    lo = f(get(1) + get(2)),
    hi = get(4);
  const c4 = get(6),
    c3 = get(7),
    c2 = get(8),
    c1 = get(9);
  function trig(angle, cosine) {
    const n = Math.round(f((cosine ? f(angle + halfPi) : angle) * invPi));
    const k = cosine ? n - 0.5 : n;
    const x = f(f(angle - f(hi * k)) - f(lo * k));
    const y = f(x * x);
    let value;
    if (cosine) {
      const y2 = f(y * y),
        y3 = f(y2 * y),
        y4 = f(y3 * y);
      const l = f(f(f(c1 * y) + f(c2 * y2)) + f(c3 * y3));
      value = f(f(l + f(1 + f(c4 * y4))) * x);
    } else {
      const a = f(c3 + f(c4 * y));
      const b = f(c2 + f(y * a));
      const c = f(c1 + f(y * b));
      value = f(x + f(x * f(y * c)));
    }
    return f(n & 1 ? -value : value);
  }
  const samples = new Uint8Array(364912);
  const output = new DataView(samples.buffer);
  samples.set(dsp.subarray(238932, 238932 + 67652));
  // SHARC+ RECIPS ROM mantissa measurements from Digikit (AGPL-3.0).
  const seeds = [
    255, 252, 248, 244, 240, 236, 232, 228, 224, 222, 218, 214, 212, 208, 204, 202, 198, 194, 192, 188, 186,
    182, 180, 178, 174, 172, 168, 166, 164, 160, 158, 156, 152, 150, 148, 146, 142, 140, 138, 136, 134, 130,
    128, 126, 124, 122, 120, 118, 116, 114, 112, 110, 108, 106, 104, 102, 100, 98, 96, 94, 92, 90, 88, 86, 84,
    82, 80, 80, 78, 76, 74, 72, 70, 70, 68, 66, 64, 62, 62, 60, 58, 56, 56, 54, 52, 50, 50, 48, 46, 46, 44,
    42, 40, 40, 38, 36, 36, 34, 32, 32, 30, 30, 28, 26, 26, 24, 24, 22, 20, 20, 18, 18, 16, 14, 14, 12, 12,
    10, 10, 8, 8, 6, 6, 4, 4, 2, 2, 0,
  ];
  const fl = new Float32Array(1),
    bits = new Uint32Array(fl.buffer);
  function divide(a, b) {
    fl[0] = b;
    const e = bits[0] >>> 23;
    bits[0] = ((253 - e) << 23) | (seeds[(bits[0] >>> 16) & 127] << 15);
    const r = fl[0];
    let n = f(r * a),
      d = f(r * b);
    for (let i = 0; i < 3; i++) {
      const q = f(2 - d);
      n = f(q * n);
      d = f(q * d);
    }
    const q = f(2 - d);
    n = f(n * q);
    return f(n + f(f(q - d) * n));
  }
  const tones = [];
  function partial(h) {
    if (tones[h]) return tones[h];
    const wave = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) {
      wave[i] = trig(f(f(((i + 0.5) * tau) / 1024) * h), false);
    }
    return (tones[h] = wave);
  }
  function store(at, wave) {
    let peak = 0;
    for (const v of wave) peak = Math.max(peak, Math.abs(v));
    for (let i = 0; i <= 1024; i++) {
      const value = Math.floor(divide(wave[i & 1023], peak) * 32768);
      output.setInt16(at + i * 2, Math.min(32767, value), true);
    }
  }
  store(67656, partial(1));
  for (let index = 0; index < 48; index++) {
    const count = Math.floor(cutoff / (tuning * 2 ** ((2 * index + start) / octave)));
    const step = divide(halfPi, count);
    const tri = new Float32Array(1024),
      saw = new Float32Array(1024),
      square = new Float32Array(1024);
    for (let h = 1; h <= count; h++) {
      const window = trig(f(step * (h - 1)), true);
      const weight = f(window * window);
      const a = divide(weight, h);
      const b = divide(h & 2 ? -weight : weight, h * h);
      const wave = partial(h);
      for (let i = 0; i < 1024; i++) {
        const v = f(a * wave[i]);
        saw[i] += v;
        if (h & 1) {
          square[i] += v;
          tri[i] += f(b * wave[i]);
        }
      }
    }
    store(69712 + index * 2050, tri);
    store(168112 + index * 2050, saw);
    store(266512 + index * 2050, square);
  }
  return samples;
}

// The 32 contiguous mono samples span two payloads and a 36-byte zero
// fill record in the Digitone II DSP loader. The directory is in bytes.
export function transients(dsp) {
  const words = new DataView(dsp.buffer, dsp.byteOffset, dsp.byteLength);
  let next = 0x8045b0c8;
  for (let i = 0; i < 32; i++) {
    const offset = 0xb620 + i * 8;
    if (words.getUint32(offset, true) !== next) throw Error('Invalid transient directory');
    next += 2 * words.getUint32(offset + 4, true);
  }
  if (next !== 0x804abe88) throw Error('Invalid transient bank size');
  const pcm = new Uint8Array(331200);
  pcm.set(dsp.subarray(492316, 544548));
  pcm.set(dsp.subarray(544580, 544580 + 278932), 52268);
  return pcm;
}

export function wav(pcm) {
  const file = new Uint8Array(44 + pcm.byteLength);
  const dv = new DataView(file.buffer);
  const text = (at, s) => file.set(new TextEncoder().encode(s), at);
  text(0, 'RIFF');
  dv.setUint32(4, pcm.byteLength + 36, true);
  text(8, 'WAVEfmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true);
  dv.setUint32(24, 48000, true);
  dv.setUint32(28, 96000, true);
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  text(36, 'data');
  dv.setUint32(40, pcm.byteLength, true);
  file.set(pcm, 44);
  return file;
}
