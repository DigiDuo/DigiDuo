import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

import { osHash, stockHash } from '../src/usb/os.mjs';

export function setup(files, soundHash) {
  const tool = process.env.ESBUILD || 'esbuild';
  if (execFileSync(tool, ['--version'], {encoding:'utf8'}).trim() !== '0.28.2')
    throw Error('Use esbuild 0.28.2');
  const pins = files.slice(1).map(({name,sha256,data}) => ({name,sha256,size:data.length}));
  const wasm = readFileSync('.work/core/dksample.wasm').toString('base64');
  const code = execFileSync(tool, ['src/usb/setup.mjs','--bundle','--tsconfig-raw={}','--minify','--charset=ascii',
    '--define:SOUND_HASH=' + JSON.stringify(soundHash), '--define:PINS=' + JSON.stringify(pins), '--define:SAMPLE_WASM=' + JSON.stringify(wasm)],
    {encoding:'utf8'}).trim();
  const hash = createHash('sha256').update(code).digest('base64');
  return readFileSync('src/usb/setup.html','utf8').replace('@@HASH@@','sha256-' + hash)
    .replace('@@PALETTE@@', () => readFileSync('src/palette.css','utf8'))
    .replace('@@SCRIPT@@', () => code);
}

// Kept separate from the +Drive-only helper shipped in the downloadable ZIP.
export function siteUSB(manifest) {
  if (manifest.files[0].sha256 !== osHash || manifest.inputs[0].sha256 !== stockHash)
    throw Error('The USB installer does not match this firmware release');
  const wasm = readFileSync('.work/core/dksample.wasm').toString('base64');
  const code = execFileSync(process.env.ESBUILD || 'esbuild', [
    'src/usb/site.mjs','--bundle','--tsconfig-raw={}','--minify','--charset=ascii',
    '--define:SOUND_HASH=' + JSON.stringify(manifest.soundHash),
    '--define:PINS=' + JSON.stringify(manifest.files),
    '--define:STOCK_INPUT=' + JSON.stringify(manifest.inputs[0]),
    '--define:SAMPLE_WASM=' + JSON.stringify(wasm),
  ], {encoding:'utf8'}).trim();
  if (/<\/script/i.test(code)) throw Error('Unsafe embedded script');
  return code;
}
