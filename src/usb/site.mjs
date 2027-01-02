import { connect, images } from './browser.mjs';
import { selectedFile, zip } from '../archive.mjs';

const el = id => document.getElementById(id);
const panel = el('installer'), close = panel.querySelector('.close');
const action = el('usb-next'), alt = el('usb-alt'), link = el('backup');
const title = el('usb-title'), safety = el('usb-safety'), percent = el('usb-percent');
const info = el('usb-info'), status = el('usb-status'), meter = el('usb-progress');
const picker = el('stock-picker'), input = el('stock-file');
const restart = document.createElement('strong');
restart.id = 'usb-restart';
restart.textContent = 'Keep power and USB connected until DigiDuo is ready.';
const warning = 'Preparing your Digitakt II can take a few minutes.';
let timer;
let files, sounds, device, source, restoring, busy = false;
window.DigiDuoUSB = { setFiles(value, bank) { files = value; sounds = bank; } };

function lock(value) {
  busy = value;
  close.disabled = value;
  input.disabled = value;
  action.hidden = alt.hidden = value;
  safety.hidden = !value;
}
function button(node, text, fn) {
  node.hidden = false;
  node.textContent = text;
  node.disabled = false;
  node.onclick = fn;
}
function release() {
  const current = device;
  device = null;
  return current?.close().catch(() => {});
}
panel.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
panel.addEventListener('click', event => { if (busy && event.target === panel) event.stopImmediatePropagation(); }, true);
panel.addEventListener('close', () => { release(); source = null; input.value = ''; });
window.addEventListener('beforeunload', event => {
  if (busy) { event.preventDefault(); event.returnValue = ''; }
});

// The final 10% is an estimate. Only the device can confirm activation.
function showProgress(value, estimated = false) {
  meter.hidden = false;
  meter.max = 100;
  meter.value = Math.max(meter.value, value);
  const text = estimated ? '' : Math.floor(meter.value) + '%';
  if (percent.textContent !== text) percent.textContent = text;
  meter.setAttribute('aria-valuetext', estimated ? 'Estimated progress' : text);
}
function estimate(from, limit, seconds) {
  clearInterval(timer);
  const start = performance.now();
  const tick = () => {
    const elapsed = (performance.now() - start) / 1000;
    showProgress(from + (limit - from) * (1 - Math.exp(-elapsed / seconds)), true);
  };
  tick();
  timer = setInterval(tick, 250);
}
function installingOnDevice() {
  if (title.textContent === 'Finishing installation') return;
  title.textContent = 'Finishing installation';
  info.replaceChildren('Press YES on your Digitakt II if prompted.', document.createElement('br'),
    '“Preparing” can take a few minutes.');
  status.textContent = 'Waiting for DigiDuo to start…';
  estimate(90, 99, 35);
}

function progress(label, n, total, part) {
  if (part === 2 && (!total || n === total)) return installingOnDevice();
  if (!restoring && !device.resume) {
    if (part === 0 || part === 1 || part === 2) {
      clearInterval(timer);
      const firmware = part === 2;
      title.textContent = firmware ? 'Installing firmware' : 'Preparing Digitakt II';
      info.textContent = firmware ? 'Press YES on your Digitakt II if prompted.' : '';
      status.textContent = firmware ? 'Sending DigiDuo 0.1.4…' : label + '…';
      // Three measured transfer ranges, with preparation and startup on either side.
      showProgress(firmware ? 50 + 40 * n / total : part === 0 ? 5 + 25 * n / total : 30 + 20 * n / total);
    } else {
      status.textContent = label + (total ? ' · ' + Math.floor(100*n/total) + '%' : '…');
    }
    return;
  }
  percent.textContent = '';
  meter.hidden = !total;
  meter.removeAttribute('aria-valuetext');
  if (total) { meter.max = total; meter.value = n; }
  if (restoring && label === 'Waiting for stock OS 1.17') {
    title.textContent = 'Finishing restore';
    info.textContent = 'Press YES on your Digitakt II if prompted. USB may disconnect while it restarts.';
    status.textContent = 'Waiting for stock OS 1.17…';
    return;
  }
  const prompt = (restoring && label.startsWith('Waiting for')) || label.startsWith('Writing OS');
  status.textContent = prompt ? 'Press YES on the Digitakt II if prompted. Waiting for restart…'
    : label + (total ? ' · ' + Math.floor(100*n/total) + '%' : '…');
}
async function review(entries) {
  clearInterval(timer);
  percent.textContent = '';
  meter.hidden = true;
  const url = URL.createObjectURL(new Blob([zip(entries)], {type:'application/zip'}));
  try {
    info.textContent = restoring ? '' : 'Save and check the backup before replacing these files.';
    status.textContent = restoring ? '' : entries.map(f => f.name).join(', ');
    if (restoring) safety.hidden = true;
    link.href = url;
    link.hidden = false;
    action.hidden = true;
    return await new Promise(resolve => {
      link.onclick = () => {
        link.hidden = true;
        button(action, restoring ? 'Restore stock' : 'Replace and continue', () => resolve(true));
        action.focus();
      };
      button(alt, restoring ? 'Keep files and restore stock' : 'Keep files and stop', () => resolve(false));
    });
  } finally {
    action.hidden = alt.hidden = link.hidden = true;
    link.onclick = null;
    link.removeAttribute('href');
    URL.revokeObjectURL(url);
    info.textContent = '';
    if (restoring) safety.hidden = false;
    if (!restoring && device.update) estimate(meter.value, 5, 12);
  }
}
async function run(keep = false) {
  lock(true);
  info.textContent = '';
  try {
    meter.value = 0;
    if (!restoring) {
      title.textContent = device.resume ? 'Checking DigiDuo' : 'Preparing Digitakt II';
      if (!device.resume) {
        safety.replaceChildren(restart);
        estimate(0, 5, 12);
      }
    }
    progress('Checking files');
    if (restoring) {
      const { result, confirmed } = await device.restore(progress, review, keep);
      title.textContent = confirmed ? 'Stock OS restored' : 'Check your Digitakt II';
      info.textContent = confirmed ? '' : 'Press YES if prompted and let the Digitakt II finish restarting.';
      status.textContent = !confirmed ? 'When the main screen returns, check that DIGIDUO no longer appears in Settings.'
        : result === 'clean' ? 'Stock OS 1.17 confirmed. Packages and settings cleared. Samples and presets kept.'
          : 'Stock OS 1.17 confirmed. Existing +Drive files kept.';
    } else {
      const loaded = await device.run(files, PINS, SAMPLE_WASM, progress, review, sounds, SOUND_HASH).catch(error => {
        if (error.commitUnconfirmed) return 'unconfirmed';
        throw error;
      });
      if (loaded === 'transferred' || loaded === 'unconfirmed') {
        installingOnDevice();
        try {
          await device.waitForStartup(label => {
            info.textContent = '';
            status.textContent = label + '…';
          });
        } catch {
          // Lost MIDI cannot establish success or failure. Never re-send the OS.
          await release();
          lock(false);
          alt.hidden = true;
          title.textContent = 'Check your Digitakt II';
          info.textContent = 'Startup wasn’t confirmed. Keep power connected until the main screen appears.';
          status.textContent = 'Check for all five machines before playing.';
          button(action, 'Check again', check);
          return;
        }
        clearInterval(timer);
        showProgress(100);
      }
      info.textContent = '';
      title.textContent = loaded ? 'DigiDuo is ready' : 'Installation stopped';
      status.textContent = loaded ? 'Installation complete.' : 'Existing files kept.';
    }
    await release();
    lock(false);
    alt.hidden = true;
    button(action, 'Done', () => panel.close());
  } catch (error) {
    await fail(error);
  } finally { clearInterval(timer); meter.hidden = true; percent.textContent = ''; }
}
async function fail(error, connecting = false) {
  await release();
  lock(false);
  alt.hidden = true;
  if (!restoring) title.textContent = 'Installation paused';
  info.textContent = connecting ? 'Couldn’t connect to a compatible Digitakt II.'
    : 'Check the instrument screen. Leave power connected until startup finishes.';
  status.classList.add('error-text');
  status.textContent = connecting ? error.message : 'Not confirmed. ' + error.message;
  button(action, 'Reconnect and check', check);
}
async function check() {
  lock(true);
  if (!restoring) title.textContent = 'Install DigiDuo 0.1.4';
  safety.hidden = !restoring;
  status.classList.remove('error-text');
  status.textContent = 'Checking Digitakt II…';
  try {
    device = await connect(source);
    lock(false);
    picker.hidden = alt.hidden = true;
    safety.hidden = !restoring;
    const maintenance = device.stage === 'maintenance';
    info.textContent = 'Digitakt II · OS 1.17 confirmed';
    if (restoring) {
      status.textContent = (maintenance ? 'Maintenance OS active. ' : 'Installs a temporary maintenance OS, then stock 1.17. ') +
        'Removes digikit packages and settings after backup. Keeps projects and samples.';
      button(action, maintenance ? 'Continue restoration' : 'Restore stock OS', () => run());
      if (maintenance) button(alt, 'Return to stock without cleanup', () => run(true));
    } else {
      status.textContent = device.resume ? 'DigiDuo 0.1.4 detected.'
        : device.update ? 'This updates the OS. Save any backup offered.'
        : 'DigiDuo will replace the current OS.';
      button(action, device.resume ? 'Check and repair' : device.update ? 'Update DigiDuo' : 'Install DigiDuo', () => run());
    }
  } catch (error) { await fail(error, true); }
}
function open(restore) {
  restoring = restore;
  panel.classList.toggle('restoring', restore);
  percent.textContent = '';
  title.textContent = restore ? 'Restore stock OS' : 'Install DigiDuo 0.1.4';
  safety.textContent = restore ? 'Keep power and USB connected through all restarts. Do not close this page.' : 'Keep power and USB connected.';
  picker.hidden = alt.hidden = meter.hidden = true;
  safety.hidden = true;
  info.textContent = restore ? 'Back up your projects and samples. Connect your Digitakt II in USB MIDI mode and close other MIDI apps.'
    : warning;
  if (!restore) info.append(restart);
  status.classList.remove('error-text');
  status.textContent = restore ? '' : 'Use USB MIDI mode.';
  button(action, restore ? 'Connect' : 'Connect Digitakt II', check);
  if (!window.isSecureContext || !navigator.requestMIDIAccess) {
    action.hidden = true;
    status.textContent = window.isSecureContext
      ? 'Open this installer in Chrome on your computer to use USB.'
      : 'Download the installer HTML file and open it in Chrome on your computer to use USB.';
  } else if (restore) {
    picker.hidden = false;
    action.disabled = true;
  }
  panel.showModal();
}
input.onchange = async () => {
  const file = input.files[0];
  source = null;
  action.disabled = true;
  if (!file) return;
  status.classList.remove('error-text');
  status.textContent = 'Checking stock firmware…';
  try {
    const verified = await images(await selectedFile(file, [STOCK_INPUT]));
    if (input.files[0] !== file || !panel.open) return;
    source = verified;
    status.textContent = 'Stock OS 1.17 file verified.';
    action.disabled = false;
  } catch {
    if (input.files[0] !== file) return;
    status.classList.add('error-text');
    status.textContent = 'Choose the original Digitakt II OS 1.17 .syx or ZIP.';
  }
};
el('usb').onclick = () => open(false);
el('restore').onclick = () => open(true);
el('restore').hidden = false;
