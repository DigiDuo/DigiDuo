import { verifiedLibrary } from './library.mjs';
import { installMode, install, prepare } from './install.mjs';
import { openSession } from './connection.mjs';
import { recovery } from './restore.mjs';
import { waitImage } from './restart.mjs';
export { ports } from './connection.mjs';
export { images } from './restore.mjs';

export async function connect(source) {
  const { session, transport, same } = await openSession();
  const close = () => transport.close();
  async function wait(target, options) {
    await waitImage(session, target, async () => {
      same();
      await transport.recover();
      same();
    }, options);
  }
  try {
    if (source) {
      const first = await recovery(session, source);
      return {
        stage: first.stage, close,
        async restore(progress, review, keep = false) {
          let state = first;
          if (state.stage !== 'maintenance') {
            await state.run(progress);
            progress('Waiting for maintenance OS');
            await wait('maintenance');
            state = await recovery(session, source);
            if (state.stage !== 'maintenance') throw Error('Maintenance OS not confirmed.');
          }
          const result = keep ? await state.stockOnly(progress) : await state.run(progress, review);
          progress('Waiting for stock OS 1.17');
          try {
            await wait('stock', { timeout: 30000 });
            return { result, confirmed: true };
          } catch {
            // The restore was sent. Do not offer to resend it when USB cannot confirm startup.
            return { result, confirmed: false };
          }
        },
      };
    }
    const mode = await installMode(session);
    const resume = mode === true;
    return {
      resume, update: mode === 'update', close,
      async waitForStartup(progress) {
        // Installation is autonomous. A returning port is only for confirmation.
        await new Promise(resolve => setTimeout(resolve, 1500));
        await wait('ready', { progress });
      },
      async run(files, pins, wasm, progress, review, sounds, soundHash) {
        const plan = await prepare(files, pins, Uint8Array.from(atob(wasm), ch => ch.charCodeAt(0)));
        plan.sounds = await verifiedLibrary(sounds, soundHash);
        return install(session, plan, mode, progress, null, review);
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
