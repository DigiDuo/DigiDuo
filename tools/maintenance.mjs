// Recreate the sparse MAIN delta from a separately compiled, preflighted image.
import { readFileSync as read, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { transport, assemble } from '../src/syx.mjs';
import { hash, catalog } from './edition.mjs';
import { maintenanceHash } from '../src/usb/os.mjs';
const [source, target] = process.argv.slice(2).map((p) => read(p));
if (hash(source) !== catalog.inputs[0].sha256 || hash(target) !== maintenanceHash)
  throw Error('Unexpected image');
const stock = transport(source, 20),
  temp = transport(target, 20, [3358484, 321016]);
if (!target.equals(assemble(source, stock, temp.main, stock.dsp, temp.suffix, () => {}, temp.size)))
  throw Error('Changes outside MAIN');
const patch = temp.main.map((byte, i) => byte ^ (stock.main[i] ?? 0));
writeFileSync(
  'tools/maintenance.json',
  JSON.stringify(gzipSync(Buffer.concat([temp.suffix, patch]), { level: 9 }).toString('base64')) + '\n',
);
