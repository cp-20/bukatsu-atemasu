// 一覧にない部活も同じ紙面に描く。描画用の書体とWasmは画像を作るWorkerだけが使う。
import { Buffer } from 'node:buffer';
import { inflateSync } from 'node:zlib';
import stamps from './stamps.json' with { type: 'json' };
import { CARD, escapeHtml } from './metadata.js';
import { appendBand, compressTop, png, validTop } from './png.js';

const red = '#c7281e';
const paper = Buffer.from([243, 238, 225, 255]);
const masthead = `<text x="72" y="86" font-size="34" letter-spacing="1.36">中学の部活、当てます</text>
  <path d="M72 116h1056v5H72zM72 127h1056v2H72z"/>`;
const bandY = 530;
const parts = new Map();
function part(id) {
  if (!parts.has(id)) parts.set(id, inflateSync(Buffer.from(stamps[id], 'base64')));
  return parts.get(id);
}

// 紙の色を含めて不透明な部品。解答欄は隣のますと2pxの線を共有する。
function paste(dest, x, y, src, width, height, offset = 0, stride = width) {
  for (let i = 0; i < height; i++) {
    const start = (i * stride + offset) * 4;
    dest.set(src.subarray(start, start + width * 4), ((y + i) * CARD.width + x) * 4);
  }
}

function band(marks) {
  const size = marks.length > 18 ? 44 : 56;
  const y = (56 - size) / 2;
  const pixels = Buffer.alloc(CARD.width * (CARD.height - bandY) * 4, paper);
  const cells = part(size);
  for (let i = 0; i < marks.length; i++) {
    paste(pixels, 72 + i * size, y, cells, size + 2, size + 2, Number(marks[i]) * size, size * 3 + 2);
  }
  return pixels;
}

function verdict(name) {
  if (!name) return '<text x="72" y="297" font-size="74">追試まで、</text><text x="72" y="409" font-size="74">逃げ切った。</text>';
  // 全角で最大780px。英数字のぶんだけ下線も縮める。
  const units = [...name].reduce((n, ch) => n + (/[a-z0-9]/i.test(ch) ? 0.6 : 1), 0);
  const size = Math.min(188, Math.floor(780 / units));
  const underline = 345 + size * 0.48;
  return `<text x="72" y="211" font-size="46">あなたは中学のとき、</text>
    <text x="72" y="${332 + size * 0.36}" font-family="Zen Kurenaido" font-size="${size}" fill="${red}" stroke="${red}" stroke-width="${size * 0.02}">${escapeHtml(name)}</text>
    <path transform="translate(60 ${underline - 14}) scale(${(units * size + 24) / 200} 2.33)" d="M3 7C40 3.5 90 9.5 140 6 162 4.5 182 6.5 197 5" fill="none" stroke="${red}" stroke-width="3.5"/>
    <text x="72" y="490" font-size="46">でしたね</text>`;
}

// 初期候補はビルド時、あとから覚えた部名は最初のリクエストで同じ内容を作る。
export async function renderTop(env, url, name, level) {
  const faces = ['print'];
  if (name) faces.push([...name].every((ch) => stamps.chars.includes(ch)) ? 'clubs' : 'hand');
  const pixels = await render(env, url, faces, masthead + verdict(name), bandY);
  paste(pixels, 880, 204, part(name ? 'hit' : 'miss'), 268, 268);
  return compressTop(pixels, level);
}

async function storedTop(env, url, preset) {
  const res = await env.ASSETS.fetch(new Request(new URL(`/og/top/${preset}.bin`, url)));
  if (!res.ok) return;
  const stored = Buffer.from(await res.arrayBuffer());
  if (validTop(stored)) return stored;
}

// 同じ部活の別の回答なら解答欄だけを作る。公開状態は Worker がリクエストごとに確認する。
const tops = new Map();
export async function composeCard(env, url, name, marks, preset) {
  let top = tops.get(name);
  if (!top) {
    if (preset) top = await storedTop(env, url, preset);
    top ??= await renderTop(env, url, name);
    // 圧縮済みの上半分だけを直近32件まで保つ。投稿や回答は含まない。
    if (tops.size >= 32) tops.delete(tops.keys().next().value);
  }
  tops.delete(name);
  tops.set(name, top);
  return appendBand(top, band(marks));
}

const emoji = /[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\u20E3]/u;
let letters, words;

// 1〜5行を試す。単語の途中や句読点の直前を避け、行の長さをそろえる。
export function layoutPost(text) {
  letters ??= new Intl.Segmenter('ja');
  words ??= new Intl.Segmenter('ja', { granularity: 'word' });
  const parts = Array.from(letters.segment(text));
  const chars = parts.map((part) => part.segment);
  const breaks = new Set(Array.from(words.segment(text), (part) => part.index));
  const width = [0];
  for (const ch of chars) width.push(width.at(-1) + (emoji.test(ch) ? 1.3 : /^[a-z0-9 ]$/.test(ch) ? 0.67 : 1));
  let best;
  for (let count = 1; count <= Math.min(5, chars.length); count++) {
    const lines = [];
    let start = 0, longest = 0;
    for (let left = count; left > 0; left--) {
      const target = (width.at(-1) - width[start]) / left;
      let end = chars.length, score = Infinity;
      for (let i = start + 1; left > 1 && i <= chars.length - left + 1; i++) {
        const before = chars[i - 1], after = chars[i];
        let cost = Math.abs(width[i] - width[start] - target);
        if (/[、。!?」』)】ぁぃぅぇぉゃゅょっァィゥェォャュョッー]/.test(after) || /[「『(【]/.test(before)) cost += 20;
        if (!breaks.has(parts[i].index)) cost += 3;
        if (/[、。!?」』 ]/.test(before)) cost -= 2;
        else if (/[はをがにでとのもて]/.test(before)) cost -= 0.7;
        if (cost < score) { score = cost; end = i; }
      }
      lines.push(chars.slice(start, end).join(''));
      longest = Math.max(longest, width[end] - width[start]);
      start = end;
    }
    const size = Math.floor(Math.min(96, 1040 / longest, 324 / (1 + (count - 1) * 1.32)));
    if (!best || size > best.size * 1.15) best = { lines, size };
  }
  return best;
}

const postY = 240;
const headings = new Map();
let blank;

function postTitle(heading) {
  const titleSize = Math.min(64, Math.floor(1040 / [...heading].length));
  const end = 72 + titleSize * [...heading].length;
  return masthead + `<g font-family="Zen Kurenaido">
    <text x="72" y="210" font-size="${titleSize}" fill="${red}" stroke="${red}" stroke-width="1.4">${escapeHtml(heading)}</text>
    <path d="M70 228 Q${end / 2} 232 ${end} 226" fill="none" stroke="${red}" stroke-width="4"/>
  </g>`;
}

export async function renderPostTop(env, url, heading, level) {
  return compressTop(await render(env, url, ['print', 'hand'], postTitle(heading), postY), level);
}

export async function composePostCard(env, url, heading, text, preset) {
  const { lines, size } = layoutPost(text);
  const top = 414 - (lines.length - 1) * size * 0.66 + size * 0.36;
  const faces = ['print', 'hand'];
  if (emoji.test(text)) faces.push('emoji');
  const body = `<g font-family="Zen Kurenaido" font-size="${size}" stroke="#23201b" stroke-width="${size * 0.014}">
    ${lines.map((line, i) => `<text x="72" y="${top + size * i * 1.32}">${escapeHtml(line)}</text>`).join('')}
  </g>`;
  if (preset) {
    const [title, pixels] = await Promise.all([
      headings.get(preset) ?? storedTop(env, url, preset + '-post'), render(env, url, faces, body),
    ]);
    if (title) {
      headings.set(preset, title); // 初期候補の見出しだけ。本文は保存しない。
      // 座標をずらすと文字の縁の丸めが変わる。元の座標で描き、見出しに重ならないときだけつなぐ。
      blank ??= Buffer.alloc(CARD.width * postY * 4, paper);
      if (blank.equals(pixels.subarray(0, blank.length))) return appendBand(title, pixels.subarray(blank.length));
    }
  }
  return png(await render(env, url, faces, postTitle(heading) + body));
}

// 画像用の書体はゲーム本体と分けて必要なときだけ読む。
const cardFonts = new Map();
async function cardFont(env, url, face) {
  if (!cardFonts.has(face)) {
    const res = await env.ASSETS.fetch(new Request(new URL(`/og/${face}.ttf`, url)));
    if (!res.ok) throw new Error('書体を読み込めません: ' + face);
    cardFonts.set(face, new Uint8Array(await res.arrayBuffer()));
  }
  return cardFonts.get(face);
}

async function render(env, url, faces, content, height = CARD.height) {
  const [{ Resvg }, ...fonts] = await Promise.all([
    import('@cf-wasm/resvg'), ...faces.map((face) => cardFont(env, url, face)),
  ]);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${CARD.width}" height="${height}"
    font-family="Klee One" fill="#23201b" stroke-linecap="round" stroke-linejoin="round">
    <rect width="100%" height="100%" fill="#f3eee1"/>
    ${content}
  </svg>`;
  const doc = await Resvg.async(svg, { font: { fontBuffers: fonts, loadSystemFonts: false } });
  let rendered;
  try {
    rendered = doc.render();
    return rendered.pixels;
  } finally {
    rendered?.free();
    doc.free();
  }
}
