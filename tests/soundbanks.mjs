import assert from 'node:assert/strict';
import { SoundBanks } from '../src/usb/soundbanks.mjs';
import { be32, concat } from '../vendor/packages/dk-session/src/dkupload-core.ts';
import { fwCrc } from '../vendor/packages/dk-session/src/backup-file.ts';

// Reproduce the stock 1.17 Data API for the final slot in bank H.
const hex = value => Buffer.from(value, 'hex');
const preset = new Uint8Array(0x45a);
preset.set(hex('0000000300beefbace00000003'));
preset.set(hex('bacef00c'), preset.length - 4);
const body = concat(hex('ac11d3030200040010303038320000000300000003000007ff0000045a000c'), preset);
const footer = concat(be32(fwCrc(preset)), hex('0000045aaaa1daaa'));
const job = be32(7);
const bank = Buffer.from('/soundbanks/7\0');
const slot = Buffer.from('/soundbanks/7/256\0');
const queue = [];
const banks = new SoundBanks({
  rpc(type, payload) {
    const [command, expected, reply] = queue.shift();
    assert.equal(type, command);
    assert.deepEqual(Buffer.from(payload), Buffer.from(expected));
    return concat(Uint8Array.of(1), reply);
  },
});

await assert.rejects(banks.write(8, 0, preset), /bank/);
await assert.rejects(banks.write(0, -1, preset), /slot/);
await assert.rejects(banks.write(0, 256, preset), /slot/);
await assert.rejects(banks.write(7, 255, preset.slice(1)), /Invalid/);
await assert.rejects(banks.read(0), /slot/);

function listing(row) {
  queue.push([0x53, concat(bank, be32(256), be32(257), Uint8Array.of(0)),
    concat(be32(256), be32(257), be32(1), hex(row))]);
}
listing('000002000001000000045a007e0101');
await assert.rejects(banks.write(7, 255, preset), /occupied/);
listing('000002000000ff0000045a007e0001');
await assert.rejects(banks.write(7, 255, preset), /Invalid/);

listing('000002000001000000045a007e0001');
queue.push([0x57, concat(be32(0x485), slot), job]);
for (const [seq, part] of [body, footer].entries()) {
  queue.push([0x58, concat(job, be32(seq), be32(fwCrc(part)), be32(part.length), part),
    concat(job, be32(seq), be32(part.length))]);
}
queue.push([0x59, concat(job, be32(0)), job]);
await banks.write(7, 255, preset);
listing('c5000002000001000000045a007e0101');
assert.deepEqual(await banks.list(7, 255, 1), [{slot: 255, name: 'Å', exists: true}]);

function read(file) {
  queue.push(
    [0x54, concat(slot, hex('0000400000')), concat(job, hex('0000400000'))],
    [0x55, concat(job, be32(1)), concat(job, be32(1), hex('000003e801'), be32(fwCrc(file)), be32(file.length), file)],
    [0x56, job, job],
  );
}
read(concat(body, footer));
assert.deepEqual(await banks.read(7, 255), preset);
const damaged = concat(body, footer);
damaged[51] ^= 1;
read(damaged);
await assert.rejects(banks.read(7, 255), /Invalid/);
assert.equal(queue.length, 0);
