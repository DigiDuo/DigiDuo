import assert from 'node:assert/strict';
import { installMode } from '../src/usb/install.mjs';
import { currentImage, priorImages, samples } from '../src/usb/finish.mjs';

const previous = '01f955ba3a2f4ce3';
const session = {
  info: () => ({
    port: 'dt2', runtime: 3335, image_id: previous,
    fw_id: '26c22f6652625ac2', card_state: 1,
  }),
  rpc: type => new TextEncoder().encode(type === 1 ? '\0Digitakt II\0' : '1.17\0'),
};
const device = fields => ({...session, info: () => ({...session.info(), ...fields})});
// Append every new release or hardware trial here before distributing it.
// Keep this independent of the installer so a dropped ID fails the build.
const supported = [
  'fc112a71c5dcc0d0',
  '19116c260e58af58',
  '7be58ba7d88b90d5',
  '519d3d8c413a4c7b',
  '24db7aa837cf40c0',
  'd3972e27f6e5dfd6',
  '3c1d0251694ddaa7', 'cb7480a7ae35a4fa', 'ec8ad796ded4a4a0',
  'e8aa508bdf4b1724', 'ad0e491d5ab8d290', '109e53357f483acd',
  '65a06c2ebfe02f1d', '2e10bd6e411a9dc0', '458ede948240bc18',
  '3c9ca53d7082bd92', '0384f5c0d3d49c3e', 'fca9b2d3a417daec',
  '53c9a3b24c422937', previous, '66bf67b835cc7f49',
];
assert.deepEqual([currentImage, ...priorImages].sort(), [...supported].sort(),
  'USB upgrade coverage changed. Preserve earlier builds and register new images.');
for (const image_id of supported)
  assert.equal(await installMode(device({image_id})), image_id === currentImage ? true : 'update', image_id);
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
