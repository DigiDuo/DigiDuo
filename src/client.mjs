import { presetPicker } from './picker.mjs';
import { mergeScene } from './merge.mjs';
import { identify, selectedFile, sha256 } from './archive.mjs';

// A selection belongs to one slot and one revision. In-flight validation
// cannot revive a removed file or overwrite a more recent selection.
const byId = (id) => document.getElementById(id);
function showSetupStep(from, to, focus) {
  byId(from).hidden = true;
  byId(to).hidden = false;
  window.scrollTo(0, 0);
  byId(focus).focus({ preventScroll: true });
}
byId('accept').onclick = () => showSetupStep('intro', 'prerequisite', 'os-title');
byId('os-ok').onclick = () => {
  showSetupStep('prerequisite', 'workspace', 'workspace');
  warmScene();
};
const scene = mergeScene(document.querySelector('.slots'), showPercent);
const slots = [...document.querySelectorAll('.card')].map((node, i) => ({
  node,
  i,
  pick: node.querySelector('.pick'),
  input: node.querySelector('input'),
  hint: node.querySelector('.hint'),
  err: node.querySelector('.error-text'),
  valid: node.querySelector('.valid'),
  remove: node.querySelector('.remove'),
  revision: 0,
  busy: false,
  data: null,
}));
const resetPresets = presetPicker(() => slots[1].data, INPUTS);
const enabled = !!(
  window.isSecureContext &&
  window.crypto?.subtle &&
  window.Worker &&
  window.WebAssembly &&
  window.ReadableStream &&
  window.DecompressionStream &&
  window.Blob?.prototype.arrayBuffer
);
const primary = byId('build'),
  save = byId('download-zip'),
  cancel = byId('cancel');
let job = null;
let warming, animationReady = false;

function warmScene() {
  const ready = scene.prepare();
  if (warming === ready) return;
  animationReady = false;
  warming = ready;
  ready.then(() => {
    if (warming !== ready) return;
    animationReady = true;
    show();
  });
}

byId('unsupported').hidden = enabled;
for (const button of document.querySelectorAll('[data-open]')) {
  button.onclick = () => {
    document.querySelector('dialog[open]')?.close();
    byId(button.dataset.open).showModal();
  };
}
for (const dialog of document.querySelectorAll('dialog')) {
  dialog.querySelector('.close').onclick = () => dialog.close();
  dialog.onclick = (e) => {
    if (e.target === dialog) {
      const r = dialog.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
        dialog.close();
    }
  };
}

function report(text = '') {
  const el = byId('error');
  el.hidden = !text;
  el.textContent = text;
}

function show() {
  const done = save.hasAttribute('href');
  const count = slots.filter((s) => s.data).length;
  byId('count').textContent = count + ' of 2 verified';
  for (const s of slots) {
    s.pick.hidden = !!s.data;
    s.pick.disabled = !enabled || !!job;
    s.valid.hidden = !s.data;
    s.remove.disabled = !!job;
    s.input.disabled = !enabled || !!job;
    s.node.setAttribute('aria-busy', String(s.busy));
    s.hint.textContent = s.busy ? 'Checking…' : 'Choose firmware';
    s.err.hidden = !s.err.textContent;
  }
  primary.hidden = !!job || done;
  primary.disabled = !enabled || count !== 2 || !animationReady || !!job;
  save.hidden = !done;
  byId('usb').hidden = !done || !window.DigiDuoUSB;
  byId('presets-open').hidden = !!job;
  byId('restore').hidden = !!job || !window.DigiDuoUSB;
  cancel.hidden = byId('processing').hidden = !job;
  byId('reset').hidden = !done;
}

function forgetZip() {
  window.DigiDuoUSB?.setFiles(null);
  scene.reset();
  warmScene();
  if (save.hasAttribute('href')) URL.revokeObjectURL(save.href);
  save.removeAttribute('href');
}

function clearSlot(slot) {
  if (slot.i === 1) resetPresets();
  slot.revision++;
  slot.busy = false;
  slot.data = null;
  slot.input.value = '';
  slot.err.textContent = '';
  forgetZip();
  report();
}

function message(err) {
  if (err.message === 'zip')
    return 'Choose the original ZIP with one .syx file, or extract the .syx and try again.';
  if (err.message === 'size') return 'Unexpected file size. Choose an original .syx or a ZIP under 16 MB.';
  if (err.message === 'hash')
    return 'This file differs from the original firmware. Check the OS version and try again.';
  return 'Couldn’t read this file. Choose it again from local storage.';
}

async function select(files, slot) {
  if (!enabled || job || !files.length) return;
  if (files.length > 2) return report('Choose one file for each instrument.');
  if (files.length === 2) {
    for (const s of slots) {
      clearSlot(s);
      s.busy = true;
    }
    const revisions = slots.map((s) => s.revision);
    show();
    try {
      const data = await Promise.all(files.map((f) => selectedFile(f, INPUTS)));
      const ids = await Promise.all(data.map((d) => identify(d, INPUTS)));
      if (slots.some((s) => s.revision !== revisions[s.i])) return;
      if (ids[0] === ids[1]) report('Both files are for the same instrument. Choose one of each.');
      else {
        data.forEach((d, i) => (slots[ids[i]].data = d));
        byId('live').textContent = 'Both files verified. Ready to build.';
      }
    } catch (err) {
      if (slots.every((s) => s.revision === revisions[s.i])) report(message(err));
    } finally {
      for (const s of slots) if (s.revision === revisions[s.i]) s.busy = false;
      show();
    }
    return;
  }
  if (!slot) slot = slots.find((s) => !s.data) ?? slots[0];
  const keyboardFocus = document.activeElement === slot.pick;
  clearSlot(slot);
  const revision = slot.revision;
  slot.busy = true;
  show();
  try {
    const bytes = await selectedFile(files[0], INPUTS);
    const index = await identify(bytes, INPUTS);
    if (slot.revision !== revision) return;
    if (index !== slot.i) {
      slot.err.textContent = 'This is ' + MODELS[index] + ' firmware. Choose ' + MODELS[slot.i] + ' here.';
    } else slot.data = bytes;
  } catch (err) {
    if (slot.revision === revision) slot.err.textContent = message(err);
  } finally {
    if (slot.revision === revision) {
      slot.busy = false;
      show();
      if (slot.data) {
        byId('live').textContent = MODELS[slot.i] + ' verified. ' + byId('count').textContent + '.';
        if (keyboardFocus && document.activeElement === document.body)
          (slots.find((s) => !s.data)?.pick ?? primary).focus();
      }
    }
  }
}

for (const s of slots) {
  s.pick.onclick = () => s.input.click();
  s.input.onchange = () => select([...s.input.files], s);
  s.remove.onclick = () => {
    clearSlot(s);
    show();
    s.pick.focus();
    byId('live').textContent = MODELS[s.i] + ' removed.';
  };
  s.node.ondragover = (e) => {
    if (job || !enabled) return;
    e.preventDefault();
    s.node.classList.add('over');
    e.dataTransfer.dropEffect = 'copy';
  };
  s.node.ondragleave = (e) => {
    if (!s.node.contains(e.relatedTarget)) s.node.classList.remove('over');
  };
}
// A dropped file must never navigate away from the builder.
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  for (const s of slots) s.node.classList.remove('over');
  if (!byId('workspace').hidden && !document.querySelector('dialog[open]'))
    select(
      [...e.dataTransfer.files],
      slots.find((s) => s.node.contains(e.target)),
    );
});

function cleanJob() {
  job?.worker?.terminate();
  if (job?.url) URL.revokeObjectURL(job.url);
  job = null;
}
function endJob(liveText, error = '') {
  cleanJob();
  show();
  if (!save.hasAttribute('href')) {
    scene.reset();
    warmScene();
  }
  report(error);
  byId('live').textContent = liveText;
  const next = byId('usb').hidden ? save : byId('usb');
  (save.hidden ? primary : next).focus({ preventScroll: true });
}
function showPercent(value) {
  const bar = document.querySelector('progress');
  if (bar.value === value && byId('percent').textContent) return;
  bar.value = value;
  byId('percent').textContent = value + '%';
}
function progress(value, label) {
  if (!job?.animated) showPercent(value);
  if (byId('step').textContent !== label) byId('live').textContent = label;
  byId('step').textContent = label;
}
primary.onclick = async () => {
  if (job || !enabled || slots.some((s) => !s.data)) return;
  const token = (job = {});
  report();
  progress(0, 'Checking the builder');
  show();
  token.animated = await scene.start();
  if (job !== token) return;
  cancel.focus({ preventScroll: true });
  const fail = () => {
    if (job === token)
      endJob(
        'Build stopped.',
        'Couldn’t verify the build. No download was created. Reopen an intact copy of the page and try again.',
      );
  };
  try {
    // Paint the opening before starting the firmware worker.
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    if (job !== token) return;
    const source = byId('code').textContent;
    if ((await sha256(new TextEncoder().encode(source))) !== WORKER_HASH) throw Error('Worker check');
    if (job !== token) return;
    const packed = byId('packed').textContent;
    token.url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    const worker = (token.worker = new Worker(token.url));
    worker.onerror = worker.onmessageerror = fail;
    worker.onmessage = async ({ data }) => {
      if (job !== token) return;
      if (data.error) return fail();
      if (!data.archive) return progress(data.value, data.label);
      try {
        if ((await sha256(data.archive)) !== ARCHIVE_HASH) return fail();
        if (job !== token) return;
        progress(99, 'Assembling DigiDuo');
        scene.finish(() => {
          if (job !== token) return;
          showPercent(100);
          window.DigiDuoUSB?.setFiles(data.files, data.sounds);
          save.href = URL.createObjectURL(new Blob([data.archive], { type: 'application/zip' }));
          endJob('Build complete. Choose installation or download.');
        });
      } catch {
        fail();
      }
    };
    const inputs = slots.map((s) => s.data.slice());
    worker.postMessage({ packed, inputs }, inputs.map((b) => b.buffer));
  } catch {
    fail();
  }
};
cancel.onclick = () => endJob('Build cancelled. Both files are ready.');
byId('reset').onclick = () => {
  for (const s of slots) clearSlot(s);
  show();
  slots[0].pick.focus();
  byId('live').textContent = 'All files cleared.';
};
window.addEventListener('pagehide', () => {
  cleanJob();
  for (const s of slots) clearSlot(s);
  show();
});
show();
