// The stock OS has no access to the private digikit store. Only a pinned
// maintenance image can reset its records. Never use the generic Clear command.
import patch from '../../tools/maintenance.json' with { type: 'json' };
import { inflate, crc32 } from '../archive.mjs';
import { transport, assemble } from '../syx.mjs';
import { backup, identify } from './install.mjs';
import { restoreImage, stockHash, maintenanceHash, digest } from './os.mjs';

function check(value, message = 'Unexpected digikit settings. Cleanup stopped.') {
  if (!value) throw Error(message);
}
export async function images(stock) {
  check((await digest(stock)) === stockHash, 'Select the original Digitakt II OS 1.17.');
  const dt = transport(stock, 20);
  const raw = await inflate(
    Uint8Array.from(atob(patch), (c) => c.charCodeAt(0)),
    'gzip',
    3358484 + 32,
  );
  const main = raw.subarray(32);
  for (let i = 0; i < dt.main.length; i++) main[i] ^= dt.main[i];
  const temporary = assemble(stock, dt, main, dt.dsp, raw.subarray(0, 32), () => {}, 1494752);
  check((await digest(temporary)) === maintenanceHash, 'Maintenance image failed verification.');
  return { stock, temporary };
}

const maintenance = (info) => info?.image_id === '4b4a90f14f97ab76';
async function ready(session) {
  const info = await identify(session, true);
  check(
    maintenance(info) &&
      info.safe_mode &&
      !info.upload_open &&
      !info.fault_found &&
      !info.card_read_only &&
      [1, 2].includes(info.card_state),
    'Maintenance storage unavailable.',
  );
}
const view = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);
async function settings(session) {
  let data,
    seq,
    offset = 0;
  do {
    const input = new Uint8Array(6);
    view(input).setUint32(0, offset);
    view(input).setUint16(4, 768);
    const { status, body } = await session.request(25, input);
    if (status === -68 && offset === 0) return null;
    check(status === 0 && body.length > 10 && body[0] === 0 && body[1] < 2);
    const size = view(body).getUint32(6);
    check(size >= 18 && size <= 8192);
    data ??= new Uint8Array(size);
    seq ??= view(body).getUint32(2);
    check(size === data.length && seq === view(body).getUint32(2) && offset + body.length - 10 <= size);
    data.set(body.subarray(10), offset);
    offset += body.length - 10;
  } while (offset < data.length);
  const v = view(data);
  check(
    v.getUint32(0) === 0x444b5354 &&
      v.getUint16(4) === 1 &&
      v.getUint32(6) === seq &&
      v.getUint32(10) === data.length &&
      v.getUint32(14) === crc32([...data.slice(0, 14), ...data.slice(18)]),
  );
  return { data, seq };
}

// Only the XFADE onset cache in a module's private data directory.
const cache = /^data\/[a-z0-9-]+\/xfade\/map-[0-3][a-f0-9]\.bin$/;
function validCache(bytes) {
  if (bytes.length < 16 || bytes.length > 16384 || bytes.length % 4) return false;
  const v = view(bytes);
  if (v.getUint32(0) !== 0x584d4150 || v.getUint32(4) !== 2 || v.getUint32(8) * 4 !== bytes.length)
    return false;
  let sum = 0x9e3779b9;
  for (let i = 16; i < bytes.length; i += 4) sum = ((sum << 5) | (sum >>> 27)) ^ v.getUint32(i);
  return sum >>> 0 === v.getUint32(12);
}

const legacySplash = 'digikit/sample.oled';
const splashHash = '60a0041c806597835369c39d65708210aa634ae504af9ddfa757517446ec36e1';

async function inventory(session) {
  await ready(session);
  const entries = await session.list();
  for (const { path, size } of entries) {
    check(
      ((path === legacySplash && size === 74752) || cache.test(path) ||
        /^(digikit\/system\.dksp|ports\/dt2-1\.17\.dkport|services\/[\w-][\w.-]*\.dks|modules\/[\w-]+\/[\w-][\w.-]*\.dkm)$/.test(
          path,
        )) &&
        size >= 12 &&
        size <= 4194304,
      'Unrecognized store entry. Files kept.',
    );
  }
  return { entries, record: await settings(session) };
}

export async function cleanup(
  session,
  progress,
  review,
  tick = () => new Promise((r) => setTimeout(r, 150)),
) {
  const { entries, record } = await inventory(session);
  const files = [];
  for (const entry of entries) {
    const file = await backup(session, entry.path, entry, progress);
    check(
      entry.path === legacySplash ? (await digest(file.data)) === splashHash : cache.test(entry.path)
        ? validCache(file.data)
        : view(file.data).getUint32(0) === (entry.path.endsWith('.dksp') ? 0x444b5350 : 0x444b4d46),
      'Unexpected package format.',
    );
    files.push(file);
  }
  if (record) files.push({ name: 'settings.dkst', data: record.data });
  if (files.length && (await review(files)) !== true) return false;
  const latest = await inventory(session);
  check(
    JSON.stringify(entries) === JSON.stringify(latest.entries) &&
      String(record?.data) === String(latest.record?.data),
    'Storage changed. Files kept.',
  );
  for (const { path, hash } of entries)
    check((await session.verify(path)) === hash, 'Package changed. Files kept.');
  progress('Clearing digikit selection and packages');
  await session.select([]);
  for (const { path } of entries) await session.delete(path);
  check(!(await session.list()).length, 'Packages remain.');
  if (!record) return true;
  await ready(session);
  check((await session.request(20, new TextEncoder().encode('SET0'))).status === 0);
  for (let i = 0; i < 40; i++) {
    await tick();
    const next = await settings(session);
    if (next?.seq === record.seq + 2 && next.data.length === 18) return true;
  }
  throw Error('Settings reset not confirmed.');
}

// Reconnect explicitly after each OS change. Never replay an upgrade on timeout.
export async function recovery(session, source) {
  const state = await identify(session, true);
  const stage = maintenance(state) ? 'maintenance' : state ? 'DigiDuo' : 'stock';
  async function send(temporary, progress) {
    const current = await identify(session, true);
    check(current?.image_id === state?.image_id, 'Device changed. Reconnect.');
    try {
      await restoreImage(session, temporary ? source.temporary : source.stock, progress, temporary);
    } catch (error) {
      // After the final commit the device may restart before USB delivers its reply.
      // Continue to read-only confirmation. Transfer failures still stop the restore.
      if (temporary || !error.commitUnconfirmed) throw error;
    }
  }
  return {
    stage,
    async run(progress, review) {
      if (stage !== 'maintenance') {
        await send(true, progress);
        return 'temporary';
      }
      const removed = await cleanup(session, progress, review);
      await send(false, progress);
      return removed ? 'clean' : 'kept';
    },
    async stockOnly(progress) {
      check(stage === 'maintenance', 'Maintenance required.');
      await send(false, progress);
      return 'kept';
    },
  };
}
