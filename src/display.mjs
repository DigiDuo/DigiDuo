import { viewWords, images, layouts } from './layout.mjs';

// Each of the 128 OLED columns has two big-endian words, bottom band first.
// Within each word, the top pixel occupies bit zero.
export async function display(main, core) {
  const wasm = await WebAssembly.instantiate(core, {});
  const { memory, program, draw, field, parameters } = wasm.instance.exports;
  const rom = program(),
    knobs = parameters();
  new Uint8Array(memory.buffer, rom, main.length).set(main);
  // Mutable view state initialized during boot. All bitmap data stays in MAIN.
  const ram = new DataView(memory.buffer, rom, main.length);
  ram.setUint32(0x29f0dc - 1024, 1);
  ram.setUint32(0x29f0f4 - 1024, 0x3a05);
  ram.setUint32(0x2f75c4 - 1024, 0x402f);
  ram.setUint32(0x2f75c8 - 1024, 0x75ca0000);
  ram.setUint32(0x2f75d0 - 1024, 0x000a4015);
  for (const [base, ...words] of viewWords) {
    words.forEach((value, i) => field(base + i * 4, value));
  }
  for (const [addr, count, w, h, stride, base, end] of images) {
    for (let i = 0; i < count; i++) {
      const record = addr + i * 28;
      const values = [w, h, stride, end + i * w * stride * 4, base];
      values.forEach((v, j) => field(record + j * 4, v));
    }
  }
  const view = new DataView(main.buffer, main.byteOffset, main.byteLength);
  const rows = layouts.map((pages, machine) => {
    const table = [];
    pages.forEach((codes, p) => {
      const desc = [0x446516f8, 0x446518f8, 0x44651af8, 0x44651bf8][machine] + p * 44;
      field(desc + 32, 10);
      codes.forEach((code, k) => {
        if (!code) return;
        field(desc + 4 * k, code);
        const at = 0x1f83a4 - 0x400 + 60 * code;
        const word = (i) => view.getInt32(at + 4 * i);
        if (word(0) !== machine || word(1) < 25 || word(1) > 64) throw Error('Incorrect parameter row');
        table.push({ code, p, k, slot: word(1), min: word(2), max: word(3), def: word(4) });
      });
    });
    if (machine === 1) {
      // Two global Wavetone settings have no encoder on these pages.
      for (const code of [261, 262]) {
        const at = 0x1f83a4 - 0x400 + 60 * code;
        const def = view.getInt32(at + 16);
        table.push({ code, p: -1, k: -1, slot: view.getInt32(at + 4), min: def, max: def, def });
      }
    }
    return table;
  });
  function frame(machine, page, settings, digit = 255) {
    new Uint8Array(memory.buffer, knobs, 80).set(settings);
    const pos = draw(machine, page, digit);
    return new Uint8Array(memory.buffer, pos, 1024);
  }
  return { frame, rows };
}

export function settings(rows, page, step, kind) {
  const knobs = new Uint8Array(80);
  const view = new DataView(knobs.buffer);
  for (const { slot, p, k, code, min, max, def } of rows) {
    let value = def;
    if (kind === 'harm' && (slot === 27 || slot === 33)) value = 256;
    if (p === page) {
      value = code === 203 ? step : step * 256;
      if (kind === 'axis') {
        value = step * 256 + 128;
        if (p === 1 && (k === 1 || k === 6)) value = 0;
        if (p === 3 && k === 4) value = 0;
        if (code === 203) value = 38 * (step % 19);
      }
    }
    view.setUint16((slot - 25) * 2, Math.max(min, Math.min(max, value)));
  }
  return knobs;
}

export function* sweeps() {
  for (const [machine, pages] of layouts.entries()) {
    for (let page = 0; page < pages.length; page++) {
      yield [machine, page, 'base', 128];
      if (machine === 2 || (machine === 0 && page === 0)) yield [machine, page, 'axis', 128];
      if (machine === 1 && page === 0) yield [machine, page, 'harm', 121];
    }
  }
}
