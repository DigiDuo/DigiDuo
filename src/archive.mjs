const encoder = new TextEncoder();
const crcTable = Uint32Array.from({ length: 256 }, (_, b) => {
  let value = b;
  for (let j = 0; j < 8; j++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value;
});

export function crc32(input) {
  let crc = 0xffffffff;
  for (const b of input) crc = (crc >>> 8) ^ crcTable[(crc ^ b) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}

// Deterministic stored ZIP. No filesystem attributes, timestamps from disk,
// account names, comments, extra fields, or input file names.
export function zip(entries) {
  const names = new Set();
  const files = entries.map(({ name, data }) => {
    if (
      names.has(name) ||
      (name !== '.nojekyll' && name !== 'DigiDuo Firmware v0.1.2.syx' && name !== 'Finish DigiDuo Setup.html' && !name.split('/').every((p) => /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(p)))
    ) {
      throw Error('Invalid output name');
    }
    names.add(name);
    return { name: encoder.encode(name), data, crc: crc32(data) };
  });
  const size = files.reduce((v, f) => v + 76 + 2 * f.name.length + f.data.length, 22);
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  let at = 0;
  const u16 = (v) => {
    view.setUint16(at, v, true);
    at += 2;
  };
  const u32 = (v) => {
    view.setUint32(at, v, true);
    at += 4;
  };
  const append = (v) => {
    bytes.set(v, at);
    at += v.length;
  };
  function header(f) {
    u16(20);
    u16(2048);
    u16(0); // ZIP 2.0, UTF-8, stored
    u16(0);
    u16(33); // 1980-01-01, the earliest DOS date
    u32(f.crc);
    u32(f.data.length);
    u32(f.data.length);
    u16(f.name.length);
    u16(0);
  }
  for (const f of files) {
    f.start = at;
    u32(0x04034b50);
    header(f);
    append(f.name);
    append(f.data);
  }
  const directory = at;
  for (const f of files) {
    u32(0x02014b50);
    u16(20);
    header(f);
    u16(0);
    u16(0);
    u16(0);
    u32(0);
    u32(f.start);
    append(f.name);
  }
  const length = at - directory;
  u32(0x06054b50);
  u16(0);
  u16(0);
  u16(files.length);
  u16(files.length);
  u32(length);
  u32(directory);
  u16(0);
  if (at !== size) throw Error('Unexpected ZIP length');
  return bytes;
}

export async function inflate(bytes, format, size) {
  // A file:// WebKit worker can fail to read its own temporary Blob.
  // Stream the verified byte array directly. Small chunks also bound
  // decompressor output between the size checks for untrusted ZIPs.
  let position = 0;
  const source = new ReadableStream({
    pull(controller) {
      const end = Math.min(position + 1024, bytes.length);
      if (position < end) controller.enqueue(bytes.subarray(position, end));
      position = end;
      if (end === bytes.length) controller.close();
    },
  });
  const stream = source.pipeThrough(new DecompressionStream(format));
  const reader = stream.getReader();
  const out = new Uint8Array(size);
  let at = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (at + value.length > size) throw Error('Oversized stream');
      out.set(value, at);
      at += value.length;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  if (at !== size) throw Error('Truncated stream');
  return out;
}

// Only decompress the single .syx entry. Untrusted paths never become
// filesystem paths, HTML, output names or URLs. Support stored and deflated
// stock distributions, including ZIPs with an outer folder and a readme.
async function readZip(bytes, acceptedSizes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const u16 = (at) => v.getUint16(at, true);
  const u32 = (at) => v.getUint32(at, true);
  const require = (ok) => {
    if (!ok) throw Error('zip');
  };
  let e = bytes.length - 22;
  const min = Math.max(0, e - 65535);
  while (e >= min && (u32(e) !== 0x06054b50 || e + 22 + u16(e + 20) !== bytes.length)) e--;
  require(e >= min && !u32(e + 4));
  const count = u16(e + 10);
  require(count > 0 && count <= 256 && u16(e + 8) === count);
  const directory = u32(e + 16);
  require(directory + u32(e + 12) === e);
  let pos = directory;
  const syx = [];
  for (let i = 0; i < count; i++) {
    require(pos + 46 <= e && u32(pos) === 0x02014b50 && !u16(pos + 34));
    const n = u16(pos + 28);
    const end = pos + 46 + n + u16(pos + 30) + u16(pos + 32);
    require(n > 0 && n <= 4096 && end <= e);
    const name = new TextDecoder().decode(bytes.subarray(pos + 46, pos + 46 + n));
    const leaf = name.split('/').at(-1);
    if (/\.syx$/i.test(leaf) && !leaf.startsWith('._')) {
      require(!/[\\:\0]/.test(name) && !name.split('/').some((x) => !x || x === '..' || x === '.'));
      syx.push(pos);
    }
    pos = end;
  }
  require(pos === e && syx.length === 1);
  const c = syx[0],
    local = u32(c + 42),
    flags = u16(c + 8),
    method = u16(c + 10);
  const packed = u32(c + 20),
    size = u32(c + 24),
    crc = u32(c + 16);
  require(local + 30 <= directory && u32(local) === 0x04034b50 && (flags & ~0x80e) === 0);
  require(u16(local + 6) === flags && u16(local + 8) === method && (method === 0 || method === 8));
  require(acceptedSizes.includes(size) && packed > 0);
  const len = u16(local + 26);
  const start = local + 30 + len + u16(local + 28);
  require(start + packed <= directory && u16(c + 28) === len);
  for (let i = 0; i < len; i++) require(bytes[local + 30 + i] === bytes[c + 46 + i]);
  if (!(flags & 8))
    require(u32(local + 14) === crc && u32(local + 18) === packed && u32(local + 22) === size);
  const content = bytes.subarray(start, start + packed);
  const data = method === 8 ? await inflate(content, 'deflate-raw', size) : content;
  require(data.length === size && crc32(data) === crc);
  return data.slice();
}

export async function sha256(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function selectedFile(file, inputs) {
  if (!file.size || file.size > 16 * 1024 * 1024) throw Error('size');
  const source = new Uint8Array(await file.arrayBuffer());
  if (source[0] === 80 && source[1] === 75) {
    try {
      return await readZip(
        source,
        inputs.map((s) => s.size),
      );
    } catch {
      throw Error('zip');
    }
  }
  if (!inputs.some((s) => s.size === source.length)) throw Error('size');
  return source;
}

export async function identify(bytes, inputs) {
  const index = inputs.findIndex((input) => input.size === bytes.length);
  if (index < 0 || (await sha256(bytes)) !== inputs[index].sha256) throw Error('hash');
  return index;
}
