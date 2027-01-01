// Draw the panel displays on a 128 x 64 grid. Fixed-width strokes keep the
// tempo and icons independent of browser text metrics and installed fonts.
const glyphs = {
  A: '75755',
  B: '65656',
  C: '34443',
  D: '65556',
  E: '74747',
  F: '74744',
  G: '34553',
  H: '55755',
  I: '72227',
  K: '55655',
  L: '44447',
  M: '57555',
  N: '65555',
  O: '75557',
  P: '75744',
  R: '75655',
  S: '34616',
  T: '72222',
  U: '55557',
  V: '55552',
  X: '55255',
  Y: '55222',
  Z: '71247',
  0: '75557',
  1: '26227',
  2: '71247',
  4: '55711',
  '-': '00700',
};

export function oled(synth) {
  const rows = Array.from({ length: 64 }, () => new Uint8Array(128));
  function fill(x, y, w = 1, h = 1, on = 1) {
    for (let j = y; j < y + h; j++) rows[j].fill(on, x, x + w);
  }
  function box(x, y, w, h, solid = false) {
    fill(x + 1, y, w - 2, h);
    fill(x, y + 1, w, h - 2);
    if (!solid) fill(x + 1, y + 1, w - 2, h - 2, 0);
  }
  function digit(x, y, bits, on = 1, scale = 1) {
    for (let j = 0; j < bits.length; j++)
      for (let i = 0; i < 3; i++)
        if (Number(bits[j]) & (4 >> i)) fill(x + i * scale, y + j * scale, scale, scale, on);
  }
  function label(x, y, text, on = 1, scale = 1) {
    for (const ch of text) {
      digit(x, y, glyphs[ch], on, scale);
      x += 4 * scale;
    }
  }
  function rule(x, y, h) {
    for (let i = 0; i < h; i += 2) fill(x, y + i);
  }
  // Header from left to right: pattern, project, menu, metronome, tempo.
  box(0, 0, 15, 10, true);
  digit(2, 2, '255755', 0);
  digit(6, 2, '255552', 0);
  digit(10, 2, '262227', 0);
  label(18, 0, 'UNTITLED', 1, 2);
  box(83, 0, 45, 10, true);
  for (const y of [3, 5, 7]) fill(85, y, 7, 1, 0);
  const metronome = ['001101', '010010', '010010', '100101', '100001', '111111'];
  metronome.forEach((row, y) =>
    [...row].forEach((v, x) => {
      if (v === '1') fill(100 + x, 2 + y, 1, 1, 0);
    }),
  );
  digit(108, 2, '262227', 0);
  digit(112, 2, '251247', 0);
  digit(116, 2, '255552', 0);
  fill(120, 7, 1, 1, 0);
  digit(122, 2, '255552', 0);

  box(0, 13, 15, 24);
  const track = synth ? ['346116', '555222', '655555'] : ['346116', '575555', '757444'];
  track.forEach((bits, i) => digit(2 + 4 * i, 15, bits));
  fill(7, 24, 1, 9);
  fill(6, 25);
  fill(5, 26);
  fill(5, 32, 5);
  box(4, 40, 7, 17);
  fill(6, 45, 3, 10);
  for (let y = 40; y <= 56; y += 4) {
    fill(0, y, 2);
    fill(13, y, 2);
  }
  label(1, 59, 'LEV');

  if (synth) {
    // FM Tone, algorithm 1. The two B operators share the B ratio control.
    for (const [x, y, ch] of [
      [32, 15, 'B'],
      [32, 27, 'B'],
      [20, 27, 'A'],
      [20, 41, 'C'],
    ]) {
      box(x, y, 9, 9);
      digit(x + 3, y + 2, ch === 'C' ? '25452' : ch === 'A' ? '25755' : glyphs.B);
    }
    fill(18, 25, 7);
    fill(18, 26, 1, 6);
    fill(19, 31);
    fill(24, 26);
    fill(36, 24, 1, 3);
    fill(24, 36, 1, 5);
    fill(36, 36, 1, 3);
    fill(24, 38, 13);
    rule(36, 39, 19);
    rule(24, 51, 7);
    label(22, 59, 'X');
    label(34, 59, 'Y');
    box(46, 13, 17, 17);
    fill(53, 16, 3, 10);
    fill(52, 17);
    fill(50, 18, 3);
    fill(50, 26, 9);
    label(46, 32, 'ALGO');
    fill(67, 34, 15);
    label(85, 32, 'RATIO');
    fill(107, 34, 15);
    for (const [i, ch] of [...'CAB'].entries()) {
      const x = 66 + i * 20;
      box(x, 13, 17, 17);
      fill(x + 5, 13, 7, 1, 0);
      digit(x + 7, 11, ch === 'A' ? '25755' : ch === 'C' ? '25452' : glyphs.B);
      for (const y of i === 2 ? [17, 23] : [19]) {
        digit(x + 2, y, glyphs[1]);
        fill(x + 6, y + 4);
        label(x + 8, y, '00');
      }
    }
    box(46, 40, 17, 17);
    box(66, 40, 17, 17);
    const wave = [48, 45, 43, 42, 43, 45, 48, 51, 53, 54, 53, 51, 48];
    wave.forEach((y, i) =>
      fill(48 + i, Math.min(y, wave[i + 1] ?? y), 1, Math.max(1, Math.abs(y - (wave[i + 1] ?? y)))),
    );
    for (const y of [46, 48, 50]) fill(68, y, 13);
    for (let i = 0; i < 8; i++)
      for (const sign of [-1, 1]) {
        fill(94 + sign * (8 - i), 48 - i);
        fill(94 + sign * (8 - i), 48 + i);
      }
    fill(93, 40, 3);
    fill(93, 56, 3);
    for (let i = 0; i < 5; i++) {
      fill(106 + i, 42 + i);
      fill(110 - i, 42 + i);
      if (i < 3) {
        fill(118 + i, 42 + i);
        fill(122 - i, 42 + i);
      }
    }
    fill(120, 44, 1, 3);
    box(106, 49, 17, 5);
    fill(107, 50, 8, 3);
    fill(114, 48, 1, 7);
    ['HARM', 'DTUN', 'FDBK', 'MIX'].forEach((t, i) => label(46 + i * 20 + (i === 3 ? 3 : 0), 59, t));
    fill(125, 25, 3, 3);
    for (const y of [33, 40, 47]) fill(126, y);
  } else {
    // Digitakt II sample view with a stereo transient and start/end markers.
    box(23, 14, 21, 8);
    label(28, 16, '-24');
    fill(51, 15, 1, 6);
    fill(51, 17, 15);
    fill(67, 15, 1, 6);
    for (let i = 0; i < 3; i++) {
      fill(63 + i, 15 + i);
      fill(63 + i, 19 - i);
    }
    for (let x = 78; x < 94; x += 2) {
      fill(x, 13);
      fill(x, 21);
    }
    rule(77, 14, 7);
    rule(93, 14, 7);
    box(101, 13, 21, 9);
    fill(102, 14, 6, 7);
    label(103, 15, 'A', 0);
    label(111, 15, '01');
    rule(25, 25, 30);
    rule(121, 25, 30);
    for (const y of [33, 46]) {
      fill(25, y, 97);
      for (let i = 0; i < 90; i++) {
        const n = Math.round(
          Math.exp(-i / 10) * (2 + 4 * Math.abs(Math.sin(i * 1.6 + y))) +
            1.8 * Math.exp(-i / 34) * Math.abs(Math.sin(i * 3.7 + y)),
        );
        if (n) fill(26 + i, y - n, 1, n * 2);
      }
    }
    label(25, 59, 'STRT');
    label(53, 59, 'LEN');
    label(76, 59, 'LOOP');
    box(102, 59, 17, 5);
    fill(104, 61, 9);
    fill(125, 38, 3, 3);
    fill(126, 32);
    fill(126, 46);
  }

  // Combine adjacent pixels into runs. No fonts or external images in the OLED.
  let d = '';
  rows.forEach((row, y) => {
    for (let x = 0; x < 128;) {
      if (!row[x]) {
        x++;
        continue;
      }
      const start = x;
      while (row[x]) x++;
      d += 'M' + start + ' ' + y + 'h' + (x - start) + 'v1H' + start + 'Z';
    }
  });
  return (
    '<path transform="translate(153 118) scale(1.625)" fill="' +
    (synth ? '#f7f5ff' : '#cce8ff') +
    '" d="' +
    d +
    '"/>'
  );
}
