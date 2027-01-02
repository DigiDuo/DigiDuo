import assert from 'node:assert/strict';
import { installMode } from '../src/usb/install.mjs';
import { currentImage, priorImages, samples, startupReady } from '../src/usb/finish.mjs';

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
  '9e1f58246bdcbfbb',
  'e201e4f83af60bd6',
  '86aadd275da28b29',
  '47f0eed2ec2fe26f',
  'd81c25ab8053f4ee',
  'a336cea3d4c087f0',
  'bc7c4468061fea83',
  'e68838f822df5888',
  '94b158087ec654a0',
  '442426e627dfb35f',
  'bea3813c96d11141',
  '39c41d0c221ca5ab',
  '6a525d1ea28d41b7',
  '045ff1439b27132d',
  '699c52b7285948c3',
  'be9b356cfcb02c62',
  '91307208fd32dc8e',
  '389baf6aa70a62f1',
  'b1e94130f1026523',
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

// The device retains an unloaded diagnostic slot alongside the five machines.
const active = Array.from({length:5}, () => ({state:'ACTIVE', result:0}));
const unloaded = {state:'UNLOADED', result:0};
const loaded = ['fm-tone','fm-drum','wavetone','swarmer','xfade'].map((id, i) =>
  ({name:'tkt/' + id, types:[16 + i], faults:0, guard_off:false}));
const ready = (states, modules = loaded) => startupReady({
  loadStates: () => states,
  modules: () => modules,
  rpc(type) {
    assert.equal(type, 0x28);
    return new Uint8Array(9);
  },
});
assert(await ready([...active, unloaded]));
assert(!await ready([...active.slice(1), unloaded]));
assert(!await ready([...active, {...unloaded, result:1}]));
assert(!await ready([...active, {state:'DSP_LOADING', result:0}]));
assert(!await ready([...active, active[0]]));
assert(!await ready([...active, unloaded], loaded.slice(1)));
assert(!await ready([...active, unloaded], [{...loaded[0], faults:1}, ...loaded.slice(1)]));
