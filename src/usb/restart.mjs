import { identify, currentImage, startupReady } from './finish.mjs';

// An upgrade ACK precedes the instrument's confirmation prompt. Keep probing
// read-only endpoints. A stale response must never authorize the next stage.
export async function waitImage(session, target, recover, {
  now = Date.now, pause = () => new Promise(resolve => setTimeout(resolve, 500)),
  timeout = 150000, progress,
} = {}) {
  const until = now() + timeout;
  while (now() < until) {
    try {
      await recover();
      const info = await identify(session, true);
      if (target === 'stock' && info === null) return;
      if (target === 'maintenance' && info?.image_id === '4b4a90f14f97ab76' && info.safe_mode) return;
      if (info?.image_id === currentImage) {
        if (target === 'DigiDuo') return;
        if (target === 'ready') {
          if (info.safe_mode) progress?.('Waiting for DigiDuo to start');
          else if (await startupReady(session, progress)) return;
        }
      }
    } catch (error) {
      if (error.changedPort) throw error;
      // A port can disappear in the middle of a read. Web MIDI may give
      // a plain Error until the same port comes back after restart.
      if (target !== 'ready' && target !== 'stock' &&
          !['timeout', 'link'].includes(error.kind) && !error.reconnecting)
        throw error;
    }
    await pause();
  }
  throw Error('Restart not confirmed. Check the instrument screen, then reconnect.');
}
