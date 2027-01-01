// The release and the private control share one pinned firmware image.
// No local namespace, path or author information is compiled into the release.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';

export const hash = (data) => createHash('sha256').update(data).digest('hex');
export const catalog = JSON.parse(readFileSync(new URL('catalog.json', import.meta.url)));
export const routes = JSON.parse(readFileSync(new URL('routes.json', import.meta.url)));

export function checked(file, record) {
  const data = readFileSync(file);
  if (data.length !== record.size || hash(data) !== record.sha256) {
    throw Error('Unexpected reference bytes for ' + record.name);
  }
  return data;
}

// patchkit/register.rs. The low 24 bits of the FNV-1a machine identifier
// occupy the high three bytes of both registration words. The last byte
// belongs to the record, and is zero for these five single-machine modules.
function machineKey(id) {
  let key = 2166136261;
  for (const b of Buffer.from(id)) key = Math.imul(key ^ b, 16777619);
  const out = Buffer.alloc(4);
  out.writeInt32BE(key << 8);
  return out;
}

function positions(data, pattern) {
  const result = [];
  for (let i = data.indexOf(pattern); i >= 0; i = data.indexOf(pattern, i + 1)) result.push(i);
  return result;
}

// Verify a private input by comparing its normalized bytes with the
// independent packer output. Only public module digests belong in the
// catalogue. A local control retains the original bytes for comparison.
export function namespace(bytes, name, original) {
  const data = Buffer.from(bytes);
  if (data.subarray(0, 4).toString() !== 'DKMF' || data.readUInt32BE(8) !== data.length) {
    throw Error('Bad module header');
  }
  const saved = data.subarray(16, 48).toString('hex');
  data.fill(0, 16, 48);
  if (hash(data) !== saved) throw Error('Invalid module checksum');
  const id = original + '/' + name;
  const ids = positions(data, id);
  if (ids.length !== 2 || ids[0] !== 64) throw Error('Unexpected module identifiers');
  for (const at of ids) data.write('tkt', at);
  const bank = { 'fm-drum': 'FM-DRUM-TRANSIENTS', wavetone: 'DN2-OSCILLATORS', swarmer: 'DN2-OSCILLATORS' }[
    name
  ];
  if (bank) {
    const paths = positions(data, original.toUpperCase() + '/' + bank + '\0');
    if (paths.length !== 1 || paths[0] < 160) throw Error('Missing sample path');
    data.write('TKT', paths[0]);
  }
  const suffix = '/' + name + ':' + name.replace('-', '_');
  const keys = positions(data, machineKey(original + suffix));
  const dsp = bytes.readUInt32BE(152),
    end = dsp + bytes.readUInt32BE(156);
  if (keys.length !== 2 || keys[0] >= dsp || keys[1] < dsp || keys[1] + 4 > end)
    throw Error('Bad registration words');
  for (const at of keys) data.set(machineKey('tkt' + suffix), at);
  if (data.toString('latin1').toLowerCase().includes(original)) throw Error('Unexpected namespace reference');
  data.write(hash(data), 16, 'hex');
  return data;
}

export function reference(folder, exact, editor) {
  if (editor) {
    if (exact || !editor.endsWith('.syx')) throw Error('The editor preview requires its own SysEx file');
    // Both images use the same system package. Refuse a mixed build.
    checked(
      editor.slice(0, -4) + '.dksp',
      catalog.files.find((r) => r.name === 'system.dksp'),
    );
  }
  const sampleModule = catalog.files.find((r) => r.name.endsWith('fm-drum.dkm'));
  const original = readFileSync(join(folder, sampleModule.name)).toString('latin1', 64, 67);
  if (!/^[a-z]{3}$/.test(original)) throw Error('Unexpected reference namespace');
  return catalog.files.map((record) => {
    const path = record.name.replace(/^banks\//, original.toUpperCase() + '/');
    let data;
    if (path.endsWith('.dkm')) {
      const raw = readFileSync(join(folder, path));
      if (raw.length !== record.size) throw Error('Unexpected module length');
      const normalized = original === 'tkt' ? raw : namespace(raw, path.slice(8, -4), original);
      if (hash(normalized) !== record.sha256) throw Error('Module differs from independent pack');
      data = exact ? raw : normalized;
    } else if (editor && path === 'DigiDuo.syx') {
      data = checked(editor, { ...catalog.editor, name: 'editor firmware' });
    } else if (editor && path === 'services/machines.dks') {
      // The stereo onset fix lives in the machine service, outside the SysEx.
      data = checked(join(dirname(editor), path), catalog.editor.service);
    } else {
      data = checked(join(folder, path), record);
    }
    const name = exact ? path : record.name.replace(/^banks\//, 'TKT/');
    return { name, size: data.length, sha256: hash(data), data };
  });
}
