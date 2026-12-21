// Worker が生成した共有画像をテストで検査する。
import { crc32, inflateSync } from 'node:zlib';

/** PNG を読み、フィルターを外した RGB の画素 (width × height × 3 バイト) を返す。検査値も確かめる。 */
export function decode(file) {
  const view = new DataView(file.buffer, file.byteOffset, file.length);
  if (view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a) throw new Error('PNG でない');
  let width = 0;
  let height = 0;
  let channels = 0;
  const data = [];
  const types = [];
  for (let at = 8; at < file.length; ) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(...file.subarray(at + 4, at + 8));
    const body = file.subarray(at + 8, at + 8 + length);
    if (view.getUint32(at + 8 + length) !== crc32(file.subarray(at + 4, at + 8 + length))) throw new Error(`${type} の検査値が合わない`);
    types.push(type);
    if (type === 'IHDR') {
      width = view.getUint32(at + 8);
      height = view.getUint32(at + 12);
      const [depth, color, , , interlace] = body.subarray(8);
      if (depth !== 8 || ![2, 6].includes(color) || interlace) throw new Error(`読めない形式 (深さ${depth}、色${color}、インターレース${interlace})`);
      channels = color === 6 ? 4 : 3;
    } else if (type === 'IDAT') data.push(body);
    at += 12 + length;
  }
  if (types.at(-1) !== 'IEND') throw new Error('IEND で終わっていない');
  // inflateSync は、zlib の検査値 (adler32) が合わなければ失敗する
  const raw = inflateSync(Buffer.concat(data));
  const stride = width * channels;
  if (raw.length !== (stride + 1) * height) throw new Error(`画素の量が合わない (${raw.length})`);
  const pixels = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    if (filter === 0) {
      const start = y * (stride + 1) + 1;
      pixels.set(raw.subarray(start, start + stride), y * stride);
      continue;
    }
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? pixels[y * stride + x - channels] : 0;
      const up = y ? pixels[(y - 1) * stride + x] : 0;
      const corner = y && x >= channels ? pixels[(y - 1) * stride + x - channels] : 0;
      const value = raw[y * (stride + 1) + 1 + x];
      let predicted = 0;
      if (filter === 1) predicted = left;
      else if (filter === 2) predicted = up;
      else if (filter === 3) predicted = (left + up) >> 1;
      else if (filter === 4) predicted = paeth(left, up, corner);
      else throw new Error(`知らないフィルター ${filter}`);
      pixels[y * stride + x] = (value + predicted) & 0xff;
    }
  }
  if (channels === 3) return { width, height, pixels, chunks: types };
  const rgb = new Uint8Array(width * height * 3);
  // 1200×630 の1枚につき約76万個の subarray を作らず、連続してコピーする。
  for (let src = 0, dst = 0; src < pixels.length; src += 4) {
    rgb[dst++] = pixels[src];
    rgb[dst++] = pixels[src + 1];
    rgb[dst++] = pixels[src + 2];
  }
  return { width, height, pixels: rgb, chunks: types };
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}
