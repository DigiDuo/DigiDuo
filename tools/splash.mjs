// The About menu supplies the release number. Preserve the animation and
// redraw the caption as the two instruments finish merging.
import {readFileSync as read, writeFileSync as write} from 'node:fs';
import {join} from 'node:path';

const digits = ['3e5149453e','00427f4000','4261514946','2141454b31','1814127f10',
  '2745454539','3c4a494930','0171090503','3649494936','064949291e'];

function caption(version) {
  // Original 5x7 DigiDuo lettering, then a lowercase v and the full version.
  const name = '7f4141221c0000447d4000000c52524a3c0000447d4000007f4141221c003c4040207c003844444438';
  const text = [...version].map(c => c === '.' ? '6060' : digits[c]).join('00');
  const columns = Buffer.from(name + '00000000001c2040201c00' + text, 'hex');
  if (columns.length > 128) throw Error('Version too wide for the OLED');
  return columns;
}

// Each tag encodes 1..128 bytes. Bit 7 selects a repeated byte.
function pack(frame) {
  const out = [];
  let start = 0;
  function literals(end) {
    while (start < end) {
      const n = Math.min(128, end - start);
      out.push(n - 1, ...frame.subarray(start, start + n));
      start += n;
    }
  }
  for (let i = 0; i < frame.length;) {
    let n = 1;
    while (n < 128 && frame[i+n] === frame[i]) n++;
    if (n >= 3) {
      literals(i);
      out.push(127 + n, frame[i]);
      start = i + n;
    }
    i += n;
  }
  literals(frame.length);
  return out;
}

export function splash(root, generate = false) {
  const menu = read(join(root, 'runtime/apps/digikit-menu/src/menu.c'), 'utf8');
  const version = menu.match(/"DIGIDUO v(\d+\.\d+\.\d+)"/)?.[1];
  if (!version || !read('src/guide.txt', 'utf8').startsWith('DigiDuo v' + version + ' |'))
    throw Error('About menu and installer versions must match');
  const columns = caption(version);
  const left = Math.floor((128 - columns.length) / 2);
  const oled = read('tools/sample.oled');
  if (oled.length !== 117 * 1024) throw Error('Unexpected intro duration');
  for (let tick = 82; tick < 117; tick++) {
    for (let x = 0; x < 128; x++) {
      // Each OLED column is big-endian. Replace only its seven caption bits.
      const at = tick * 1024 + x * 8 + 6;
      const bits = (columns[x - left] ?? 0) << 4;
      oled.writeUInt16BE((oled.readUInt16BE(at) & ~0x7f0) | bits, at);
    }
  }
  const offsets = [], art = [];
  for (let i = 0; i <= 36; i++) {
    const tick = i ? 14 + 2 * i : 0;
    offsets.push(art.length);
    art.push(...pack(oled.subarray(tick * 1024, (tick + 1) * 1024)));
  }
  const file = join(root, 'runtime/platform/introblank/src/introblank.c');
  const source = read(file, 'utf8');
  const updated = source.replace(/offsets\[\] = \{[\d,]+\}/, 'offsets[] = {' + offsets + '}')
    .replace(/art\[\] = \{[\d,]+\}/, 'art[] = {' + art + '}');
  if (!updated.includes('offsets[] = {' + offsets + '}') || !updated.includes('art[] = {' + art + '}'))
    throw Error('Unexpected intro table format');
  if (generate) {
    write('tools/sample.oled', oled);
    if (updated !== source) write(file, updated);
  } else if (updated !== source || !oled.equals(read('tools/sample.oled'))) {
    throw Error('Stale startup version. Run sh tools/firmware.sh');
  }
  return Buffer.from(art);
}
