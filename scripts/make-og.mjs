// 使い方: node scripts/make-og.mjs
// 共有したときに出る画像と、ホーム画面用のアイコンを作る。部活を足したとき、名前や色を変えたときに走らせ直す。
//   public/og/<id>.png      … 答えの並びが付いていないリンクで出す画像
//   public/og/<id>.top      … 答えの並びを書きこむ画像の、上の部分 (src/card.js が、下の帯をつなぐ)
//   src/card-sprites.json   … 帯に置く ○ × △ の型
import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateRawSync, constants } from 'node:zlib';
import { CLUBS } from '../public/data.js';
import { CARD, packTop } from '../src/card.js';
import { decode, filterRows } from './lib/png.mjs';
import { serve, launch } from './lib/browser.mjs';

mkdirSync('public/og', { recursive: true });
const site = await serve('.');
const browser = await launch();
const page = await browser.newPage({ viewport: { width: CARD.width, height: CARD.height }, deviceScaleFactor: 1 });
page.on('pageerror', (e) => { throw e; });

async function shoot(query, out, clip) {
  const res = await page.goto(`${site.origin}/scripts/og/template.html?${new URLSearchParams(query)}`);
  if (!res.ok()) throw new Error(`型を開けない: ${res.status()}`);
  // フォントが読めていないと、別の書体のまま撮ってしまう。使う2書体を読みこませて確かめる
  const faces = await page.evaluate(async () => {
    const loaded = await Promise.all([document.fonts.load('600 40px "Klee One"', '部'), document.fonts.load('40px "Zen Kurenaido"', '部')]);
    await document.fonts.ready;
    return loaded.map((list) => list.length);
  });
  if (faces.includes(0)) throw new Error('フォントを読めていない (.cache/fonts/ を確認する。無ければ pnpm fonts)');
  return page.screenshot({ path: out, type: 'png', clip });
}

/** 上の部分だけを、あとから帯をつなげる形で圧縮して書き出す。 */
async function shootTop(query, out) {
  const { width, height, pixels } = decode(await shoot({ ...query, band: '0' }));
  if (width !== CARD.width || height !== CARD.height) throw new Error(`大きさが ${width}×${height}`);
  // 帯に何か描いてあると、つないだときに切れて見える
  for (let i = CARD.bandY * width * 3; i < pixels.length; i++) {
    if (pixels[i] !== CARD.paper[i % 3]) throw new Error(`${out}: 帯 (${CARD.bandY}px より下) に、紙の色でない画素がある`);
  }
  const filtered = filterRows(pixels, width, CARD.bandY);
  // full flush で終えると、圧縮の続きに別の流れをつなげる
  writeFileSync(out, packTop(filtered, deflateRawSync(filtered, { level: 9, finishFlush: constants.Z_FULL_FLUSH })));
}

await shoot({ kind: 'default' }, 'public/og/default.png');
await shoot({ kind: 'miss' }, 'public/og/miss.png');
await shootTop({ kind: 'miss' }, 'public/og/miss.top');
for (const club of CLUBS) {
  await shoot({ kind: 'hit', name: club.name }, `public/og/${club.id}.png`);
  await shootTop({ kind: 'hit', name: club.name }, `public/og/${club.id}.top`);
}

// 印の型。左から × ○ △ (答えの並びの 0・1・2 の順)。白で描いた絵の明るさを、濃さとして使う
const size = 40;
const sheet = decode(await shoot({ kind: 'sprites' }, undefined, { x: 0, y: 0, width: size * 3, height: size }));
const sprites = { size };
for (let k = 0; k < 3; k++) {
  const mask = Buffer.alloc(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) mask[y * size + x] = sheet.pixels[(y * sheet.width + k * size + x) * 3];
  sprites[k] = mask.toString('base64');
}
writeFileSync('src/card-sprites.json', JSON.stringify(sprites) + '\n');

// ホーム画面用のアイコン。角は端末が丸めるので、紙の色を全面に敷く
await page.setViewportSize({ width: 180, height: 180 });
await page.setContent(`<body style="margin:0;background:#f3eee1"><svg width="180" height="180" viewBox="0 0 48 48"><path d="M23 41.5C13 41.8 6.2 33.5 6.6 23.6 7 13.5 14.5 6.4 24.6 6.6 34.6 6.8 41.8 14.4 41.4 24.4 41 34.2 33.2 41.6 23.6 41.2 21.5 41.1 19.8 40.6 18.4 39.9" transform="translate(6 6) scale(.75)" fill="none" stroke="#c7281e" stroke-width="6" stroke-linecap="round"/></svg></body>`);
await page.screenshot({ path: 'public/apple-touch-icon.png', type: 'png' });

await browser.close();
await site.close();
console.log(`作りました: public/og/ に画像${CLUBS.length + 2}枚と上の部分${CLUBS.length + 1}個、src/card-sprites.json、public/apple-touch-icon.png`);
