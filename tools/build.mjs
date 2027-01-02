import { splash } from './splash.mjs';
import { execFileSync } from 'node:child_process';
import { readFileSync as read, writeFileSync as write, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { currentImage, priorImages } from '../src/usb/finish.mjs';
import { transport } from '../src/syx.mjs';
import { catalog, hash } from './edition.mjs';
import { prepare } from './recipe.mjs';
import { page } from './page.mjs';
import { zip } from '../src/archive.mjs';

const [root, ...args] = process.argv.slice(2);
const [dt, dn, reference, ...flags] = args;
const control = flags[0] === '--with-control';
if (control) flags.shift();
const editor = flags[0] === '--editor' ? flags[1] : undefined;
if (!reference || flags.length !== (editor ? 2 : 0)) {
  throw Error('Expected CORE_ROOT DT_SYX DN_SYX REFERENCE_DIR [--with-control] [--editor EDITOR_SYX]');
}
await import('../tests/usb-update.mjs');
await import('../tests/soundbanks.mjs');
await import('../tests/library.mjs');
// Check the in-memory package footprint too. The file omits zero-filled data.
const pkg = read(join(reference, 'system.dksp'));
const limit = Number(read(join(root, 'runtime/core/include/dkrt.h'), 'utf8')
  .match(/^#define DKRT_PACKAGE_BYTES (\d+)$/m)?.[1]);
const required = 32 + pkg.readUInt32BE(52) + Math.max(pkg.readUInt32BE(56), 4 * pkg.readUInt32BE(60));
if (!limit || required > limit) throw Error('System package exceeds its reserved memory.');
const main = Buffer.from(transport(read(join(reference, 'DigiDuo.syx')), 20, catalog.layout).main);
if (!main.includes(splash(root))) throw Error('Firmware splash does not match the release.');
const marker = main.indexOf('DKIMGID1');
if (marker < 0 || marker !== main.lastIndexOf('DKIMGID1') ||
    main.subarray(marker + 8, marker + 16).toString('hex') !== currentImage)
  throw Error('The USB installer does not identify the supplied firmware.');
const inputs = [dt, dn, reference];
const release = ['.nojekyll', 'index.html', 'LICENSE', 'NOTICE', 'source.zip'];
const files = [
  'LICENSE',
  'NOTICE',
  'README.md',
  'BUILD.md',
  ...[
    'archive',
    'banks',
    'client',
    'presets', 'native-sounds',
    'picker',
    'merge',
    'parts',
    'studio',
    'flight',
    'codec',
    'display',
    'engine',
    'graphics',
    'layout',
    'syx',
    'worker',
  ].map((n) => 'src/' + n + '.mjs'),
  ...['setup.html','soundbanks.mjs','library.mjs','prestage.mjs','setup.mjs','connection.mjs','finish.mjs','browser.mjs','install.mjs','restore.mjs','os.mjs','restart.mjs','site.mjs'].map(n => 'src/usb/' + n),
  'tests/usb-update.mjs',
  'tests/presets.mjs', 'tests/native-sounds.mjs', 'tests/library.mjs', 'tests/soundbanks.mjs',
  'tests/arp.c', 'tests/chord.c', 'tests/chord-live.c', 'tests/keyboard.c',
  'tools/register-image.mjs',
  'tools/setup.mjs',
  'tools/maintenance.json',
  'tools/maintenance.mjs',
  'tools/maintenance.py',
  'src/guide.txt',
  'src/editor.txt',
  'src/oled.rs',
  'src/page.html',
  'src/features.html',
  'src/images/DigiDuo.svg',
  'src/images/DT2.svg',
  'src/images/DN2.svg',
  'src/palette.css',
  'src/theme.css',
  'tools/catalog.json',
  'tools/sample.oled',
  'tools/splash.mjs',
  'tools/routes.json',
  'tools/wasm.sh',
  'tools/source.py',
  'tools/vendor-files.txt',
  'tools/firmware.sh',
  'tools/panels.mjs',
  'tools/oled-art.mjs',
  'tools/release-menu.mjs',
  ...['build', 'delta', 'edition', 'page', 'recipe'].map((n) => 'tools/' + n + '.mjs'),
];
execFileSync('sh', ['tools/wasm.sh', root, '.work/core'], { stdio: 'inherit' });
const engine = read('.work/core/oled.wasm');
execFileSync('python3', ['tools/source.py', root, ...files], { stdio: 'inherit' });
const source = read('.work/source.zip');
const base = [
  { name: 'LICENSE', data: read('LICENSE') },
  { name: 'NOTICE', data: read('NOTICE') },
  { name: 'source.zip', data: source },
];

mkdirSync('dist', { recursive: true });
const variants = [{ id: 'neutral', folder: 'docs', output: 'digiduo-pages.zip' }];
if (control) variants.push({ id: 'control', folder: 'dist/reference-only', exact: true });
if (editor)
  variants.push({
    id: 'editor',
    folder: 'dist/editor-preview',
    output: 'editor-preview-pages.zip',
    preview: editor,
  });
for (const { id, folder, output, exact = false, preview } of variants) {
  const { manifest, packed, pin, archive } = await prepare(inputs, engine, exact, preview);
  const html = page(manifest, packed, pin, exact);
  for (const id of [currentImage, ...priorImages])
    if (!html.includes(id)) throw Error('Missing firmware ID in USB builder: ' + id);
  mkdirSync(folder, { recursive: true });
  const entries = [
    { name: '.nojekyll', data: Buffer.alloc(0) },
    { name: 'index.html', data: Buffer.from(html) },
    ...base,
  ];
  const unexpected = readdirSync(folder).filter((name) => !release.includes(name));
  if (unexpected.length) throw Error('Unexpected files in ' + folder + '. Use an empty output directory.');
  for (const entry of entries) write(join(folder, entry.name), entry.data);
  if (output) write(join('dist', output), zip(entries));
  write('.work/' + id + '.zip', archive);
  console.log(id, folder + '/index.html', hash(html), html.length, 'characters');
  console.log('Verified 12/12 files. Firmware', manifest.files[0].sha256, 'ZIP', pin.archive);
}
