import { readFileSync } from 'node:fs';
import { siteUSB } from './setup.mjs';
import { Script } from 'node:vm';
import { createHash } from 'node:crypto';
import { hash } from './edition.mjs';

const text = (name) => readFileSync('src/' + name, 'utf8');
const cspHash = (source) => "'sha256-" + createHash('sha256').update(source).digest('base64') + "'";
const models = ['Digitakt II', 'Digitone II'];
const systems = ['1.17', '1.12'];

function card(model, i) {
  const photo = readFileSync(i === 0 ? 'src/images/DT2.svg' : 'src/images/DN2.svg').toString('base64');
  const label = model + ' OS ' + systems[i];
  return `<article class="card" aria-label="${label}" id="slot-${i}">
    <div class="device"><img alt="${model} front panel" width="808" height="660" src="data:image/svg+xml;base64,${photo}"></div>
    <div class="identity">Load ${model} <span>OS ${systems[i]}</span></div>
    <input type="file" accept=".syx,.zip" aria-label="Original ${label}" hidden>
    <button type="button" class="pick" aria-label="Choose file for ${label}" aria-describedby="err-${i}" disabled>
      <svg class="icon" aria-hidden="true"><use href="#folder"/></svg>
      <span class="hint">Choose firmware</span>
    </button>
    <div class="valid" hidden>
      <span><svg class="icon" aria-hidden="true"><use href="#check"/></svg>OS ${systems[i]} verified</span>
      <button type="button" class="remove" aria-label="Remove ${model} firmware"><svg class="icon" aria-hidden="true"><use href="#cross"/></svg></button>
    </div>
    <p class="error-text" role="alert" id="err-${i}" hidden></p>
  </article>`;
}

// Browser modules have named exports and relative named imports only.
// Keep the code readable, validate syntax, and avoid module fetches from file:.
function script(names, constants) {
  const values = Object.entries(constants).map(([k, v]) => 'const ' + k + '=' + JSON.stringify(v) + ';');
  const modules = names.map((name) => {
    const source = text(name + '.mjs')
      .replace(/^import\s*\{[^}]+\}\s*from ['"]\.\/[a-z-]+\.mjs['"];\s*/gm, '')
      .replace(/^export /gm, '');
    return '// ' + name + '.mjs\n' + source;
  });
  const source = ['"use strict";', '(()=>{', ...values, ...modules, '})();'].join('\n');
  if (/<\/script/i.test(source)) throw Error('Invalid script text');
  new Script(source);
  return source;
}

export function page(manifest, packed, pin, exact) {
  const download = manifest.editor ? 'DigiDuo-editor.zip' : 'DigiDuo v0.1.5.zip';
  const worker = script(
    ['archive', 'codec', 'syx', 'banks', 'layout', 'display', 'graphics', 'presets', 'native-sounds', 'engine', 'worker'],
    { RELEASE: pin },
  );
  const client = script(['archive', 'codec', 'syx', 'presets', 'picker', 'parts', 'studio', 'flight', 'merge', 'client'], {
    INPUTS: manifest.inputs,
    MODELS: models,
    WORKER_HASH: hash(worker),
    ARCHIVE_HASH: pin.archive,
  });
  const usb = exact || manifest.editor ? '' : siteUSB(manifest);
  const style = text('palette.css') + text('theme.css');
  const csp = [
    "default-src 'none'",
    "connect-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    'img-src data:',
    'worker-src blob:',
    'script-src ' + cspHash(client) + ' ' + cspHash(usb) + " 'wasm-unsafe-eval'",
    'style-src ' + cspHash(style),
  ].join('; ');
  const digest = ({ name, sha256 }) => '<div class="digest">' + name + '<code>' + sha256 + '</code></div>';
  const legal = name => readFileSync(name, 'utf8').replaceAll('&', '&amp;').replaceAll('<', '&lt;');
  const values = {
    FAVICON: 'data:image/svg+xml;base64,' + readFileSync('src/images/DigiDuo.svg').toString('base64'),
    LICENCE: legal('LICENSE'),
    NOTICE: legal('NOTICE'),
    TITLE: manifest.editor ? ' · Chord editor preview' : '',
    EDITION: manifest.editor ? 'Chord editor preview' : 'Digitakt II',
    DOWNLOAD: download,
    FEATURES: text('features.html').trim(),
    EDITOR: manifest.editor
      ? '<h3>Chord editor preview</h3><p>In Grid Recording, hold an audio trig that has a note and press Keyboard. Release both. Tap a trig key to toggle its pitch, or hold Func and tap to select a note. Up and Down change octave. Page switches between the keyboard and the note list. Keyboard keeps your edits. No restores the original chord.</p>'
      : '',
    CSP: csp,
    STYLE: style,
    CARDS: models.map(card).join('\n'),
    PRIVATE: exact
      ? '<p class="notice">Private comparison copy. The module and sample names identify the original build. Do not distribute.</p>'
      : '',
    CLOSE:
      '<button class="close" aria-label="Close"><svg class="icon" aria-hidden="true"><use href="#cross"/></svg></button>',
    HASHES:
      '<h3>Originals</h3>' +
      manifest.inputs.map(digest).join('') +
      '<h3>Download</h3>' +
      digest({ name: download, sha256: pin.archive }) +
      '<h3>Contents</h3>' +
      manifest.files.map(digest).join(''),
    PACKED: packed.toString('base64'),
    WORKER: worker,
    CLIENT: client,
    USB: usb,
  };
  return text('page.html').replace(/@@([A-Z]+)@@/g, (_, key) => {
    if (!Object.hasOwn(values, key)) throw Error('Unexpected placeholder');
    return values[key];
  });
}
