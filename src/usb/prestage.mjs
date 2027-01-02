// Use only with the paired DigiDuo 0.1.3 first-boot importer.
// Store the nine files as a single native mono sample. A byte becomes a signed
// 16-bit frame in [-128,127], so previewing the temporary file stays quiet.
export const setupPath = '/TKT/SETUP-V1';

export function stagedBanks(plan) {
  const parts = [...plan.store.values()];
  if (parts.length !== 9 || parts.some(p => !p.length)) throw Error('Incomplete installation package.');
  const bytes = parts.reduce((sum, p) => sum + p.length, 0);
  const data = new Uint8Array(64 + 2 * bytes);
  const view = new DataView(data.buffer);
  view.setUint32(4, 2 * bytes);
  view.setUint32(8, 48000);
  data[20] = 127;
  let pos = 64;
  for (const part of parts) {
    for (const byte of part) {
      view.setInt16(pos, byte - 128);
      pos += 2;
    }
  }
  return [...plan.banks, {path: setupPath, data}];
}
