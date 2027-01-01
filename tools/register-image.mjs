// Run only after reviewing and pinning the new release in tools/catalog.json.
import { readFileSync as read, writeFileSync as write } from 'node:fs';
import { catalog, checked } from './edition.mjs';
import { transport } from '../src/syx.mjs';
import { currentImage, priorImages } from '../src/usb/finish.mjs';
import { osHash } from '../src/usb/os.mjs';

const record = catalog.files[0];
const image = checked(process.argv[2], record);
const main = Buffer.from(transport(image, 20, catalog.layout).main);
const pos = main.indexOf('DKIMGID1');
if (pos < 0 || pos !== main.lastIndexOf('DKIMGID1') || pos + 16 > main.length)
  throw Error('Expected one firmware identity.');
const id = main.subarray(pos + 8, pos + 16).toString('hex');
if (priorImages.includes(id)) throw Error('Cannot promote an older build.');
if (currentImage === id && osHash !== record.sha256)
  throw Error('Changed firmware needs a new image ID.');
if (currentImage !== id) {
  const edits = [
    ['src/usb/finish.mjs', "currentImage = '" + currentImage + "'", "currentImage = '" + id + "'"],
    ['src/usb/finish.mjs', 'priorImages = [', "priorImages = ['" + currentImage + "', "],
    ['src/usb/os.mjs', osHash, record.sha256],
    ['tests/usb-update.mjs', 'const supported = [', "const supported = [\n  '" + id + "',"],
  ];
  const changes = new Map();
  for (const [file, before, after] of edits) {
    const s = changes.get(file) ?? read(file, 'utf8');
    if (s.split(before).length !== 2) throw Error('Check registration in ' + file);
    changes.set(file, s.replace(before, after));
  }
  for (const [file, text] of changes) write(file, text);
}
console.log('USB builder target', id);
