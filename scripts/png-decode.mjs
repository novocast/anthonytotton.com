import zlib from 'node:zlib';

// Counterpart to png-encode.mjs's minimal encoder — decodes exactly the shape
// that encoder (and the surface-save-plugin.mjs dev endpoint, which uses the
// same encoder) ever produces: 8-bit RGB, colour type 2, one IDAT, filter
// type 0 (none) on every row. This is not a general PNG decoder; anything
// outside that shape throws rather than silently misreading bytes, since the
// only producers of files under public/surface/ are this repo's own scripts.

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * @param {Buffer} buffer
 * @returns {{ width: number, height: number, rgb: Uint8Array }}
 */
export function decodePNG(buffer) {
  if (!buffer.subarray(0, 8).equals(SIGNATURE)) throw new Error('decodePNG: not a PNG (bad signature)');
  let offset = 8;
  let width = null;
  let height = null;
  const idatChunks = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      const bitDepth = data[8];
      const colourType = data[9];
      if (bitDepth !== 8 || colourType !== 2) {
        throw new Error(`decodePNG: expected 8-bit RGB (colour type 2), got bitDepth=${bitDepth} colourType=${colourType}`);
      }
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset += 8 + length + 4; // length + type + data + crc
  }
  if (width === null || height === null) throw new Error('decodePNG: missing IHDR');
  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const stride = width * 3;
  const rgb = new Uint8Array(width * height * 3);
  for (let row = 0; row < height; row++) {
    const filterType = raw[row * (stride + 1)];
    if (filterType !== 0) throw new Error(`decodePNG: unsupported row filter type ${filterType} (expected 0)`);
    rgb.set(raw.subarray(row * (stride + 1) + 1, row * (stride + 1) + 1 + stride), row * stride);
  }
  return { width, height, rgb };
}
