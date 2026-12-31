// Source texture (.vtf 7.0-7.5) to RGBA pixels: DXT1/3/5 and the common uncompressed formats.
const FORMATS = {
  0: { bytes: 4, order: [0, 1, 2, 3] }, 1: { bytes: 4, order: [3, 2, 1, 0] },
  2: { bytes: 3, order: [0, 1, 2] }, 3: { bytes: 3, order: [2, 1, 0] },
  12: { bytes: 4, order: [2, 1, 0, 3] },
  13: { block: 8 }, 14: { block: 16 }, 15: { block: 16 }, 20: { block: 8 }
};

function decodeBlocks(src, width, height, format) {
  const out = new Uint8Array(width * height * 4);
  const size = FORMATS[format].block;
  const view = new DataView(src.buffer, src.byteOffset, src.byteLength);
  const colors = new Uint8Array(16), alphas = new Uint8Array(8);
  let offset = 0;
  for (let by = 0; by < height; by += 4) {
    for (let bx = 0; bx < width; bx += 4, offset += size) {
      const c = offset + size - 8;
      const c0 = view.getUint16(c, true), c1 = view.getUint16(c + 2, true), bits = view.getUint32(c + 4, true);
      for (let i = 0; i < 2; i++) {
        const v = i ? c1 : c0;
        colors.set([((v >> 11) * 527 + 23) >> 6, (((v >> 5) & 63) * 259 + 33) >> 6, ((v & 31) * 527 + 23) >> 6, 255], i * 4);
      }
      const opaque = size === 16 || c0 > c1;
      for (let k = 0; k < 3; k++) {
        colors[8 + k] = opaque ? (2 * colors[k] + colors[4 + k]) / 3 : (colors[k] + colors[4 + k]) / 2;
        colors[12 + k] = opaque ? (colors[k] + 2 * colors[4 + k]) / 3 : 0;
      }
      colors[11] = 255; colors[15] = opaque ? 255 : 0;
      let alphaBits = 0n;
      if (format === 15) {
        const a0 = src[offset], a1 = src[offset + 1];
        alphas[0] = a0; alphas[1] = a1;
        for (let i = 1; i < 7; i++) alphas[i + 1] = a0 > a1 ? ((7 - i) * a0 + i * a1) / 7 : i < 5 ? ((5 - i) * a0 + i * a1) / 5 : i === 5 ? 0 : 255;
        alphaBits = view.getBigUint64(offset, true) >> 16n;
      }
      for (let p = 0; p < 16; p++) {
        const x = bx + (p & 3), y = by + (p >> 2);
        if (x >= width || y >= height) continue;
        const o = (y * width + x) * 4, ci = ((bits >>> (p * 2)) & 3) * 4;
        out[o] = colors[ci]; out[o + 1] = colors[ci + 1]; out[o + 2] = colors[ci + 2];
        out[o + 3] = format === 15 ? alphas[Number((alphaBits >> BigInt(p * 3)) & 7n)]
          : format === 14 ? ((src[offset + (p >> 1)] >> ((p & 1) * 4)) & 15) * 17
          : colors[ci + 3];
      }
    }
  }
  return out;
}

/** Returns { width, height, data } using the largest mip no wider than maxSize. */
export function decodeVTF(buffer, { maxSize = 1024, frame = 0 } = {}) {
  const bytes = new Uint8Array(buffer), view = new DataView(buffer);
  if (view.getUint32(0, true) !== 0x00465456) throw new Error('Not a VTF texture.');
  const minor = view.getUint32(8, true), headerSize = view.getUint32(12, true);
  const width = view.getUint16(16, true), height = view.getUint16(18, true), frames = view.getUint16(24, true) || 1;
  const format = view.getInt32(52, true), mips = view.getUint8(56);
  const info = FORMATS[format];
  if (!info) throw new Error('Unsupported VTF image format ' + format);
  const sizeOf = (w, h) => info.block ? Math.ceil(w / 4) * Math.ceil(h / 4) * info.block : w * h * info.bytes;
  let start = 0;
  if (minor >= 3) {
    for (let i = 0, n = view.getUint32(68, true); i < n; i++) {
      if (bytes[80 + i * 8] === 0x30) start = view.getUint32(84 + i * 8, true);
    }
  } else {
    const lowW = view.getUint8(61), lowH = view.getUint8(62);
    start = headerSize + (lowW && lowH ? Math.ceil(lowW / 4) * Math.ceil(lowH / 4) * 8 : 0);
  }
  // Mips are stored smallest first.
  let level = 0;
  while (level < mips - 1 && Math.max(width >> level, height >> level) > maxSize) level++;
  for (let m = mips - 1; m > level; m--) start += sizeOf(Math.max(1, width >> m), Math.max(1, height >> m)) * frames;
  const w = Math.max(1, width >> level), h = Math.max(1, height >> level);
  start += sizeOf(w, h) * (frame % frames);
  const src = bytes.subarray(start, start + sizeOf(w, h));
  if (src.length < sizeOf(w, h)) throw new Error('VTF file is truncated.');
  if (info.block) return { width: w, height: h, frames, data: decodeBlocks(src, w, h, format) };
  const data = new Uint8Array(w * h * 4).fill(255);
  for (let p = 0; p < w * h; p++) info.order.forEach((channel, i) => { data[p * 4 + channel] = src[p * info.bytes + i]; });
  return { width: w, height: h, frames, data };
}
