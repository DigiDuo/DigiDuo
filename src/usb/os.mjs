// Stock OS Upgrade RPC, following digikit packages/patchkit/src/flash_rpc.rs.
// Only the complete, pinned release stream may reach the receiver.
export const osHash = '2eded145a759c2558987f45a51eb912f3e6ca1efc3c64870932bf2db924ee5bd';
export async function digest(data) {
  const hash = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
}

function packet(words, bytes) {
  const result = new Uint8Array(words.length * 4 + bytes.length);
  const view = new DataView(result.buffer);
  words.forEach((word, i) => view.setUint32(i * 4, word));
  result.set(bytes, words.length * 4);
  return result;
}

export function crc(data) {
  let c = 0;
  for (const byte of data) {
    c ^= byte;
    for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return ~c >>> 0;
}

export const maintenanceHash = 'bf829abe6d30f8266765931a81694899011445ae55d9faa284dded2dbf8ef575';
export const stockHash = '26c22f6652625ac2cfd47f7ee970d388ed8b6427dae3563c0a6a2f2d334350d5';

export function upgrade(session, image, progress) {
  return transmit(session, image, progress, osHash);
}
export function restoreImage(session, image, progress, temporary) {
  return transmit(session, image, progress, temporary ? maintenanceHash : stockHash);
}
async function transmit(session, image, progress, expected) {
  if ((await digest(image)) !== expected) throw Error('Unexpected OS image.');
  const start = await session.rpc(0x50, packet([image.length], new TextEncoder().encode('sysex\0\0')), 5000);
  if (start[0] !== 0) throw Error('The instrument refused OS upgrade.');
  try {
    for (let offset = 0; offset < image.length;) {
      const chunk = image.subarray(offset, offset + 2048);
      const end = offset + chunk.length;
      const last = end === image.length;
      const data = packet([crc(chunk), chunk.length, offset], chunk);
      for (let attempt = 0; ; attempt++) {
        const reply = await session.rpc(0x51, data, last ? 15000 : 5000);
        if (reply.length >= 5 && reply[4] === 2 && attempt < 3) continue;
        if (
          reply.length < 5 ||
          reply[4] !== Number(last) ||
          new DataView(reply.buffer, reply.byteOffset).getUint32(0) !== end
        )
          throw Error('The device did not validate the OS transfer.');
        break;
      }
      offset = end;
      progress('Sending OS', end, image.length);
    }
  } catch (error) {
    await session.rpc(0x52, Uint8Array.of(0), 5000).catch(() => {});
    throw error;
  }
  progress('Writing OS. Keep power and USB connected.');
  // A missed reply can mean the device has already restarted. Never repeat.
  let result;
  try {
    result = await session.rpc(0x52, Uint8Array.of(1), 5000);
  } catch (error) {
    throw Object.assign(error, {commitUnconfirmed: true});
  }
  if (result[0] !== 0) throw Error('The device refused the OS update.');
}
