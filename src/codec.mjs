// Derived from digikit's patchkit/src/aplib.rs and tools/firmware/elz.py.
// Copyright (C) 2026 Em D. AGPL-3.0-or-later, see LICENSE and NOTICE.
// The tag order and tie-breaking are part of this build's binary identity.
const FAR = 3328,
  BIAS = 767,
  END = 0x1000002;

export function unpack(input, length) {
  const out = new Uint8Array(length);
  const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
  const end = 8 + view.getUint32(0);
  let position = 8,
    left = 0,
    tag = 0,
    at = 0,
    distance = 1;
  if (end > input.length) throw Error('Truncated section');
  function byte() {
    if (position >= end) throw Error('Incomplete compressed stream');
    return input[position++];
  }
  function bit() {
    if (!left) {
      tag = byte();
      left = 8;
    }
    return (tag >>> --left) & 1;
  }
  function gamma() {
    let v = 1;
    do {
      v = 2 * v + bit();
      if (v > END) throw Error('Invalid bit field');
    } while (!bit());
    return v;
  }
  for (;;) {
    if (bit()) {
      if (at === length) throw Error('Oversized literal');
      out[at++] = byte();
      continue;
    }
    const code = gamma();
    if (code !== 2) {
      const raw = (256 * code + byte()) >>> 0;
      if (raw === BIAS) break;
      distance = raw - BIAS;
    }
    const size = bit() * 2 + bit();
    const run = (size || gamma() + 2) + 1 + (distance > FAR ? 1 : 0);
    if (distance < 1 || distance > at || at + run > length) throw Error('Invalid compressed range');
    for (let i = 0; i < run; i++, at++) out[at] = out[at - distance];
  }
  if (at !== length || position !== end) throw Error('Incorrect section size');
  return out;
}

function gammaBits(x) {
  return (31 - Math.clz32(x)) * 2;
}

// Resolve the shortest path using the same depth and early-exit threshold as
// patchkit. Hash collisions never count toward the 24 matching predecessors.
function plan(data, report) {
  const n = data.length;
  const bytes = new DataView(data.buffer, data.byteOffset, n);
  const previous = new Uint32Array(n + 1);
  const last = new Uint32Array(n + 1);
  const cost = new Uint32Array(n + 1).fill(0xffffffff);
  cost[0] = 0;
  last[0] = 1;

  // Chained indices are position + 1. Three-byte matches cannot extend
  // further back than FAR, so a 4096-entry ring covers all their links.
  const head4 = new Uint32Array(1 << 20),
    head3 = new Uint32Array(1 << 16);
  const link4 = new Uint32Array(n),
    link3 = new Uint32Array(4096);
  const candidates = new Uint32Array(52);
  function insert(q) {
    if (q + 4 <= n) {
      const h = Math.imul(bytes.getUint32(q), 0x9e3779b1) >>> 12;
      link4[q] = head4[h];
      head4[h] = q + 1;
    }
    if (q + 3 <= n) {
      const h = Math.imul((bytes.getUint16(q) << 8) | data[q + 2], 0x9e3779b1) >>> 16;
      link3[q & 4095] = head3[h];
      head3[h] = q + 1;
    }
  }
  let i = 0;
  function match(p, m, cap) {
    while (m < cap && data[p + m] === data[i + m]) m++;
    return m;
  }
  function edge(off, count, header, far) {
    const field = count - 1 - far;
    const value = header + 2 + (field > 3 ? gammaBits(field - 2) : 0);
    const j = i + count;
    if (value < cost[j]) {
      cost[j] = value;
      last[j] = off;
      previous[j] = i;
    }
  }
  // Sparse updates keep the UI moving during the longest packing pass.
  let threshold = 0;
  while (i < n) {
    if (report && i >= threshold) {
      report(i / n);
      threshold = i + 65536;
    }
    const prior = last[i],
      start = cost[i],
      cap = Math.min(n - i, 1 << 20);
    if (start + 9 < cost[i + 1]) {
      cost[i + 1] = start + 9;
      last[i + 1] = prior;
      previous[i + 1] = i;
    }
    let best = 0,
      used = 0;
    if (prior <= i) {
      const m = match(i - prior, 0, cap);
      if (m >= 2) {
        candidates[used++] = prior;
        candidates[used++] = best = m;
      }
    }
    if (cap >= 4) {
      const key = bytes.getUint32(i);
      let p = head4[Math.imul(key, 0x9e3779b1) >>> 12] - 1,
        walked = 0;
      for (; p >= 0 && walked < 24; p = link4[p] - 1) {
        if (bytes.getUint32(p) !== key) continue;
        walked++;
        if (i - p === prior) continue;
        const m = match(p, 4, cap);
        if (m > best) {
          candidates[used++] = i - p;
          candidates[used++] = best = m;
          if (best >= 96) break;
        }
      }
    }
    if (best < 3 && cap >= 3) {
      const key = (bytes.getUint16(i) << 8) | data[i + 2];
      let p = head3[Math.imul(key, 0x9e3779b1) >>> 16] - 1;
      for (; p >= 0 && i - p <= FAR; p = link3[p & 4095] - 1) {
        if (((bytes.getUint16(p) << 8) | data[p + 2]) !== key) continue;
        if (i - p !== prior) {
          candidates[used++] = i - p;
          candidates[used++] = best = match(p, 3, cap);
        }
        break;
      }
    }
    for (let k = best >= 96 ? used - 2 : 0; k < used; k += 2) {
      const off = candidates[k],
        count = candidates[k + 1];
      const far = +(off > FAR);
      const header = start + (prior === off ? 3 : 9 + gammaBits((off + BIAS) >>> 8));
      if (count < 2 + far) continue;
      if (best < 96) {
        // Maximum useful length in each equal-cost gamma bucket.
        for (let m = 2 + far; m <= 6 + far && m < count; m++) edge(off, m, header, far);
        for (let m = 8; m + 2 + far < count; m *= 2) edge(off, m + 2 + far, header, far);
      }
      edge(off, count, header, far);
    }
    if (best >= 96) {
      for (let q = i; q < i + 24; q++) insert(q);
      for (let q = i + best - 8; q < i + best; q++) insert(q);
      i += best;
    } else {
      insert(i++);
    }
  }
  // Reuse the cost table for the forward path.
  for (let end = n; end; end = previous[end]) cost[previous[end]] = end;
  return { next: cost, last };
}

export function pack(data, report) {
  const { next, last } = plan(data, report);
  const buf = new Uint8Array(data.length * 2 + 32);
  let at = 8,
    tag = 0,
    left = 0,
    prev = 1;
  function bit(value) {
    if (!left) {
      tag = at++;
      left = 8;
    }
    buf[tag] |= (value & 1) << --left;
  }
  function gamma(v) {
    for (let shift = 30 - Math.clz32(v); shift >= 0; shift--) {
      bit(v >>> shift);
      bit(shift === 0);
    }
  }
  for (let i = 0; i < data.length; i = next[i]) {
    const end = next[i],
      off = last[end];
    if (end === i + 1) {
      bit(1);
      buf[at++] = data[i];
      continue;
    }
    bit(0);
    if (off === prev) gamma(2);
    else {
      gamma((off + BIAS) >>> 8);
      buf[at++] = (off + BIAS) & 255;
      prev = off;
    }
    const size = end - i - 1 - (off > FAR ? 1 : 0);
    if (size < 4) {
      bit(size >>> 1);
      bit(size);
    } else {
      bit(0);
      bit(0);
      gamma(size - 2);
    }
  }
  bit(0);
  gamma(END);
  buf[at++] = 255;
  let sum = 0;
  for (let i = 8; i < at; i++) sum = (sum + buf[i]) >>> 0;
  const view = new DataView(buf.buffer);
  view.setUint32(0, at - 8);
  view.setUint32(4, sum);
  return buf.subarray(0, at);
}
