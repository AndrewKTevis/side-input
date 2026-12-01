import { deflateSync } from 'node:zlib';
import QRCode from '../vendor/qrcode/index.js';
import levels from '../vendor/qrcode/QRErrorCorrectLevel.js';

const QUIET_ZONE = 4;

function encode(text) {
  if (typeof text !== 'string' || !text.length || Buffer.byteLength(text) > 2048) {
    throw new TypeError('QR text must contain between 1 and 2048 UTF-8 bytes.');
  }
  const qr = new QRCode(-1, levels.M);
  // The bundled byte-mode encoder accepts binary strings, not Unicode strings.
  qr.addData(Buffer.from(text, 'utf8').toString('latin1'));
  qr.make();
  return qr;
}

/** QR assets are generated in memory from the same module matrix. */
export function qrSvg(text) {
  const qr = encode(text);
  const count = qr.getModuleCount();
  const quiet = QUIET_ZONE;
  let path = '';
  for (let y = 0; y < count; y++) {
    for (let x = 0; x < count; x++) {
      if (!qr.isDark(y, x)) continue;
      const first = x;
      while (x + 1 < count && qr.isDark(y, x + 1)) x++;
      const width = x - first + 1;
      path += `M${first + quiet},${y + quiet}h${width}v1h-${width}z`;
    }
  }
  const size = count + quiet * 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="256" height="256" role="img" aria-label="Device connection QR code" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#fff"/><path d="${path}" fill="#17252e"/></svg>`;
}

function pngChunk(name, data) {
  const type = Buffer.from(name, 'ascii');
  const chunk = Buffer.allocUnsafe(12 + data.length);
  chunk.writeUInt32BE(data.length);
  type.copy(chunk, 4); data.copy(chunk, 8);
  let crc = 0xffffffff;
  for (const value of chunk.subarray(4, -4)) {
    crc ^= value;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  chunk.writeUInt32BE((crc ^ 0xffffffff) >>> 0, chunk.length - 4);
  return chunk;
}

export function qrPng(text) {
  const qr = encode(text), count = qr.getModuleCount(), modules = count + QUIET_ZONE * 2;
  const scale = Math.max(2, Math.floor(320 / modules)), size = modules * scale, stride = size + 1;
  const raw = Buffer.alloc(size * stride, 0xff);
  for (let row = 0; row < size; row++) raw[row * stride] = 0;
  for (let y = 0; y < count; y++) for (let x = 0; x < count; x++) if (qr.isDark(y, x)) {
    for (let n = 0; n < scale; n++) {
      const start = ((y + QUIET_ZONE) * scale + n) * stride + 1 + (x + QUIET_ZONE) * scale;
      raw.fill(0, start, start + scale);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4); header[8] = 8;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]);
}
