// 使い方: node scripts/make-og.mjs
// 表紙の画像、結果の判子、ホーム画面のアイコンを作る。
import { mkdirSync, writeFileSync, copyFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { CARD } from '../src/metadata.js';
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

await shoot({ kind: 'default' }, 'public/og/default.png');

const stamps = {};
for (const kind of ['hit', 'miss']) {
  const stamp = await shoot({ kind }, undefined, { x: 880, y: 204, width: 268, height: 268 });
  stamps[kind] = stamp.toString('base64');
}
writeFileSync('src/stamps.json', JSON.stringify(stamps) + '\n');

// 部活名や投稿は公開後にも増えるので、見出しの定型文だけ文字を絞る。
copyFileSync('.cache/fonts/ZenKurenaido-Regular.ttf', 'public/og/hand.ttf');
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
