import { fileHashHex } from '../../vendor/packages/dk-session/src/dkupload-core.ts';
import { parsePing, parseSoftwareVersion } from '../../vendor/packages/dk-session/src/identify.ts';
import { RPC_CHUNK, RPC_FILE, RpcFiles, verifyWritten, putVerified } from '../../vendor/packages/dk-session/src/rpcfiles.ts';
import { installLibrary } from './library.mjs';
import { stagedBanks, setupPath } from './prestage.mjs';
import { Sample } from '../../vendor/packages/dk-session/src/dksample.ts';
import { sha256 as digest } from '../archive.mjs';

const machines = ['fm-tone', 'fm-drum', 'wavetone', 'swarmer', 'xfade'];
const system = 'digikit/system.dksp';
const paths = machines.map((id) => 'modules/machine/tkt-' + id + '.dkm');
const dependencies = ['ports/dt2-1.17.dkport', 'services/machines.dks', 'services/samples.dks'];
const bankNames = ['DN2-OSCILLATORS', 'FM-DRUM-TRANSIENTS'];

function complete(loaded) {
  return loaded.length === machines.length && machines.every(id =>
    loaded.some(m => m.name === 'tkt/' + id && !m.guard_off && !m.faults && m.types.length));
}

function allActive(states) {
  // LOADS retains slots from previously unloaded modules until reboot.
  const current = states.filter(m => m.state !== 'UNLOADED' || m.result !== 0);
  return current.length === machines.length && current.every(m => m.state === 'ACTIVE' && m.result === 0);
}

// Read only. An OS identity can be available while the DSP is still starting.
export async function startupReady(session, progress = () => {}) {
  const states = await session.loadStates();
  if (!allActive(states)) {
    const active = states.filter(s => s.state === 'ACTIVE' && s.result === 0).length;
    progress('Starting machines · ' + active + ' of 5 active');
    return false;
  }
  progress('Checking the five machines');
  if (!complete(await session.modules())) return false;
  progress('Verifying setup on the +Drive');
  return !(await new RpcFiles(session).info(setupPath)).found;
}

function check(ok, message) {
  if (!ok) throw Error(message);
}

export const currentImage = '9e1f58246bdcbfbb';
export const priorImages = ['e201e4f83af60bd6', '86aadd275da28b29', '47f0eed2ec2fe26f', 'd81c25ab8053f4ee', 'a336cea3d4c087f0', 'bc7c4468061fea83', 'e68838f822df5888', '94b158087ec654a0', '442426e627dfb35f', 'bea3813c96d11141', '39c41d0c221ca5ab', '6a525d1ea28d41b7', '045ff1439b27132d', '699c52b7285948c3', 'be9b356cfcb02c62', '91307208fd32dc8e', '389baf6aa70a62f1', 'b1e94130f1026523', 'fc112a71c5dcc0d0', '7be58ba7d88b90d5', '19116c260e58af58', '519d3d8c413a4c7b', '24db7aa837cf40c0', 'd3972e27f6e5dfd6', '66bf67b835cc7f49', '01f955ba3a2f4ce3', '53c9a3b24c422937', 'fca9b2d3a417daec', '0384f5c0d3d49c3e', '3c9ca53d7082bd92', '458ede948240bc18', '2e10bd6e411a9dc0', '65a06c2ebfe02f1d', '109e53357f483acd', 'ad0e491d5ab8d290', 'e8aa508bdf4b1724', 'ec8ad796ded4a4a0', 'cb7480a7ae35a4fa', '3c1d0251694ddaa7'];
function runtime(info, allowPrevious = false) {
  check(
    info.port === 'dt2' &&
      info.runtime === 3335 &&
      (info.image_id === currentImage || (allowPrevious && priorImages.includes(info.image_id))) &&
      info.fw_id === '26c22f6652625ac2',
    allowPrevious ? 'This builder doesn’t recognise the installed firmware. Check for a newer DigiDuo builder.'
      : 'Load the matching DigiDuo .syx first.',
  );
  check(
    !info.card_read_only && !info.upload_open && [1, 2].includes(info.card_state),
    'Device storage is busy or unavailable.',
  );
  return info;
}

async function identity(session) {
  const model = parsePing(await session.rpc(1));
  // 1.17 can include the three trailing RPC capability bytes in the model field.
  check(model === 'Digitakt II' || model === '\\]^Digitakt II', 'Expected a Digitakt II.');
  check(parseSoftwareVersion(await session.rpc(2)) === '1.17', 'Requires Digitakt II OS 1.17.');
}

export async function identify(session, restoring = false, allowPrevious = false) {
  await identity(session);
  for (let probe = 0; probe < 2; probe++) {
    try {
      const info = await session.info({ timeoutMs: 1200, retries: 1 });
      if (restoring && info.port === 'dt2' && info.runtime === 3335 &&
          info.fw_id === null && info.caps === 2883576 && info.image_id === '4b4a90f14f97ab76') return info;
      if (restoring && info.port === 'dt2' && info.runtime === 3335 &&
          info.fw_id === '26c22f6652625ac2' &&
          [...priorImages,'a9b5e617e0beb92a','20240ce076fc5377'].includes(info.image_id)) return info;
      return runtime(info, allowPrevious);
    } catch (e) {
      if (e.kind !== 'timeout') throw e;
      await identity(session);
    }
  }
  return null;
}

export async function components(files, pins, wasm) {
  check(files.length === 11 && pins.length === 11, 'Incomplete setup.');
  const map = new Map();
  for (const { name, size, sha256 } of pins) {
    const data = files.find((f) => f.name === name)?.data?.slice();
    check(data?.length === size && (await digest(data)) === sha256, 'Invalid file: ' + name);
    map.set(name, data);
  }
  const sample = await Sample.create(wasm);
  const banks = bankNames.map((id) => ({
    path: '/TKT/' + id,
    data: sample.convert(map.get('TKT/' + id + '.wav')).rpc,
  }));
  const store = new Map([[system, map.get('system.dksp')]]);
  for (const name of dependencies) store.set(name, map.get(name));
  machines.forEach((id, i) => store.set(paths[i], map.get('modules/' + id + '.dkm')));
  check([...store.values()].every(Boolean), 'Incomplete release.');
  return { store, banks, hash: (bytes) => sample.hash(bytes) };
}

// Only an exact, already-written prefix of the pinned transfer is resumable.
// A different sample at a managed path always blocks the operation.
async function partial(drive, path, data, state, hash) {
  return state.size >= RPC_CHUNK && state.size % RPC_CHUNK === 0 && state.size < data.length &&
    (await verifyWritten(drive, path, data.subarray(0, state.size), hash)).ok;
}

const names = new Map([
  ['/TKT/DN2-OSCILLATORS', 'oscillator samples'],
  ['/TKT/FM-DRUM-TRANSIENTS', 'FM Drum transients'],
  [setupPath, 'five machines and system files'],
  [system, 'DigiDuo system'],
  [dependencies[0], 'Digitakt II support files'],
  [dependencies[1], 'machine service'],
  [dependencies[2], 'sample service'],
  ...paths.map((path, i) => [path, ['FM Tone', 'FM Drum', 'Wavetone', 'Swarmer', 'XFade'][i]]),
]);
const fileLabel = path => names.get(path) ?? path;

export async function samples(session, plan, progress, write, expectedImage = currentImage) {
  // The stock file service can lag the runtime on restart. A lost write
  // acknowledgement is ambiguous. Only retry a read-only file lookup.
  const drive = new RpcFiles({
    async rpc(type, body, timeout) {
      check([RPC_FILE.FILE_INFO_V2, RPC_FILE.STORAGE_SPACE, RPC_FILE.CREATE_DIR,
             RPC_FILE.OPEN_WRITE, RPC_FILE.WRITE_V1, RPC_FILE.CLOSE_WRITE].includes(type),
            'Unsupported sample operation.');
      try {
        return await session.rpc(type, body, timeout);
      } catch (error) {
        if (type !== RPC_FILE.FILE_INFO_V2 || error.kind !== 'timeout') throw error;
        progress('Waiting for sample storage');
        const info = runtime(await session.info(), priorImages.includes(expectedImage));
        check(info.image_id === expectedImage, 'Device changed. Reconnect.');
        return session.rpc(type, body, timeout);
      }
    },
  }, { timeoutMs: 10000 });
  let needed = 0;
  for (const { path, data } of plan.banks) {
    progress('Checking ' + fileLabel(path));
    const state = await verifyWritten(drive, path, data, plan.hash);
    if (state.ok) continue;
    const retry = state.firmware !== null;
    if (retry) check(await partial(drive, path, data, state, plan.hash),
      'Conflicting sample ' + path + '. Back it up and move it first.');
    needed += data.length + 4096;
    if (write) {
      if (retry) {
        const files = new RpcFiles(session);
        check(await partial(files, path, data, state, plan.hash), 'Partial file changed. Check again.');
        await files.remove(path);
      }
      const result = await putVerified(drive, path, data, plan.hash,
        (n, total) => progress('Sending ' + fileLabel(path), n, total, path));
      check(result.verified.ok, 'Sample verification failed: ' + path);
    }
  }
  if (!write && needed) check((await drive.space()).free >= needed, 'Insufficient +Drive space.');
  return needed;
}

// Only paths in the verified release plan are candidates. Never enumerate,
// move or erase user content. The backup must match a fresh card read.
async function stored(session, path) {
  const file = (await session.list(path)).find(entry => entry.path === path);
  if (!file) return null;
  check(file.size > 0 && file.size <= 2 * 1024 * 1024, 'Unexpected package size: ' + path);
  return { size: file.size, hash: await session.verify(path) };
}

export async function backup(session, name, file, progress) {
  const data = new Uint8Array(file.size);
  for (let offset = 0; offset < file.size;) {
    const count = Math.min(768, file.size - offset);
    const { bytes, size } = await session.read(name, offset, count);
    check(size === file.size && bytes.length === count, 'Incomplete backup: ' + name);
    data.set(bytes, offset);
    offset += count;
    progress('Backing up ' + fileLabel(name), offset, size);
  }
  check(fileHashHex(data) === file.hash, 'Backup verification failed: ' + name);
  return { name, data };
}

// No firmware transfer. Require the matching running main OS before any write.
export async function finish(session, plan, progress, review, update = false) {
  progress('Checking Digitakt II');
  const image = (await identify(session, false, update))?.image_id;
  check(image, 'Load the matching DigiDuo .syx first.');
  check(update ? priorImages.includes(image) : image === currentImage, 'Device changed. Reconnect.');
  await samples(session, plan, progress, false, image);
  const initial = runtime(await session.info(), update);
  const pending = [];
  const previous = new Map();
  for (const [path, data] of plan.store) {
    progress('Checking ' + fileLabel(path));
    const found = await stored(session, path);
    if (found && found.size === data.length && found.hash === fileHashHex(data)) continue;
    if (found) previous.set(path, found);
    pending.push(path);
  }
  check(
    initial.free_bytes >= pending.reduce((n, path) => n + plan.store.get(path).length + 4096, 0),
    'Insufficient module storage.',
  );
  async function unchanged(path) {
    const before = previous.get(path);
    const now = await stored(session, path);
    check(before?.hash === now?.hash && before?.size === now?.size, 'Storage changed. Check again: ' + path);
  }
  if (previous.size) {
    check(review, 'Existing digikit packages require backup and approval.');
    const files = [];
    for (const [name, file] of previous) files.push(await backup(session, name, file, progress));
    if (await review(files) !== true) return null;
    check((await identify(session, false, update))?.image_id === image, 'Device changed. Reconnect.');
    await samples(session, plan, progress, false, image);
    for (const path of pending) await unchanged(path);
  }
  if (plan.sounds) await installLibrary(session, plan.sounds, progress);
  async function put(path) {
    if (!pending.includes(path)) return;
    await unchanged(path);
    const data = plan.store.get(path);
    await session.put(path, data, (n, total) => progress('Installing ' + fileLabel(path), n, total));
    check((await session.verify(path)) === fileHashHex(data), 'Verification failed: ' + path);
  }
  if (update) {
    // Existing DigiDuo builds expose their store before the upgrade. Resolve
    // conflicts with the normal backup/approval flow, leaving activation to boot.
    for (const path of previous.keys()) await put(path);
    return true;
  }
  // The old runtime can still answer MODULES after acknowledging RESTART.
  // Wait for digikit to observe a new boot before testing the loaded set.
  async function restart(matches) {
    progress('Restarting Digitakt II');
    await session.restart();
    await session.waitForBoot(90000);
    check(await identify(session), 'Runtime not confirmed after restart.');
    const until = Date.now() + 90000;
    while (Date.now() < until) {
      let info;
      try {
        info = await session.info({ timeoutMs: 1000, retries: 0 });
      } catch {}
      if (info && !runtime(info).safe_mode) {
        const loaded = await session.modules(true).catch(() => null);
        if (loaded && matches(loaded)) return loaded;
      }
      await new Promise((r) => setTimeout(r, 350));
    }
    throw Error('Could not confirm activation after restart.');
  }
  // A clean drive has neither the resident core's package nor its port.
  // Stage both before the first package boot, even after a USB interruption.
  const fresh = initial.safe_mode && !previous.has(system);
  if (fresh) {
    await put(system);
    await put(dependencies[0]);
  }
  // Finish +Drive writes while the stock file service is known to be ready.
  await samples(session, plan, progress, true);
  if (initial.safe_mode || pending.includes(system)) {
    if (!fresh) await put(system);
    await session.retry();
    await restart(() => true);
    // Boot can finish a staged import once a backed-up conflict is resolved.
    // Skip those verified files. Divergent files still require a fresh review.
    for (const path of [...pending]) {
      const found = await stored(session, path);
      const data = plan.store.get(path);
      if (found?.size === data.length && found.hash === fileHashHex(data))
        pending.splice(pending.indexOf(path), 1);
    }
  }
  const active = await session.modules();
  for (const path of [...dependencies, ...paths]) {
    if (!fresh || path !== dependencies[0]) await put(path);
  }
  // An entry in MODULES may still be waiting for its DSP code to load.
  // Require LOADS to report ACTIVE for every slot after the stock UI is up.
  if (!complete(active) || pending.some(path => path !== system)) {
    progress('Activating five machines');
    await session.select(paths);
    await restart(complete);
  }
  check(!(await samples(session, plan, progress, false)), 'Missing sample after restart.');
  progress('Checking installed packages');
  for (const [path,data] of plan.store) {
    check(await session.verify(path) === fileHashHex(data), 'Installed package mismatch: ' + path);
  }
  progress('Checking DSP activation');
  const deadline = Date.now() + 60000;
  let states = await session.loadStates();
  while (states.some((m) => m.state === 'DSP_LOADING') && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 200));
    states = await session.loadStates();
  }
  check(
    allActive(states),
    'Machine startup incomplete. Run setup again.',
  );
  const loaded = await session.modules();
  check(complete(loaded) && !runtime(await session.info()).safe_mode, 'Machine verification failed after boot.');
  // If automatic import stopped for a conflict, clean only this release's
  // exact setup file after manual recovery has verified every active machine.
  const drive = new RpcFiles(session);
  if ((await drive.info(setupPath)).found) {
    const stage = stagedBanks(plan).at(-1);
    if ((await verifyWritten(drive, setupPath, stage.data, plan.hash)).ok) {
      await drive.remove(setupPath);
      check(!(await drive.info(setupPath)).found, 'Temporary file cleanup incomplete. Check again.');
    }
  }
  return loaded;
}
