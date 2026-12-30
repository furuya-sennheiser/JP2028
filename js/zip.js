// 最小的 ZIP 讀寫。寫出時不壓縮（照片本來就壓過），讀入時支援 Finder 重新壓縮過的檔案。

const TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

export class ZipWriter {
  constructor(date = new Date()) {
    this.parts = [];
    this.central = [];
    this.offset = 0;
    this.count = 0;
    this.time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
    this.date = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  }

  add(name, data) {
    const bytes = typeof data === 'string' ? enc.encode(data) : new Uint8Array(data);
    const nameBytes = enc.encode(name);
    const crc = crc32(bytes);
    const common = (v, at) => {
      v.setUint16(at, 20, true); // 需要的版本
      v.setUint16(at + 2, 0x0800, true); // 檔名是 UTF-8
      v.setUint16(at + 4, 0, true); // 不壓縮
      v.setUint16(at + 6, this.time, true);
      v.setUint16(at + 8, this.date, true);
      v.setUint32(at + 10, crc, true);
      v.setUint32(at + 14, bytes.length, true);
      v.setUint32(at + 18, bytes.length, true);
      v.setUint16(at + 22, nameBytes.length, true);
    };
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    common(local, 4);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true);
    cen.setUint16(4, 20, true);
    common(cen, 6);
    cen.setUint32(42, this.offset, true);
    // 先包成 Blob，讓瀏覽器有機會把內容移出 JS 記憶體
    this.parts.push(new Blob([local.buffer, nameBytes, bytes]));
    this.central.push(cen.buffer, nameBytes);
    this.offset += 30 + nameBytes.length + bytes.length;
    this.count += 1;
    if (this.offset > 0xfffffff0 || this.count > 0xfffe) throw new Error('照片總量超過單一檔案上限（4 GB）');
  }

  finish() {
    const size = this.central.reduce((n, p) => n + p.byteLength, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, this.count, true);
    end.setUint16(10, this.count, true);
    end.setUint32(12, size, true);
    end.setUint32(16, this.offset, true);
    return new Blob([...this.parts, ...this.central, end.buffer], { type: 'application/zip' });
  }
}

export async function openZip(blob) {
  const tailStart = Math.max(0, blob.size - 65557);
  const tail = new DataView(await blob.slice(tailStart).arrayBuffer());
  let at = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === 0x06054b50) { at = i; break; }
  }
  if (at < 0) throw new Error('檔案不完整，或不是行程包');
  const count = tail.getUint16(at + 10, true);
  const cenSize = tail.getUint32(at + 12, true);
  const cenOffset = tail.getUint32(at + 16, true);
  if (cenOffset === 0xffffffff || cenOffset + cenSize > blob.size) throw new Error('檔案不完整，請重新下載');
  const buf = await blob.slice(cenOffset, cenOffset + cenSize).arrayBuffer();
  const v = new DataView(buf);
  const entries = new Map();
  for (let i = 0, p = 0; i < count; i++) {
    if (v.getUint32(p, true) !== 0x02014b50) throw new Error('檔案不完整，請重新下載');
    const nameLen = v.getUint16(p + 28, true);
    const name = dec.decode(new Uint8Array(buf, p + 46, nameLen)).normalize('NFC');
    entries.set(name, {
      method: v.getUint16(p + 10, true),
      crc: v.getUint32(p + 16, true),
      size: v.getUint32(p + 20, true),
      offset: v.getUint32(p + 42, true),
    });
    p += 46 + nameLen + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  // Finder 重新壓縮時會多包一層資料夾
  const root = [...entries.keys()].find((n) => /(^|\/)trip\.json$/.test(n) && !n.startsWith('__MACOSX'));
  if (!root) throw new Error('這個檔案不是行程包');
  const prefix = root.slice(0, -'trip.json'.length);

  const read = async (name) => {
    const e = entries.get((prefix + name).normalize('NFC'));
    if (!e) throw new Error(`行程包缺少檔案：${name}`);
    const head = new DataView(await blob.slice(e.offset, e.offset + 30).arrayBuffer());
    const start = e.offset + 30 + head.getUint16(26, true) + head.getUint16(28, true);
    let part = blob.slice(start, start + e.size);
    if (e.method === 8) {
      part = await new Response(part.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
    } else if (e.method !== 0) throw new Error('不支援的壓縮格式');
    const out = await part.arrayBuffer();
    if (crc32(new Uint8Array(out)) !== e.crc) throw new Error(`檔案損壞：${name}`);
    return out;
  };
  return {
    has: (name) => entries.has((prefix + name).normalize('NFC')),
    read,
    json: async (name) => JSON.parse(dec.decode(await read(name))),
  };
}
