// 使い方: node scripts/make-og.mjs
// 表紙の画像、結果の判子、ホーム画面のアイコンを作る。
import { mkdirSync, writeFileSync, copyFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import { Resvg } from '@cf-wasm/resvg';
import { CARD } from '../src/metadata.js';
import { serve, launch } from './lib/browser.mjs';
import { decode } from './lib/png.mjs';
import { CLUBS } from '../public/data.js';
import { additions } from '../src/learned.js';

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

await shoot({ kind: 'default' }, 'public/og/default.png');

// 判子と解答欄はどの部活でも同じ。Worker ではPNGの読み直しやSVGの描き直しをせず、画素を転写する。
const pack = (pixels) => deflateSync(pixels, { level: 9 }).toString('base64');
const stamps = {};
for (const kind of ['hit', 'miss']) {
  const stamp = await shoot({ kind }, undefined, { x: 880, y: 204, width: 268, height: 268 });
  const { pixels } = decode(stamp);
  const rgba = Buffer.alloc(268 * 268 * 4, 255);
  for (let i = 0; i < pixels.length; i++) rgba[i + Math.floor(i / 3)] = pixels[i];
  stamps[kind] = pack(rgba);
}

const pens = [
  'M36.5 10.5C30 17 18 30 10.5 38.2M11 10C18 17.5 30.5 30.5 37.5 37.8',
  'M23 41.5C13 41.8 6.2 33.5 6.6 23.6 7 13.5 14.5 6.4 24.6 6.6 34.6 6.8 41.8 14.4 41.4 24.4 41 34.2 33.2 41.6 23.6 41.2 21.5 41.1 19.8 40.6 18.4 39.9',
  'M24.6 7.2C19 17.5 12.8 28.6 7.4 38.6 18.5 38.2 30 38.4 41.2 38.2 35.4 28 29.6 17.4 23.4 6.4',
];
for (const size of [56, 44]) {
  const inset = (size - 32) / 2 + 1;
  const marks = pens.map((d, i) => `<g transform="translate(${i * size} 0)">
    <rect x="1" y="1" width="${size}" height="${size}" stroke="#aca89e" stroke-linejoin="miter" stroke-width="2"/>
    <path d="${d}" transform="translate(${inset} ${inset}) scale(.666667)" stroke="#c7281e" stroke-width="6"/>
  </g>`);
  const doc = await Resvg.async(`<svg xmlns="http://www.w3.org/2000/svg" width="${3 * size + 2}" height="${size + 2}"
    stroke-linecap="round" stroke-linejoin="round" fill="none">
    <rect width="100%" height="100%" fill="#f3eee1"/>${marks.join('')}</svg>`);
  const image = doc.render();
  stamps[size] = pack(image.pixels);
  image.free();
  doc.free();
}
stamps.chars = [...new Set([...CLUBS, ...additions.values()].map((club) => club.name).join(''))].sort().join('');
writeFileSync('src/stamps.json', JSON.stringify(stamps) + '\n');

// 部活名や投稿は公開後にも増えるので、見出しの定型文だけ文字を絞る。
copyFileSync('.cache/fonts/ZenKurenaido-Regular.ttf', 'public/og/hand.ttf');
execFileSync('python3', ['-I', '-m', 'fontTools.subset', 'public/og/hand.ttf',
  '--text=' + stamps.chars, '--name-IDs=0,1,2,3,4,5,6,13,14', '--no-hinting',
  '--no-recalc-timestamp', '--output-file=public/og/clubs.ttf']);
execFileSync('python3', ['-I', '-m', 'fontTools.varLib.instancer', '.cache/fonts/NotoEmoji[wght].ttf',
  'wght=400', '--no-recalc-timestamp', '-q', '-o', 'public/og/emoji.ttf']);
execFileSync('python3', ['-I', '-m', 'fontTools.subset', '.cache/fonts/KleeOne-SemiBold.ttf',
  '--text=中学の部活、当てますあなたはときでしたね追試まで逃げ切った。', '--name-IDs=0,1,2,3,4,5,6,13,14',
  '--no-hinting', '--no-recalc-timestamp', '--output-file=public/og/print.ttf']);

// ホーム画面用のアイコン。角は端末が丸めるので、紙の色を全面に敷く
await page.setViewportSize({ width: 180, height: 180 });
await page.setContent(`<body style="margin:0;background:#f3eee1"><svg width="180" height="180" viewBox="0 0 48 48"><path d="M23 41.5C13 41.8 6.2 33.5 6.6 23.6 7 13.5 14.5 6.4 24.6 6.6 34.6 6.8 41.8 14.4 41.4 24.4 41 34.2 33.2 41.6 23.6 41.2 21.5 41.1 19.8 40.6 18.4 39.9" transform="translate(6 6) scale(.75)" fill="none" stroke="#c7281e" stroke-width="6" stroke-linecap="round"/></svg></body>`);
await page.screenshot({ path: 'public/apple-touch-icon.png', type: 'png' });

await browser.close();
await site.close();
console.log('共有画像と書体、判子、ホーム画面用のアイコンを作りました');
