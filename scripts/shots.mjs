// 使い方: node scripts/shots.mjs [出力先] [--only 名前]
// 各画面を撮る。見た目の確認用。本番と同じ Worker を通し、ページの中で何か失敗したら終了コード1で終わる。
import { mkdirSync } from 'node:fs';
import { launch, PHONE } from './lib/browser.mjs';
import { startApp } from './lib/app.mjs';
import { idle, answerAs, pickTruth } from './lib/drive.mjs';
import { packShare } from '../public/share.js';

const args = process.argv.slice(2);
const out = args.find((a) => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--only') ?? 'shots';
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null;
mkdirSync(out, { recursive: true });

const site = await startApp();
const browser = await launch();
const problems = [];
const DESKTOP = { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1, locale: 'ja-JP', timezoneId: 'Asia/Tokyo' };
const NARROW = { ...PHONE, viewport: { width: 320, height: 568 } };
async function open(path = '/?still&seed=4', opt = PHONE) {
  const ctx = await browser.newContext(opt);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && problems.push(`console: ${m.text()}`));
  page.on('response', (r) => r.status() >= 400 && problems.push(`${r.status()} ${r.url()}`));
  await page.goto(site.origin + path);
  await page.evaluate(() => document.fonts.ready);
  if (!path.startsWith('/aruaru/')) await idle(page);
  return page;
}

const shots = {
  async start() {
    const page = await open();
    await page.screenshot({ path: `${out}/01-start.png` });
  },
  async startShared() {
    const page = await open('/r/' + packShare('takkyu', '10210011') + '?still&seed=4');
    await page.screenshot({ path: `${out}/02-start-shared.png` });
    const narrow = await open('/r/' + packShare('miss', '102'.repeat(6)) + '?still', NARROW);
    await narrow.screenshot({ path: `${out}/21-narrow-shared.png` });
  },
  async aruaru() {
    const first = await open();
    await first.locator('#start').click();
    await answerAs(first, 'takkyu');
    await first.locator('.ans[data-a="1"]').click();
    await first.locator('#thread textarea').fill('ラバーを貼り替えた日は、まず友達に触らせたくなる。');
    await first.locator('#thread button[type="submit"]').click();
    await first.locator('#thread article').waitFor();
    const id = await first.locator('#thread article').first().getAttribute('data-id');
    for (const [name, options] of [['phone', PHONE], ['desktop', DESKTOP], ['narrow', NARROW]]) {
      const page = await open('/?still&seed=4', options);
      await page.locator('#start').click();
      await answerAs(page, 'takkyu');
      await page.locator('.ans[data-a="1"]').click();
      await page.locator('#thread .like').click();
      await page.locator('#thread .like[aria-pressed="true"]').waitFor();
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: `${out}/22-entries-${name}.png`, fullPage: true });
      await page.goto(site.origin + '/aruaru/' + id);
      await page.locator('#thread .like').waitFor();
      await page.screenshot({ path: `${out}/23-post-${name}.png` });
    }
  },
  async play() {
    const page = await open();
    await page.locator('#start').click();
    await idle(page);
    await page.screenshot({ path: `${out}/03-play-first.png` });
    await answerAs(page, 'takkyu', 4);
    await page.screenshot({ path: `${out}/04-play-mid.png` });
  },
  async hit() {
    const page = await open();
    await page.locator('#start').click();
    await answerAs(page, 'takkyu');
    await page.screenshot({ path: `${out}/05-verdict.png` });
    await page.locator('.ans[data-a="1"]').click();
    await idle(page);
    await page.screenshot({ path: `${out}/06-result-hit.png`, fullPage: true });
  },
  async hitLong() {
    const page = await open('/?still&seed=9');
    await page.locator('#start').click();
    await answerAs(page, 'badminton');
    await page.locator('.ans[data-a="1"]').click();
    await idle(page);
    await page.screenshot({ path: `${out}/07-result-hit-long.png`, fullPage: true });
  },
  async miss() {
    const page = await open('/?still&seed=2');
    await page.locator('#start').click();
    await answerAs(page, 'tennis');
    await page.locator('.ans[data-a="0"]').click();
    await answerAs(page, 'tennis');
    await page.screenshot({ path: `${out}/08-verdict-retry.png` });
    await page.locator('.ans[data-a="0"]').click();
    await idle(page);
    await page.screenshot({ path: `${out}/09-teach.png`, fullPage: true });
    await pickTruth(page, 'suisogaku');
    await idle(page);
    await page.screenshot({ path: `${out}/10-result-miss.png`, fullPage: true });
  },
  async about() {
    const page = await open();
    await page.locator('#about-open').click();
    // ?still でもダイアログの ::backdrop は動く。背景の濃さが撮影時刻で変わらないようにする。
    await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
    await page.screenshot({ path: `${out}/11-about.png` });
  },
  async desktop() {
    const page = await open('/?still&seed=4', DESKTOP);
    await page.screenshot({ path: `${out}/12-desktop.png` });
    await page.locator('#start').click();
    await idle(page);
    await page.screenshot({ path: `${out}/15-desktop-play.png` });
    await answerAs(page, 'suisogaku');
    await page.locator('.ans[data-a="1"]').click();
    await idle(page);
    await page.screenshot({ path: `${out}/16-desktop-result.png` });
  },
  async narrow() {
    const page = await open('/?still&seed=5', NARROW);
    await page.locator('#start').click();
    await answerAs(page, 'handball');
    await page.screenshot({ path: `${out}/17-narrow-verdict.png`, fullPage: true });
    await page.locator('.ans[data-a="1"]').click();
    await idle(page);
    await page.screenshot({ path: `${out}/18-narrow-result.png`, fullPage: true });
  },
  async typed() {
    const page = await open('/?still&seed=3');
    await page.locator('#start').click();
    await answerAs(page, 'kendo');
    await page.locator('.ans[data-a="0"]').click();
    await answerAs(page, 'kendo');
    await page.locator('.ans[data-a="0"]').click();
    await idle(page);
    await page.locator('#other-input').fill('馬術部');
    await page.screenshot({ path: `${out}/19-teach-other.png`, fullPage: true });
    await page.locator('#other-input').press('Enter');
    await idle(page);
    await page.screenshot({ path: `${out}/20-result-typed.png`, fullPage: true });
  },
  async small() {
    const page = await open('/?still&seed=4', { ...PHONE, viewport: { width: 360, height: 600 } });
    await page.screenshot({ path: `${out}/13-small-start.png`, fullPage: true });
    await page.locator('#start').click();
    await idle(page);
    await page.screenshot({ path: `${out}/14-small-play.png`, fullPage: true });
  },
};

for (const [name, fn] of Object.entries(shots)) if (!only || only.split(',').includes(name)) await fn();
await browser.close();
await site.close();
if (problems.length) {
  console.error(problems.join('\n'));
  process.exitCode = 1;
}
console.log(`撮影しました: ${out}/`);
