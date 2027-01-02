import { transport } from './syx.mjs';
import { identify, selectedFile } from './archive.mjs';
import { factoryPresets, synthNames, presetMessages } from './presets.mjs';

const filterNames = ['Multi-Mode', 'Lowpass 4', 'Equalizer', 'Comb−', 'Legacy LP/HP', 'Comb+'];

// Only the values used in active factory patterns are needed here.
export function arpInstructions(bytes) {
  const [mode, speed, range, nlen, last, high, low] = bytes;
  const lengths = { 0: '.063', 6: '1/64', 11: '.406', 14: '1/32', 15: '.531', 22: '.750' };
  const steps = [];
  for (let i = 0; i <= last; i++) {
    const pitch = (bytes[7 + i] << 24) >> 24;
    if (!(((high << 8) | low) & (1 << i))) steps.push((i + 1) + ' muted');
    else if (pitch) steps.push((i + 1) + ' ' + (pitch > 0 ? '+' : '') + pitch);
  }
  const settings = [
    ['', 'TRUE', 'UP', 'DOWN', 'CYCL'][mode],
    'SPD ' + ({ 12: '1/8T', 13: '1/16' })[speed],
    'RNG ' + (range + 1), 'N.LEN ' + lengths[nlen], 'LEN ' + (last + 1),
  ];
  return settings.join(' · ') + '. ' + (steps.length ? 'Step edits: ' + steps.join(', ') + '.' : '');
}

export async function sendPreset(access, preset, channel, play) {
  const ports = [...access.outputs.values()].filter(p =>
    p.state === 'connected' && /\bDigitakt II\b/i.test(p.name));
  if (ports.length !== 1) throw Error('Connect exactly one Digitakt II in USB MIDI mode.');
  const output = ports[0];
  await output.open();
  try {
    const now = performance.now();
    let duration = 350;
    if (play) {
      output.send([0x90 + channel - 1, 48, 48], now);
      output.send([0x80 + channel - 1, 48, 0], now + 350);
    } else {
      // Space complete NRPN commands so USB input doesn't flood the UI.
      const messages = presetMessages(preset, channel);
      messages.forEach((bytes, i) => output.send(bytes, now + i * 8));
      duration = messages.length * 8;
    }
    await new Promise(resolve => setTimeout(resolve, duration + 60));
    if (output.state !== 'connected') throw Error('Digitakt II disconnected. Check the track.');
  } finally {
    await output.close();
  }
}

export function presetPicker(selected, inputs) {
  const get = id => document.getElementById('preset-' + id);
  const dialog = document.getElementById('presets');
  const machine = get('machine'), name = get('name'), channel = get('channel');
  const file = get('file'), status = get('status'), arp = get('arp');
  const send = get('send'), play = get('play');
  let presets = [], revision = 0, busy = false;
  synthNames.forEach((text, i) => machine.add(new Option(text, i)));
  for (let i = 1; i <= 16; i++) channel.add(new Option(i, i));
  function showPatch() {
    const patch = presets[+name.value];
    get('instructions').textContent = 'On a spare track choose ' + synthNames[patch.machine] +
      ' and the ' + filterNames[patch.filter] + ' filter. Enable Receive CC/NRPN and turn monitoring down.';
    for (const lane of patch.skipped)
      get('instructions').textContent += ' LFO ' + lane + ' has no compatible destination and will be off.';
    arp.hidden = !patch.arp;
    arp.open = false;
    arp.querySelector('p').textContent = patch.arp ? arpInstructions(patch.arp) : '';
    play.disabled = true;
    status.textContent = '';
  }
  machine.onchange = () => {
    name.replaceChildren();
    presets.forEach((patch, i) => {
      if (patch.machine === +machine.value)
        name.add(new Option(String(patch.slot + 1).padStart(3, '0') + '  ' + patch.name, i));
    });
    showPatch();
  };
  name.onchange = channel.onchange = showPatch;
  function load(bytes) {
    presets = factoryPresets(transport(bytes, 21).main);
    machine.onchange();
    get('source').hidden = true;
    get('bank').hidden = false;
  }
  file.onchange = async () => {
    if (!file.files.length) return;
    const id = ++revision;
    try {
      const bytes = await selectedFile(file.files[0], inputs);
      if ((await identify(bytes, inputs)) !== 1) throw Error();
      if (id === revision) load(bytes);
    } catch {
      if (id === revision) status.textContent = 'Choose the original Digitone II OS 1.12 file.';
    } finally {
      if (id === revision) file.value = '';
    }
  };
  document.getElementById('presets-open').onclick = () => {
    dialog.showModal();
    if (selected() && !presets.length) load(selected());
  };
  dialog.addEventListener('cancel', e => { if (busy) e.preventDefault(); });
  async function submit(testNote) {
    if (busy || !presets.length) return;
    const controls = [send, play, machine, name, channel, dialog.querySelector('.close')];
    busy = true;
    controls.forEach(c => c.disabled = true);
    status.textContent = 'Connecting…';
    let sent = false;
    try {
      if (!navigator.requestMIDIAccess) throw Error('Use desktop Chrome for MIDI.');
      const access = await navigator.requestMIDIAccess();
      if (!dialog.open) return;
      await sendPreset(access, presets[+name.value], +channel.value, testNote);
      status.textContent = testNote ? 'Test note sent.' : 'Sent to MIDI channel ' + channel.value + '. Check the track.';
      sent = true;
    } catch (err) {
      status.textContent = err.message || 'MIDI unavailable. Check the connection and permissions.';
    } finally {
      busy = false;
      controls.forEach(c => c.disabled = false);
      play.disabled = !sent;
    }
  }
  send.onclick = () => submit(false);
  play.onclick = () => submit(true);
  return () => {
    revision++;
    file.value = '';
    presets = [];
    name.replaceChildren();
    get('source').hidden = false;
    get('bank').hidden = true;
    status.textContent = '';
  };
}
