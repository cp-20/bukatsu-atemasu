// resvg の不透明な RGBA 画素をそのまま PNG にする。平坦な紙面は行フィルターなしで十分縮む。
import { Buffer } from 'node:buffer';
import { constants, crc32, deflateSync } from 'node:zlib';
import { CARD } from './metadata.js';

function chunk(type, data) {
  const bytes = Buffer.alloc(12 + data.length);
  bytes.writeUInt32BE(data.length);
  bytes.write(type, 4);
  bytes.set(data, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}

const header = Buffer.alloc(13);
header.writeUInt32BE(CARD.width);
header.writeUInt32BE(CARD.height, 4);
header.set([8, 6], 8); // 8ビット RGBA
const start = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header)]);
const end = chunk('IEND', Buffer.alloc(0));
const stride = CARD.width * 4;

function rows(pixels) {
  const height = pixels.length / stride;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw.set(pixels.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  return raw;
}

// あるあるは本文を保存せず1度で圧縮する。
export function png(pixels) {
  return Buffer.concat([start, chunk('IDAT', deflateSync(rows(pixels), { level: 3 })), end]);
}

// 結果は、部名までの圧縮済みの行に解答欄をつなぐ。zlib の検査値だけ引き継ぐ。
function adler32(data) {
  let a = 1;
  let b = 0;
  for (let i = 0; i < data.length;) {
    const until = Math.min(i + 5552, data.length);
    while (i < until) {
      a += data[i++];
      b += a;
    }
    a %= 65521;
    b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}

// 先頭4バイトは解答欄のチェックサムを計算するための途中値。残りはそのまま PNG に挿入できる。
export function compressTop(pixels, level = 3) {
  const raw = rows(pixels);
  const bytes = deflateSync(raw, { level, finishFlush: constants.Z_FULL_FLUSH });
  const state = Buffer.alloc(4);
  state.writeUInt32BE(adler32(raw));
  return Buffer.concat([state, chunk('IDAT', bytes)]);
}

export function validTop(top) {
  return top.length > 16 && top.readUInt32BE(4) === top.length - 16 && top.toString('ascii', 8, 12) === 'IDAT'
    && crc32(top.subarray(8, -4)) === top.readUInt32BE(top.length - 4);
}

export function appendBand(top, pixels) {
  const raw = rows(pixels);
  // 上側に既にある zlib ヘッダーを除く。圧縮器の末尾の Adler-32 に上側の寄与を足せば、
  // 解答欄を JS でもう1度走査せずに結合後の検査値を得られる (adler32_combine)。
  const tail = deflateSync(raw, { level: 3 }).subarray(2);
  const topSum = top.readUInt32BE();
  const bandSum = tail.readUInt32BE(tail.length - 4);
  const extra = (topSum & 65535) + 65521 - 1;
  const a = (extra + (bandSum & 65535)) % 65521;
  const b = ((topSum >>> 16) + (bandSum >>> 16) + raw.length * extra) % 65521;
  tail.writeUInt32BE(((b << 16) | a) >>> 0, tail.length - 4);
  return Buffer.concat([start, top.subarray(4), chunk('IDAT', tail), end]);
}
