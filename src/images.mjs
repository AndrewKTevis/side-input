const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const MAX_PIXELS = 16777216;

function invalid(message, code = 'INVALID_IMAGE', status = 400) {
  throw Object.assign(new Error(message), { code, status });
}

function exifOrientation(buffer, start, end) {
  if (start + 14 > end || buffer.toString('ascii', start, start + 6) !== 'Exif\0\0') return 1;
  const tiff = start + 6;
  const order = buffer.toString('ascii', tiff, tiff + 2);
  if (order !== 'II' && order !== 'MM') return 1;
  const u16 = offset => order === 'II' ? buffer.readUInt16LE(offset) : buffer.readUInt16BE(offset);
  const u32 = offset => order === 'II' ? buffer.readUInt32LE(offset) : buffer.readUInt32BE(offset);
  if (u16(tiff + 2) !== 42) return 1;
  const ifd = tiff + u32(tiff + 4);
  if (ifd < tiff || ifd + 2 > end) return 1;
  const count = u16(ifd);
  if (count > 1024 || ifd + 2 + count * 12 > end) return 1;
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12;
    if (u16(entry) === 0x0112 && u16(entry + 2) === 3 && u32(entry + 4) === 1) {
      const orientation = u16(entry + 8);
      return orientation >= 1 && orientation <= 8 ? orientation : 1;
    }
  }
  return 1;
}

/** Inspect supported image headers, including JPEG EXIF orientation. This is not an image decoder. */
export function imageInfo(input) {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buffer.length > MAX_IMAGE_BYTES) invalid('The image may not exceed 12 MiB.', 'IMAGE_TOO_LARGE', 413);
  let mime, width, height;
  if (buffer.length >= 24 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) && buffer.toString('ascii', 12, 16) === 'IHDR') {
    mime = 'image/png'; width = buffer.readUInt32BE(16); height = buffer.readUInt32BE(20);
  } else if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') {
    mime = 'image/webp';
    for (let off = 12; off + 8 <= buffer.length;) {
      const type = buffer.toString('ascii', off, off + 4);
      const size = buffer.readUInt32LE(off + 4);
      const p = off + 8;
      if (p + size > buffer.length) break;
      if (type === 'VP8X' && size >= 10) {
        width = 1 + buffer.readUIntLE(p + 4, 3); height = 1 + buffer.readUIntLE(p + 7, 3); break;
      }
      if (type === 'VP8 ' && size >= 10 && buffer[p + 3] === 0x9d && buffer[p + 4] === 0x01 && buffer[p + 5] === 0x2a) {
        width = buffer.readUInt16LE(p + 6) & 0x3fff; height = buffer.readUInt16LE(p + 8) & 0x3fff; break;
      }
      if (type === 'VP8L' && size >= 5 && buffer[p] === 0x2f) {
        const bits = buffer.readUInt32LE(p + 1); width = (bits & 0x3fff) + 1; height = ((bits >>> 14) & 0x3fff) + 1; break;
      }
      off = p + size + (size & 1);
    }
  } else if (buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8) {
    mime = 'image/jpeg';
    let offset = 2, orientation = 1;
    while (offset + 4 <= buffer.length) {
      if (buffer[offset++] !== 0xff) continue;
      while (buffer[offset] === 0xff) offset++;
      const marker = buffer[offset++];
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > buffer.length) break;
      const length = buffer.readUInt16BE(offset);
      if (length < 2 || offset + length > buffer.length) break;
      if (marker === 0xe1) orientation = exifOrientation(buffer, offset + 2, offset + length);
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker) && length >= 7) {
        height = buffer.readUInt16BE(offset + 3); width = buffer.readUInt16BE(offset + 5);
      }
      offset += length;
    }
    if (orientation >= 5 && width && height) [width, height] = [height, width];
  }
  if (!mime || !width || !height) invalid('Choose a valid PNG, JPEG, or WebP image.');
  if (width > 8192 || height > 8192 || width * height > MAX_PIXELS) invalid('Crop the image to at most 8192 pixels per side and 16,777,216 pixels total.', 'IMAGE_DIMENSIONS');
  return { mime, width, height };
}
