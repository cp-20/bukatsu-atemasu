// 共有画像に、その人の ○ × △ の並びを書きこむ。Worker と、画像を作るスクリプトの両方が使う。
//
// 部活ごとの画像は、上の部分 (見出し・部活の名前・判子) を先に作って圧縮しておく (public/og/<id>.top)。
// 共有されたときは、下の帯 (解答欄) だけをその場で描いて圧縮し、上の部分のうしろにつなぐ。
// PNG の中身は zlib の1本の流れで、上の部分を「全消去 (full flush)」で終えておくと、別に圧縮した続きをそのままつなげる。
// 画像を展開も描き直しもしないので、ライブラリが要らず、計算は帯のぶん (数ミリ秒) だけで済む。

/** 画像の寸法と、帯の中の解答欄の置き場所。scripts/og/template.html と合わせる。 */
export const CARD = {
  width: 1200,
  height: 630,
  bandY: 512, // ここから下が帯。上の部分は、この行より下に何も描かない
  x: 72, // 解答欄の左端
  y: 530, // 解答欄の上端
  cell: 56, // ます1つの幅と高さ (線の中心から中心まで)
  line: 2,
  paper: [243, 238, 225],
  rule: [172, 168, 158], // 紙の上に、墨を34%で重ねた色
  red: [199, 40, 30],
};

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** zlib の検査値。state に前の部分までの値を渡すと、続きから計算する。 */
export function adler32(bytes, state = 1) {
  let a = state & 0xffff;
  let b = state >>> 16;
  for (let i = 0; i < bytes.length; ) {
    // あふれる前に余りを取る (5552 は、32ビットに収まる最大の区切り)
    const end = Math.min(i + 5552, bytes.length);
    for (; i < end; i++) {
      a += bytes[i];
      b += a;
    }
    a %= 65521;
    b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}

export function concat(...parts) {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** PNG のチャンク (長さ・種類・中身・検査値)。 */
export function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/**
 * 上の部分のファイルを作る。filtered は、行ごとのフィルターの印を付けた画素 (bandY 行ぶん)、
 * deflated は、それを full flush で終えた生の deflate。末尾の4バイトに、ここまでの検査値を付ける。
 */
export function packTop(filtered, deflated) {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, CARD.width);
  view.setUint32(4, CARD.height);
  header.set([8, 2, 0, 0, 0], 8); // 8ビットの RGB、インターレースなし
  const state = new Uint8Array(4);
  new DataView(state.buffer).setUint32(0, adler32(filtered));
  // 0x78 0x9c は zlib の見出し (deflate、32KB の窓)
  return concat(Uint8Array.from(SIGNATURE), chunk('IHDR', header), chunk('IDAT', concat(Uint8Array.of(0x78, 0x9c), deflated)), state);
}

async function deflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * 帯の画素。紙の色の上に、答えの数だけますを引き、赤ペンの印を置く。
 * sprites は { size, 0, 1, 2 }。印ごとの、濃さだけの絵 (size × size バイト)。
 */
export function drawBand(marks, sprites) {
  const { width, height, bandY, x, y, cell, line, paper, rule, red } = CARD;
  const stride = 1 + width * 3; // 行の先頭に、フィルターの印 (0 = そのまま) が1バイト付く
  const rows = height - bandY;
  const row = new Uint8Array(stride);
  for (let i = 0; i < width; i++) row.set(paper, 1 + i * 3);
  const band = new Uint8Array(stride * rows);
  for (let r = 0; r < rows; r++) band.set(row, r * stride);

  const top = y - bandY;
  const fill = (left, up, w, h, color) => {
    for (let r = up; r < up + h; r++) for (let c = left; c < left + w; c++) band.set(color, r * stride + 1 + c * 3);
  };
  const n = marks.length;
  fill(x, top, n * cell + line, line, rule);
  fill(x, top + cell, n * cell + line, line, rule);
  for (let i = 0; i <= n; i++) fill(x + i * cell, top, line, cell + line, rule);

  const inset = (cell + line - sprites.size) / 2;
  for (let i = 0; i < n; i++) {
    const mask = sprites[marks[i]];
    for (let r = 0; r < sprites.size; r++) {
      for (let c = 0; c < sprites.size; c++) {
        const alpha = mask[r * sprites.size + c];
        if (!alpha) continue;
        const at = (top + inset + r) * stride + 1 + (x + i * cell + inset + c) * 3;
        for (let k = 0; k < 3; k++) band[at + k] = Math.round(paper[k] + ((red[k] - paper[k]) * alpha) / 255);
      }
    }
  }
  return band;
}

/** 上の部分 (packTop の出力) に、答えの並びを描いた帯をつないで、1枚の PNG にする。 */
export async function composeCard(top, marks, sprites) {
  const head = top.subarray(0, top.length - 4);
  const state = new DataView(top.buffer, top.byteOffset + top.length - 4, 4).getUint32(0);
  const band = drawBand(marks, sprites);
  const tail = new Uint8Array(4);
  new DataView(tail.buffer).setUint32(0, adler32(band, state));
  return concat(head, chunk('IDAT', concat(await deflateRaw(band), tail)), chunk('IEND', new Uint8Array(0)));
}

/** card-sprites.json (base64) を、描くときの形に直す。 */
export function loadSprites(json) {
  const bytes = (text) => Uint8Array.from(atob(text), (ch) => ch.charCodeAt(0));
  return { size: json.size, 0: bytes(json[0]), 1: bytes(json[1]), 2: bytes(json[2]) };
}
