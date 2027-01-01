// Rebuild the indexed OLED widgets from freshly rendered frames. The module
// format stores sorted column dictionaries and XORs them with the background.
// Derived from the digikit port's panel and osc_panel tools. See NOTICE.
import { display, settings, sweeps } from './display.mjs';
import { layouts } from './layout.mjs';

function columns(frame) {
  const view = new DataView(frame.buffer, frame.byteOffset, 1024);
  return Uint32Array.from({ length: 256 }, (_, index) => view.getUint32(index * 4));
}

function words(values) {
  const data = new Uint8Array(4 * values.length);
  const view = new DataView(data.buffer);
  values.forEach((v, i) => view.setUint32(4 * i, v));
  return data;
}

function bits(frame, x, y, height) {
  const lower = y < 32 ? frame[2 * x + 1] : frame[2 * x];
  let result = lower >>> (y % 32);
  if (y < 32 && y + height > 32) result |= frame[2 * x] << (32 - y);
  return result & (2 ** height - 1);
}

function clear(frame, x0, x1, y0, y1) {
  for (let x = x0; x < x1; x++) {
    for (let y = y0; y < y1; y++) frame[2 * x + (y < 32 ? 1 : 0)] &= ~(1 << (y % 32));
  }
}

function palette(list) {
  const sorted = [...new Set(list)].sort((a, b) => a - b);
  if (sorted.length > 256) throw Error('Too many display patterns');
  const indices = new Map(sorted.map((v, i) => [v, i]));
  return [words(sorted), Uint8Array.from(list, (v) => indices.get(v))];
}

function changes(frames, fixed, left, right, y, height) {
  const mask = (2 ** height - 1) << (y % 32);
  let low = right,
    high = left;
  const deltas = frames.map((frame) => {
    const row = [];
    for (let x = left; x < right; x++) {
      const k = x * 2 + (y < 32 ? 1 : 0);
      const d = ((frame[k] ^ fixed[k]) & mask) >>> 0;
      row.push(d);
      if (d) {
        low = Math.min(low, x);
        high = Math.max(high, x + 1);
      }
    }
    return row;
  });
  if (high <= low) throw Error('Missing control artwork');
  return deltas.map((row) => row.slice(low - left, high - left));
}

function compareRows(a, b) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

function fmTables(art, page, tone, { base, axis }, first) {
  const fixed = base[0].slice();
  function tile(name, frames, x0, x1, y, height) {
    const rows = changes(frames, fixed, x0, x1, y, height);
    const unique = Array.from(new Map(rows.map((row) => [row.join(), row])).values()).sort(compareRows);
    if (unique.length > 256) throw Error('Too many animation frames');
    const indices = new Map(unique.map((row, i) => [row.join(), i]));
    [art[name + '_bits'], art[name + '_cols']] = palette(unique.flat());
    art[name + '_map'] = Uint8Array.from(rows, (row) => indices.get(row.join()));
  }
  const edges = tone ? [45, 65, 85, 105, 124] : [17, 47, 73, 99, 124];
  function control(k, fine = false, limit = 128) {
    const frames = fine ? base.flatMap((frame, i) => [frame, axis[i]]) : base.slice(0, limit);
    tile('p' + page + 'k' + k, frames, edges[k % 4], edges[(k % 4) + 1], k < 4 ? 11 : 39, 20);
  }
  if (tone) {
    if (page === 0) {
      tile('routing_top', base.slice(0, 8), 17, 45, 11, 21);
      tile('routing_bottom', base.slice(0, 8), 17, 45, 32, 32);
      control(0, false, 8);
      control(1, false, 19);
      control(2, false, 36);
      tile(
        'ratio_b1',
        base.slice(0, 38).filter((_, i) => !(i % 2)),
        106,
        123,
        17,
        5,
      );
      tile('ratio_b2', axis.slice(0, 19), 106, 123, 23, 5);
      for (let k = 4; k < 8; k++) control(k, true);
    } else if (page === 1) {
      control(3);
    } else if (page === 2) {
      [128, 2, 2, 5].forEach((count, k) => control(k, false, count));
    } else {
      for (const x of [54, 74, 94, 114]) clear(fixed, x - 8, x + 9, 19, 24);
      for (const x of [74, 94, 114]) clear(fixed, x - 6, x + 7, 49, 54);
    }
  } else if (page === 0) {
    for (const k of [0, 1, 2, 3, 4, 6, 7]) control(k, k !== 0);
  } else if (page === 1) {
    for (const y of [20, 47]) clear(fixed, 24, 43, y, y + 5);
    control(3, true);
  } else if (page === 2) {
    for (let k = 0; k < 4; k++) control(k, true);
    control(6, false, 2);
    control(7, false, 2);
  } else {
    for (const k of [2, 3, 6, 7]) control(k, true);
    clear(fixed, 22, 71, 41, 56);
  }
  if (page === 1) {
    for (const y of [13, 40]) clear(fixed, tone ? 45 : 46, tone ? 105 : 99, y, y + 18);
  }
  if (tone && page) {
    for (let x = 17; x < 45; x++) {
      fixed[2 * x] = first[2 * x];
      fixed[2 * x + 1] = (fixed[2 * x + 1] & 2047) | (first[2 * x + 1] & ~2047);
    }
  }
  art['background' + page] = words(fixed.slice(34, 248));
}

// Detect the rectangular operator boxes in drawing order. Each algorithm
// routes the four operators differently. The masks express encoder focus.
function operators(art, frames) {
  const routing = [
    [8, 2, 4, 1, 2],
    [4, 1, 8, 2, 2],
    [2, 1, 8, 4, 1],
    [8, 4, 2, 1, 1],
    [8, 4, 1, 2, 1],
    [4, 1, 8, 2, 1],
    [4, 1, 8, 2, 1],
    [4, 1, 2, 8, 2],
  ];
  const positions = [],
    masks = [];
  for (const [algo, [c, a, b1, b2, feedback]] of routing.entries()) {
    const frame = frames[algo];
    for (let y = 12; y <= 56; y++)
      for (let x = 18; x <= 39; x++) {
        if (bits(frame, x - 1, y, 7) !== 127) continue;
        for (const w of [5, 7]) {
          if (x + w >= 45 || bits(frame, x + w, y, 7) !== 127) continue;
          let inside = true;
          for (let i = x; i < x + w; i++) {
            if (!bits(frame, i, y - 1, 1) || !bits(frame, i, y + 7, 1)) inside = false;
          }
          if (inside) positions.push(x, y, w);
        }
      }
    if (positions.length !== 12 * (algo + 1)) throw Error('Incorrect FM routing diagram');
    const b = b1 | b2;
    masks.push(
      0,
      c,
      a,
      b2,
      a | b1,
      a | b2,
      feedback,
      0,
      a,
      a,
      a,
      a,
      b,
      b,
      b,
      b1,
      a,
      a,
      a,
      15,
      b,
      b,
      b,
      0,
      c,
      a,
      b1,
      b2,
      0,
      0,
      0,
      0,
    );
  }
  art.op_positions = Uint8Array.from(positions);
  art.op_masks = Uint8Array.from(masks);
}

function oscillatorTables(art, page, wave, { base, harm }, rows) {
  const fixed = base[0].slice();
  if (wave && page === 2) {
    clear(fixed, 17, 103, 11, 32);
    clear(fixed, 22, 71, 41, 56);
  } else if (!wave) {
    clear(fixed, 74, 96, 11, 29);
    clear(fixed, 101, 123, 11, 29);
    const positions = [];
    for (const frame of base) {
      for (let x = 74; x < 96; x++) if (bits(frame, x, 11, 18)) positions.push(x);
    }
    if (positions.length !== 384) throw Error('Incorrect swarm spread');
    art.spread = Uint8Array.from(positions);
  }
  const edges = [17, 47, 73, 99, 124];
  for (const { p, k, max } of rows) {
    if (p !== page) continue;
    if ((wave && p === 2 && [0, 1, 2, 4, 5].includes(k)) || (!wave && [2, 3].includes(k))) continue;
    const left = wave && p === 2 && k === 3 ? 103 : edges[k % 4];
    const frames = base.slice(0, (max >> 8) + 1);
    if (wave && !p && (k === 1 || k === 5)) frames.push(...harm);
    const rows = changes(frames, fixed, left, edges[(k % 4) + 1], k < 4 ? 11 : 39, 20);
    const name = 'p' + p + 'k' + k;
    [art[name + 'b'], art[name + 'i']] = palette(rows.flat());
  }
  art['background' + page] = words(fixed.slice(34, 248));
}

export async function graphics(main, core, progress, capture) {
  const { frame, rows } = await display(main, core);
  const pages = layouts.map((group) => group.map(() => ({})));
  const tables = [{}, {}, {}, {}];
  let done = 0;
  for (const [m, p, kind, count] of sweeps()) {
    const frames = (pages[m][p][kind] = []);
    for (let i = 0; i < count; i++) {
      const raw = frame(m, p, settings(rows[m], p, i, kind));
      if (capture) capture(raw);
      frames.push(columns(raw));
    }
    progress((done += count));
  }
  pages.forEach((group, m) => group.forEach((bank, p) => titleStrip(main, bank.base[0], titles[m][p])));
  const digits = [],
    wide = [];
  for (let i = 0; i < 10; i++) {
    const small = pages[0][3].base[i];
    const big = columns(frame(2, 0, settings(rows[2], 0, 0, 'base'), i));
    for (let x = 73; x < 76; x++) digits.push(bits(small, x, 49, 5));
    for (let x = 83; x < 87; x++) wide.push(bits(big, x, 59, 5));
  }
  for (const m of [0, 2]) {
    tables[m].digits = Uint8Array.from(digits);
    pages[m].forEach((bank, p) => fmTables(tables[m], p, m === 0, bank, pages[m][0].base[0]));
  }
  operators(tables[0], pages[0][0].base);
  for (const m of [1, 2, 3]) tables[m].wide = Uint8Array.from(wide);
  for (const m of [1, 3]) {
    pages[m].forEach((bank, p) => oscillatorTables(tables[m], p, m === 1, bank, rows[m]));
  }
  return tables;
}

// The reference tool captured the title transition one frame before some
// pages settled. These otherwise unused top 11 rows are in the packed module.
// Use the same labels and look up every glyph in the supplied MAIN section.
const titles = [
  ['Amplitude', 'FM Tone (1/4)', 'FM Tone (2/4)', 'FM Tone (3/4)'],
  ['Amplitude', 'Amplitude', 'WaveTone (3/3)'],
  ['Amplitude', 'FM Drum (1/4)', 'FM Drum (2/4)', 'FM Drum (3/4)'],
  ['Swarmer'],
];
const glyphs = {
  A: [0x57, 4],
  D: [0x63, 4],
  F: [0x6b, 4],
  M: [0x86, 5],
  S: [0x9b, 4],
  T: [0x9f, 5],
  W: [0xad, 5],
  a: [0xc7, 4],
  d: [0xd3, 4],
  e: [0xd7, 4],
  i: [0x72, 1],
  l: [0xa4, 2],
  m: [0xed, 5],
  n: [0xf2, 4],
  o: [0xf6, 4],
  p: [0xfa, 4],
  r: [0x102, 4],
  t: [0x10a, 3],
  u: [0x10d, 4],
  v: [0x111, 5],
  w: [0x116, 5],
  '(': [9, 2],
  ')': [11, 2],
  '/': [0x18, 3],
  1: [0x1f, 3],
  2: [0x22, 4],
  3: [0x26, 4],
  4: [0x2a, 4],
};
function titleStrip(main, frame, text) {
  for (let x = 17; x < 124; x++) {
    frame[2 * x + 1] = (frame[2 * x + 1] & ~2047) | (x === 17 ? 510 : 1023);
  }
  let x = 19;
  for (const ch of text) {
    if (ch === ' ') {
      x += 4;
      continue;
    }
    const [offset, width] = glyphs[ch];
    for (let i = 0; i < width; i++, x++) frame[2 * x + 1] ^= main[0x290d00 + offset + i];
    x++;
  }
}
