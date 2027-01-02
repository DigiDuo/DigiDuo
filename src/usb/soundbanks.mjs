// Digitakt II OS 1.17 stock Data API. Public indices are zero-based. On the
// wire, the path uses slot 1..256, the backup header uses global index 0..2047.
import { be32, concat, u32 } from '../../vendor/packages/dk-session/src/dkupload-core.ts';
import { BACKUP_HEADER, BACKUP_FOOTER, fwCrc } from '../../vendor/packages/dk-session/src/backup-file.ts';
import { DATA, READ_CHUNK, RpcData } from '../../vendor/packages/dk-session/src/rpcdata.ts';

const size = 0x45a;
const fileSize = BACKUP_HEADER + size + BACKUP_FOOTER;
const text = new TextDecoder('windows-1252');

function bankRoute(bank) {
  if (!Number.isInteger(bank) || bank < 0 || bank >= 8) throw Error('Invalid preset bank.');
  return '/soundbanks/' + bank;
}

function path(bank, slot) {
  if (!Number.isInteger(slot) || slot < 0 || slot >= 256)
    throw Error('Invalid preset slot.');
  return new TextEncoder().encode(`${bankRoute(bank)}/${slot + 1}\0`);
}

function header(bank, slot) {
  // Backup v2, DT2, OS 1.17 build 0082, sound record v3, no compression.
  return concat(be32(0xac11d303), Uint8Array.of(2, 0, 4, 0, 16), be32(0x30303832),
    be32(3), be32(3), be32(bank * 256 + slot), be32(size), Uint8Array.of(0, 12));
}

export class SoundBanks {
  constructor(session) {
    this.session = session;
    this.data = new RpcData(session, {timeoutMs: 10000});
  }

  async request(type, payload, min) {
    const reply = await this.session.rpc(type, payload, 10000);
    if (reply[0] !== 1 || reply.length < min + 1) throw Error('Digitakt II preset transfer failed.');
    return reply.subarray(1);
  }

  async list(bank, first = 0, count = 256) {
    // ListData uses one-based indices with an exclusive upper bound.
    if (!Number.isInteger(first) || !Number.isInteger(count) || first < 0 ||
        count < 1 || first + count > 256) throw Error('Invalid preset range.');
    const b = await this.request(DATA.LIST,
      concat(new TextEncoder().encode(bankRoute(bank) + '\0'), be32(first + 1), be32(first + count + 1), Uint8Array.of(0)), 12);
    if (u32(b, 8) !== count) throw Error('Incomplete preset bank.');
    const rows = [];
    let at = 12;
    for (let slot = first; slot < first + count; slot++) {
      const end = b.indexOf(0, at);
      if (end < 0 || end + 15 > b.length || b[end + 2] !== 2 ||
          u32(b, end + 3) !== slot + 1 || u32(b, end + 7) !== size || b[end + 13] > 1)
        throw Error('Invalid preset bank.');
      const name = text.decode(b.subarray(at, end));
      rows.push({slot, name, exists: b[end + 13] === 1 || !!name});
      at = end + 15;
    }
    return rows;
  }

  async read(bank, slot) {
    const reply = await this.request(DATA.READ_OPEN,
      concat(path(bank, slot), be32(READ_CHUNK), Uint8Array.of(0)), 9);
    const job = u32(reply, 0);
    try {
      const {data, complete} = await this.data.readPartial(job, 1);
      const raw = data.slice(BACKUP_HEADER, -BACKUP_FOOTER);
      const footer = data.length - BACKUP_FOOTER;
      if (!complete || data.length !== fileSize || u32(data, 0) !== 0xac11d303 ||
          u32(data, 13) !== 3 || u32(data, 21) !== bank * 256 + slot ||
          u32(data, 25) !== size || u32(data, footer) !== fwCrc(raw) ||
          u32(data, footer + 4) !== size || u32(data, footer + 8) !== 0xaaa1daaa)
        throw Error('Invalid preset backup.');
      return raw;
    } finally {
      await this.data.readClose(job);
    }
  }

  async write(bank, slot, bytes) {
    const route = path(bank, slot);
    if (!(bytes instanceof Uint8Array) || bytes.length !== size || u32(bytes, 0) !== 3 ||
        u32(bytes, 5) !== 0xbeefbace || u32(bytes, size - 4) !== 0xbacef00c)
      throw Error('Invalid Digitakt II preset.');
    const body = concat(header(bank, slot), bytes);
    const footer = concat(be32(fwCrc(bytes)), be32(size), be32(0xaaa1daaa));
    // Recheck the destination immediately before opening the write job.
    if ((await this.list(bank, slot, 1))[0].exists) throw Error('Preset slot is occupied.');
    const reply = await this.request(DATA.WRITE_OPEN, concat(be32(fileSize), route), 4);
    const job = u32(reply, 0);
    // Keep the footer in its own chunk as required by the stock stream writer.
    await this.data.writePartial(job, 0, body);
    await this.data.writePartial(job, 1, footer);
    await this.data.writeClose(job);
  }
}
