import { readFileSync } from 'node:fs';
import { setup } from './setup.mjs';
import { gzipSync } from 'node:zlib';
import { compile } from './delta.mjs';
import { catalog, hash } from './edition.mjs';
import { transport } from '../src/syx.mjs';
import { build, presetBank, openRecipe } from '../src/engine.mjs';

export async function prepare(paths, core, exact, editor) {
  const { manifest, literals, stats, files } = compile(paths, exact, editor);
  const guide = readFileSync('src/guide.txt', 'utf8')
    .replace('@VOICES@', catalog.current ? 'Use LEFT and RIGHT on the VOICES row to adjust reservations.\n' : '')
    .replace('@SPEED@', catalog.current ? 'Press G to switch between continuous speed and bars. Turn clockwise for longer durations.' : 'Hold FUNC and turn G to choose a length in bars.')
    .replaceAll('@BANK@', files.at(-1).name.split('/')[0])
    .replace('@FIRMWARE@', files[0].sha256)
    .replace('@EDITOR@', editor ? readFileSync('src/editor.txt', 'utf8') + '\n' : '');
  manifest.soundHash = hash(presetBank(transport(readFileSync(paths[0]), 20).main,
    transport(readFileSync(paths[1]), 21).main));
  manifest.notes = {
    setup: exact || editor ? null : setup(files, manifest.soundHash),
    'README.txt': guide,
    LICENSE: readFileSync('LICENSE', 'utf8'),
    NOTICE: readFileSync('NOTICE', 'utf8'),
  };
  const json = Buffer.from(JSON.stringify(manifest));
  const header = Buffer.alloc(8);
  header.writeUInt32BE(json.length, 0);
  header.writeUInt32BE(literals.length, 4);
  if (WebAssembly.Module.imports(new WebAssembly.Module(core)).length)
    throw Error('Unexpected emulator imports');
  const body = Buffer.concat([header, json, literals, core]);
  const packed = gzipSync(body, { level: 9 });
  const pin = { size: body.length, digest: hash(packed) };
  const recipe = await openRecipe(packed, pin);
  const output = await build(
    paths.slice(0, 2).map((path) => readFileSync(path)),
    recipe,
  );
  for (const [i, f] of files.entries()) {
    if (f.name !== output.files[i].name || !f.data.equals(output.files[i].data))
      throw Error('Byte mismatch in ' + f.name);
  }
  pin.archive = output.digest;
  return { manifest, packed, pin, stats, archive: output.archive };
}
