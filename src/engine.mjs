// This path runs unchanged in the test runner and in a disposable browser
// worker. The worker only accepts the two pinned stock releases.
import { identify, inflate, sha256, zip } from './archive.mjs';
import { transport, assemble } from './syx.mjs';
import { nativeSounds } from './native-sounds.mjs';
import { graphics } from './graphics.mjs';
import { wav, oscillators, transients } from './banks.mjs';

function span(data, start, n) {
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(n) ||
    start < 0 ||
    n < 1 ||
    start + n > data.length
  )
    throw Error('Invalid recipe span');
  return data.subarray(start, start + n);
}

export async function openRecipe(packed, pin) {
  if ((await sha256(packed)) !== pin.digest || pin.size > 2 ** 21) throw Error('Damaged builder');
  const data = await inflate(packed, 'gzip', pin.size);
  const header = new DataView(data.buffer);
  const metaSize = header.getUint32(0),
    literalSize = header.getUint32(4);
  const manifest = JSON.parse(new TextDecoder().decode(span(data, 8, metaSize)));
  if (
    manifest.version !== 2 ||
    manifest.raw !== literalSize ||
    manifest.parts.length !== 11 ||
    manifest.layout.length !== 3 ||
    !manifest.layout.every((n) => Number.isInteger(n) && n > 0 && n <= 4000000) ||
    manifest.files.length !== 12
  )
    throw Error('Wrong recipe version');
  return {
    manifest,
    literals: span(data, 8 + metaSize, literalSize),
    wasm: data.subarray(8 + metaSize + literalSize),
  };
}

// Layers in order: original ranges, regenerated OLED tables, relocation
// edits and new code. Referenced bytes are never taken from an upload path.
export function sections(recipe, sources, art) {
  const { manifest, literals } = recipe;
  let cursor = 32;
  const result = manifest.parts.map((part, i) => {
    const expected = i < 2 ? manifest.layout[i] : manifest.files[i - 1].size;
    if (part.size !== expected || !Number.isInteger(expected) || expected < 1 || expected > 4000000)
      throw Error('Bad part length');
    const out = new Uint8Array(expected);
    for (const [to, from, at, n] of part.copy) {
      span(out, to, n).set(span(sources[from], at, n));
    }
    if (part.machine !== undefined) {
      for (const [key, [at, n]] of Object.entries(part.widgets)) {
        const table = art[part.machine][key];
        if (table?.length !== n) throw Error('Incorrect widget size');
        span(out, at, n).set(table);
      }
    }
    for (const [to, n] of part.edits) {
      span(out, to, n).set(span(literals, cursor, n));
      cursor += n;
    }
    return out;
  });
  if (cursor !== literals.length) throw Error('Unconsumed recipe bytes');
  return result;
}

export async function verifyFiles(data, expected) {
  if (data.length !== expected.length) throw Error('Incomplete file set');
  return Promise.all(
    expected.map(async (file, i) => {
      const bytes = data[i];
      if (bytes.length !== file.size || (await sha256(bytes)) !== file.sha256)
        throw Error('Output verification failed');
      return { name: file.name, data: bytes, sha256: file.sha256 };
    }),
  );
}

export function presetBank(dt, dn) {
  const records = nativeSounds(dt, dn);
  if (records.length !== 427 || records.some(r => r.length !== 0x45a))
    throw Error('Incomplete preset bank');
  const bank = new Uint8Array(records.length * 0x45a);
  records.forEach((record, i) => bank.set(record, i * 0x45a));
  return bank;
}

export async function bundle(files, notes, sounds) {
  const entries = files.map(file => ({ ...file }));
  for (const name of ['README.txt', 'LICENSE', 'NOTICE']) {
    if (!notes[name]) throw Error('Incomplete documentation');
    const data = new TextEncoder().encode(notes[name]);
    entries.push({ name, data, sha256: await sha256(data) });
  }
  for (const entry of entries) {
    const path = entry.name.replace(/^modules\//, 'modules/machine/tkt-')
      .replace(/^system\.dksp$/, 'digikit/system.dksp');
    entry.name = path === 'DigiDuo.syx' ? 'DigiDuo Firmware v0.1.5.syx' : 'Components/' + path;
  }
  if (notes.setup) {
    // Only the verified +Drive payload goes into the offline setup page.
    function encode(data) {
      let binary = '';
      for (let i = 0; i < data.length; i += 8192)
        binary += String.fromCharCode(...data.subarray(i, i + 8192));
      return btoa(binary);
    }
    const payload = {data: files.slice(1).map(file => encode(file.data)), sounds: encode(sounds)};
    const html = new TextEncoder().encode(notes.setup.replace('@@DATA@@', JSON.stringify(payload)));
    entries.splice(1, 0, {name:'Finish DigiDuo Setup.html', data:html, sha256:await sha256(html)});
  }
  const sums = entries.map((f) => f.sha256 + '  ' + f.name + '\n').join('');
  entries.push({ name: 'Components/SHA256SUMS', data: new TextEncoder().encode(sums) });
  return zip(entries);
}

export async function build(inputs, recipe, progress = () => {}) {
  const { manifest, literals, wasm } = recipe;
  progress(3, 'Checking both original files');
  if (
    inputs.length !== 2 ||
    (await identify(inputs[0], manifest.inputs)) !== 0 ||
    (await identify(inputs[1], manifest.inputs)) !== 1
  )
    throw Error('Wrong input');
  progress(6, 'Reading the original firmware');
  const dt = transport(inputs[0], 20),
    dn = transport(inputs[1], 21);
  const art = await graphics(dn.main, wasm, (done) =>
    progress(9 + Math.floor((45 * done) / 2297), 'Rendering synth controls'),
  );
  progress(55, 'Rebuilding five machines');
  const [main, dsp, ...modules] = sections(recipe, [dt.main, dt.dsp, dn.main, dn.dsp], art);
  if ((await sha256(main)) !== manifest.main || (await sha256(dsp)) !== manifest.dsp)
    throw Error('Section verification failed');
  progress(57, 'Creating sample banks');
  const banks = [wav(oscillators(dn.dsp)), wav(transients(dn.dsp))];
  const firmware = assemble(
    inputs[0],
    dt,
    main,
    dsp,
    span(literals, 0, 32),
    (step, fraction) => {
      if (step === 'main') progress(60 + Math.floor(29 * fraction), 'Packing Digitakt II firmware');
      else progress(89, 'Packing the DSP section');
    },
    manifest.layout[2],
  );
  progress(94, 'Verifying all 12 files');
  const files = await verifyFiles([firmware, ...modules, ...banks], manifest.files);
  progress(96, 'Converting 427 Digitone II presets');
  const sounds = presetBank(dt.main, dn.main);
  if (await sha256(sounds) !== manifest.soundHash) throw Error('Preset verification failed');
  progress(98, 'Checking the finished ZIP');
  const archive = await bundle(files, manifest.notes, sounds);
  const digest = await sha256(archive);
  return { files, archive, digest, sounds };
}
