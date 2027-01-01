import assert from 'node:assert/strict';
import { installMode } from '../src/usb/install.mjs';
import { currentImage, samples } from '../src/usb/finish.mjs';

const previous = '01f955ba3a2f4ce3';
const session = {
  info: () => ({
    port: 'dt2', runtime: 3335, image_id: previous,
    fw_id: '26c22f6652625ac2', card_state: 1,
  }),
  rpc: type => new TextEncoder().encode(type === 1 ? '\0Digitakt II\0' : '1.17\0'),
};
const device = fields => ({...session, info: () => ({...session.info(), ...fields})});
for (const image_id of [previous, '53c9a3b24c422937', '3c9ca53d7082bd92'])
  assert.equal(await installMode(device({image_id})), 'update');
assert.equal(await installMode(device({image_id: currentImage})), true);
for (const fields of [{image_id: 'unknown'}, {fw_id: null}, {runtime: 0}])
  await assert.rejects(installMode(device(fields)), /doesn’t recognise/);
await assert.rejects(installMode(device({card_read_only: true})), /storage/);

// A timeout may retry the read only if the original update source still answers.
for (const image_id of [previous, '3c9ca53d7082bd92', currentImage]) {
  let reads = 0;
  const source = device({image_id});
  source.rpc = type => {
    assert.equal(type, 0x28);
    if (++reads === 1) throw Object.assign(Error('timeout'), {kind: 'timeout'});
    throw Error('retried');
  };
  const plan = {hash: () => 0, banks: [{path: '/test', data: new Uint8Array(8)}]};
  const same = image_id === previous;
  await assert.rejects(samples(source, plan, () => {}, false, previous),
    same ? /retried/ : /Device changed/);
  assert.equal(reads, same ? 2 : 1);
}
