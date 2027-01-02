import { openSession } from './connection.mjs';
import { components, finish } from './finish.mjs';
import { zip } from '../archive.mjs';

import { verifiedLibrary } from './library.mjs';
const el = selector => document.querySelector(selector);
const button = el('#start'), status = el('#status'), bar = el('progress');
const decode = value => Uint8Array.from(atob(value), c => c.charCodeAt(0));
let busy = false;
window.addEventListener('beforeunload', e => {
  if (busy) { e.preventDefault(); e.returnValue = ''; }
});

async function review(files) {
  const dialog = el('dialog'), link = el('#backup'), replace = el('[value=replace]');
  const url = URL.createObjectURL(new Blob([zip(files)], {type:'application/zip'}));
  try {
    link.href = url;
    replace.disabled = true;
    link.onclick = () => { replace.disabled = false; };
    el('#changes').textContent = 'Save and check your backup before replacing ' + files.map(f => f.name).join(', ') + '.';
    dialog.returnValue = 'cancel';
    dialog.showModal();
    await new Promise(resolve => dialog.addEventListener('close', resolve, {once:true}));
    return dialog.returnValue === 'replace' && !replace.disabled;
  } finally { URL.revokeObjectURL(url); }
}

function progress(label, n, total) {
  status.textContent = label + '. Keep power and USB connected. Leave this page open.';
  if (total) { bar.max = total; bar.value = n; }
  bar.hidden = !total;
}
button.onclick = async () => {
  if (busy) return;
  busy = button.disabled = true;
  status.classList.remove('error-text');
  bar.hidden = false;
  let connection;
  try {
    progress('Connecting');
    connection = await openSession();
    const payload = JSON.parse(el('#payload').textContent);
    const files = payload.data.map((value,i) => ({name:PINS[i].name, data:decode(value)}));
    const plan = await components(files, PINS, decode(SAMPLE_WASM));
    plan.sounds = await verifiedLibrary(decode(payload.sounds), SOUND_HASH);
    const loaded = await finish(connection.session, plan, progress, review);
    status.textContent = loaded ? 'Setup complete. Both sample banks verified and all five machines active.' : 'Cancelled before writing files.';
    button.hidden = Boolean(loaded);
  } catch (e) {
    status.classList.add('error-text');
    status.textContent = 'Setup not confirmed. ' + e.message + ' Once the Digitakt II is ready, run setup again.';
    button.textContent = 'Check and resume';
  } finally {
    bar.hidden = true;
    busy = button.disabled = false;
    if (connection) await connection.transport.close().catch(() => {});
  }
};
if (!navigator.requestMIDIAccess) {
  button.disabled = true;
  status.textContent = 'Open this file in desktop Chrome to use Web MIDI.';
}
