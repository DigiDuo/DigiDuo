import { DkSession } from '../../vendor/packages/dk-session/src/dkupload-core.ts';
import { listPorts, requestAccess, WebMidiTransport } from '../../vendor/apps/web/src/modules/webmidi.ts';

export function ports(access) {
  const { inputs, outputs } = listPorts(access);
  const match = (p) => p.state === 'connected' && /\bDigitakt II\b/i.test(p.name);
  const ins = inputs.filter(match),
    outs = outputs.filter(match);
  if (ins.length !== 1 || outs.length !== 1)
    throw Error('Connect exactly one Digitakt II in USB MIDI mode. Close other MIDI apps.');
  return [ins[0], outs[0]];
}

export async function openSession() {
  const access = await requestAccess();
  const pair = ports(access);
  const transport = await WebMidiTransport.open(...pair, access);
  function same() {
    let current;
    try { current = ports(access); }
    catch (error) { throw Object.assign(error, { reconnecting: true }); }
    if (current.some((p, i) => p.id !== pair[i].id || p.name !== pair[i].name))
      throw Object.assign(Error('USB port changed. Check the Digitakt II again.'), { changedPort: true });
  }
  const session = new DkSession(
    {
      send(msg) {
        same();
        transport.send(msg);
      },
      recv: transport.recv.bind(transport),
      async recover() {
        same();
        await transport.recover();
      },
    },
    { timeoutMs: 5000, retries: 0 },
  );
  return { session, transport, same };
}
