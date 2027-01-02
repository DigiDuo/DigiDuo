// A resume may verify or update packages, but never retransmits the OS.
import { installLibrary } from './library.mjs';
import { stagedBanks } from './prestage.mjs';
import { digest, osHash, upgrade } from './os.mjs';
import { components, identify, finish, samples, priorImages } from './finish.mjs';
export { backup, identify } from './finish.mjs';

export async function prepare(files, pins, wasm) {
  const image = files[0]?.data;
  if (pins[0]?.sha256 !== osHash || pins[0].name !== 'DigiDuo.syx' ||
      image?.length !== pins[0].size || await digest(image) !== osHash)
    throw Error('Invalid file: DigiDuo.syx');
  return { image, ...await components(files.slice(1), pins.slice(1), wasm) };
}

function mode(info) {
  return priorImages.includes(info?.image_id) ? 'update' : Boolean(info);
}

export async function installMode(session) {
  return mode(await identify(session, false, true));
}

export async function install(session, plan, resume, progress, afterOS, review) {
  const info = await identify(session, false, true);
  const current = mode(info);
  if (current !== resume) throw Error('Device changed. Reconnect.');
  if (current !== true) {
    const staged = {...plan, banks: stagedBanks(plan)};
    await samples(session, staged, progress, false, info?.image_id);
    if (current === 'update' && !await finish(session, plan, progress, review, true)) return null;
    if (!current && plan.sounds) await installLibrary(session, plan.sounds, progress);
    // The two sample banks and setup file share one progress bar. Files
    // already verified on the device count towards the step as well.
    const offsets = new Map();
    let bytes = 0;
    for (const {path, data} of staged.banks) {
      offsets.set(path, bytes);
      bytes += data.length;
    }
    await samples(session, staged, (label, n, total, path) => {
      if (offsets.has(path)) progress(label, offsets.get(path) + n, bytes, 1);
      else progress(label);
    }, true, info?.image_id);
    progress('Verifying files on the +Drive', bytes, bytes, 1);
    if (await samples(session, staged, progress, false, info?.image_id)) throw Error('Staged files changed. Retry the installation.');
    if ((await identify(session, false, true))?.image_id !== info?.image_id) throw Error('Device changed. Reconnect.');
    progress('Sending OS', 0, plan.image.length, 2);
    await upgrade(session, plan.image, (label, n, total) => progress(label, n, total, 2));
    // The instrument can finish independently. The browser may disappear now.
    if (!afterOS) return 'transferred';
    progress('Waiting for restart');
    await afterOS();
  }
  return finish(session, plan, progress, review);
}
