// Offline recipe compiler. Reads a frozen reference bundle and both stock
// images. Outputs only new code, relocation edits, and source range maps.
import { transport } from '../src/syx.mjs';
import { reference, routes, checked, catalog, hash } from './edition.mjs';

function sourceIndex(sources) {
  // Match at 8-byte boundaries. A 32-byte shared span contains at least one
  // such 24-byte anchor. Cover the explicit voice mappings separately.
  const buckets = new Int32Array(1 << 20);
  const links = sources.map((data) => new Int32Array(Math.ceil(data.length / 8)));
  function key(data, i) {
    const a = data[i] | (data[i + 1] << 8) | (data[i + 2] << 16) | (data[i + 3] << 24);
    const b = data[i + 12] | (data[i + 13] << 8) | (data[i + 14] << 16) | (data[i + 15] << 24);
    return (Math.imul(a, 0x5bd1e995) ^ Math.imul(b, 0x9e3779b1)) >>> 12;
  }
  sources.forEach((data, id) => {
    for (let i = 0; i + 24 <= data.length; i += 8) {
      const h = key(data, i);
      if (!h) continue;
      links[id][i / 8] = buckets[h];
      buckets[h] = (id << 24) | (i + 1);
    }
  });
  return (data, occupied, copy) => {
    for (let i = 0; i + 24 <= data.length; i++) {
      if (occupied[i] || occupied[i + 23]) continue;
      const k = key(data, i);
      for (let entry = buckets[k]; entry;) {
        const id = entry >>> 24;
        const at = (entry & 0xffffff) - 1;
        const source = sources[id];
        entry = links[id][at / 8];
        if (source[at + 7] !== data[i + 7] || source[at + 19] !== data[i + 19]) continue;
        let end = 0;
        while (i + end < data.length && !occupied[i + end] && source[at + end] === data[i + end]) end++;
        if (end < 24) continue;
        let left = 0;
        while (
          i > left &&
          at > left &&
          !occupied[i - left - 1] &&
          source[at - left - 1] === data[i - left - 1]
        )
          left++;
        copy(i - left, id, at - left, end + left);
        i += end - 1;
        break;
      }
    }
  };
}

export function compile(paths, exact, editor) {
  const [dt, dn] = catalog.inputs.map((r, i) => transport(checked(paths[i], r), 20 + i));
  const files = reference(paths[2], exact, editor);
  const layout = editor ? catalog.editor.layout : catalog.layout;
  const target = transport(files[0].data, 20, layout);
  if (target.size !== layout[2]) throw Error('Incorrect target layout');
  const [main, dsp] = [target.main, target.dsp];
  const sources = [dt.main, dt.dsp, dn.main, dn.dsp];
  const search = sourceIndex(sources);
  const parts = [],
    chunks = [],
    stats = [];
  chunks.push(target.suffix);
  function build(name, data, initial = -1) {
    const size = data.length;
    const occupied = new Uint8Array(size),
      before = new Uint8Array(size);
    const plan = { size, copy: [], edits: [] };
    let literal = 0,
      widget = 0;
    function copy(to, from, start, count) {
      if (to < 0 || to + count > size || start < 0 || start + count > sources[from].length)
        throw Error('Incorrect input span');
      before.set(sources[from].subarray(start, start + count), to);
      occupied.fill(1, to, to + count);
      plan.copy.push([to, from, start, count]);
    }
    if (initial !== -1) copy(0, initial, 0, sources[initial].length);
    if (routes[name]) {
      const r = routes[name];
      for (const [to, from, len] of r.ranges) copy(to, 3, from, len);
      plan.machine = r.machine;
      plan.widgets = r.widgets;
      for (const [to, len] of Object.values(r.widgets)) {
        if (to < 0 || to + len > size) throw Error('Incorrect display span');
        before.set(data.subarray(to, to + len), to);
        occupied.fill(1, to, to + len);
        widget += len;
      }
    }
    search(data, occupied, copy);
    for (let i = 0; i < size;) {
      if (data[i] === before[i]) {
        i++;
        continue;
      }
      const start = i++;
      let end = i;
      // Only coalesce through short zero padding, never through donor bytes.
      while (i < size && i - end < 8) {
        if (data[i] !== before[i]) end = i + 1;
        else if (occupied[i]) break;
        i++;
      }
      plan.edits.push([start, end - start]);
      literal += end - start;
      chunks.push(data.subarray(start, end));
    }
    parts.push(plan);
    stats.push({ name, size, literal, widget, spans: plan.copy.length });
  }
  build('MAIN', main, 0);
  build('DSP', dsp, 1);
  for (const file of files.slice(1, -2)) build(file.name, file.data);
  const literals = Buffer.concat(chunks);
  const manifest = {
    version: 2,
    editor: Boolean(editor),
    layout,
    inputs: catalog.inputs,
    files: files.map(({ data, ...file }) => file),
    main: hash(main),
    dsp: hash(dsp),
    parts,
    raw: literals.length,
  };
  return { manifest, literals, stats, files };
}
