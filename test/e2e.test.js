// 実際のブラウザで、本番と同じ Worker と画面を通しで動かす。
// ブラウザ (Playwright の Chromium) が無い環境では、このファイルのテストは飛ばす。
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as data from '../public/data.js';
import { buildModel, posterior, Game, mulberry32, YES, NO } from '../public/engine.js';
import { makeFinder } from '../public/names.js';
import { packShare } from '../public/share.js';
import { launch, PHONE } from '../scripts/lib/browser.mjs';
import { idle, screen, answerAs, currentQuestion, pickTruth } from '../scripts/lib/drive.mjs';
import { startApp, plays } from '../scripts/lib/app.mjs';
import { usedChars } from '../scripts/lib/charset.mjs';

let browser;
let app;
let skip = false;

before(async () => {
  try {
    browser = await launch();
  } catch (e) {
    skip = `ブラウザを起動できない: ${e.message.split('\n')[0]}`;
    return;
  }
  app = await startApp();
});

after(async () => {
  await browser?.close();
  await app?.close();
});

const e2e = (name, fn) => test(name, async (t) => (skip ? t.skip(skip) : fn(t)));

/** 新しい端末として開く。ページの中で起きたエラーは、テストの失敗にする。 */
async function open(path = '/?still&seed=4', options = PHONE) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && problems.push(`console: ${m.text()}`));
  page.on('response', (r) => r.status() >= 400 && problems.push(`${r.status()} ${r.url()}`));
  await page.goto(app.origin + path);
  await page.evaluate(() => document.fonts.ready);
  await idle(page);
  return { page, problems, close: () => context.close() };
}

const resetDb = () => app.env.DB.raw.exec("DELETE FROM plays; UPDATE snapshot SET last_play_id = 0, body = ''");
const posted = async (page, count) => {
  await page.waitForFunction(() => true); // 送信の fetch が出るのを1拍待つ
  for (let i = 0; i < 50 && plays(app.env).length < count; i++) await page.waitForTimeout(20);
  return plays(app.env);
};
const shareOf = async (page) => new URL(await page.locator('#share').getAttribute('href'));
const today = () => new Intl.DateTimeFormat('ja-JP-u-ca-japanese', { era: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: 'Asia/Tokyo' }).format(new Date());
/** 用紙の上に、いま見えている文字 (絵の中の文字は除く)。 */
const visibleText = (page) =>
  page.evaluate(() => {
    const out = [];
    const walker = document.createTreeWalker(document.getElementById('sheet'), NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent.trim();
      const host = node.parentElement;
      if (!text || host.closest('svg, noscript')) continue;
      if (host.checkVisibility({ visibilityProperty: true, opacityProperty: true })) out.push(text);
    }
    return out;
  });
const noSideScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

// document.fonts.check は、端末の書体で補った字があっても成功する。実際に描いた書体を調べる。
async function checkFonts(page, selectors) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('DOM.enable');
  await cdp.send('CSS.enable');
  const { root } = await cdp.send('DOM.getDocument');
  for (const [selector, name] of selectors) {
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
    const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
    assert.equal(fonts.length, 1, selector);
    assert.ok(fonts[0].isCustomFont, selector);
    assert.match(fonts[0].familyName, name, selector);
  }
  await cdp.detach();
}

e2e('保存された表紙の日付が端末の今日と違うときは、端末の和暦に直す', async () => {
  const context = await browser.newContext({ ...PHONE, timezoneId: 'America/Los_Angeles' });
  try {
    const page = await context.newPage();
    await page.clock.setFixedTime(new Date('2019-05-01T00:00:00Z'));
    await page.goto(app.origin);
    await idle(page);
    assert.equal(await page.locator('#date').innerText(), '平成31年4月30日');
    assert.equal(await page.locator('#date').getAttribute('datetime'), '2019-04-30', '機械が読む日付も、見えている日付と同じ日にする');
  } finally {
    await context.close();
  }
});

e2e('本体と本文の書体が届く前でも表紙は本来の書体で出て、最初のタップを1回だけ受け付ける', async () => {
  const context = await browser.newContext(PHONE);
  const gate = Promise.withResolvers();
  try {
    const page = await context.newPage();
    await page.route(/\/(?:app\.js|fonts\/(?:klee|kurenaido)\.woff2)(?:\?.*)?$/, async (route) => {
      await gate.promise;
      await route.continue();
    });
    await page.goto(app.origin + '/?seed=4', { waitUntil: 'commit' });
    await page.waitForFunction(() => performance.getEntriesByName('first-contentful-paint').length);
    assert.equal(await page.locator('html').getAttribute('data-busy'), null);
    await checkFonts(page, [
      ['.on-start', /Klee One/], ['.title span', /Klee One/], ['.title span:last-child', /Klee One/],
      ['#start', /Klee One/],
    ]);
    await page.locator('#start').tap();
    await page.locator('#start').tap();
    assert.equal(await screen(page), 'start');
    await page.evaluate(() => {
      window.replays = 0;
      document.getElementById('start').addEventListener('click', () => window.replays++);
    });
    gate.resolve();
    await page.waitForSelector('#sheet[data-screen="play"]', { timeout: 5000 });
    await idle(page);
    assert.equal(await page.evaluate(() => window.replays), 1);
    assert.equal(await page.locator('#qno').innerText(), '第1問');
    assert.equal(await page.locator('#cells li').count(), 1);
    await currentQuestion(page);
  } finally {
    gate.resolve();
    await context.close();
  }
});

e2e('共有された表紙の赤ペンは、本文の書体を受け取らなくても最初から全て専用の書体で出る', async () => {
  const context = await browser.newContext(PHONE);
  try {
    const page = await context.newPage();
    const requested = [];
    await page.route(/\/fonts\/(?:klee|kurenaido)\.woff2/, (route) => {
      requested.push(new URL(route.request().url()).pathname);
      return route.abort();
    });
    for (const id of [...data.CLUBS.map((club) => club.id), 'miss']) {
      await page.goto(app.origin + '/r/' + id, { waitUntil: 'domcontentloaded' });
      await idle(page);
      const text = (await page.locator('#from').textContent()).replace(/\s/g, '');
      assert.ok(text.includes(data.CLUBS.find((c) => c.id === id)?.name ?? '勝てませんでした'), id);
      await checkFonts(page, [['#from .ph', /Zen Kurenaido/], ['#from .ph:last-child', /Zen Kurenaido/]]);
    }
    assert.ok(!requested.includes('/fonts/kurenaido.woff2'));
  } finally {
    await context.close();
  }
});

e2e('判定後のひとことに使う書体は、遊び始めてから1回だけ読む', async () => {
  const { page, close } = await open();
  try {
    const count = () => page.evaluate(() => performance.getEntriesByType('resource').filter((r) => new URL(r.name).pathname === '/fonts/kurenaido.woff2').length);
    assert.equal(await count(), 0);
    await page.locator('#start').click();
    await idle(page);
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await count(), 1);
    await answerAs(page, 'takkyu');
    await page.locator('.ans[data-a="1"]').click();
    await idle(page);
    assert.equal(await count(), 1);
  } finally {
    await close();
  }
});

e2e('1回目で当たるまでを通しで遊べて、記録が残る', async () => {
  resetDb();
  const { page, problems, close } = await open();
  assert.equal(await page.locator('.head-date').innerText(), today());
  await page.locator('#start').click();
  const pressed = await answerAs(page, 'takkyu');
  assert.equal(await screen(page), 'verdict');
  assert.equal(await page.locator('#say-pre').innerText(), 'あなたは中学のとき、');
  assert.equal(await page.locator('#guess-text').innerText(), '卓球部');
  assert.equal(await page.locator('#cells li').count(), pressed.length, '解答欄は、判定のあいだも残る');
  assert.ok(await page.locator('#stamp').isHidden());

  await page.locator('.ans[data-a="1"]').click();
  await idle(page);
  assert.equal(await page.locator('#stamp title').textContent(), '的中');
  assert.ok(await page.locator('#stamp').isVisible());
  const clinch = await page.locator('#clinch li').count();
  assert.ok(clinch >= 1 && clinch <= 3);
  assert.equal((await page.locator('#memo').innerText()).replace(/\s/g, ''), data.CLUBS.find((c) => c.id === 'takkyu').memo);
  assert.ok(await page.locator('#stats').isHidden(), '集計が無いうちは、数字を出さない');
  assert.ok(await page.locator('#controls').isHidden());
  assert.ok(await page.locator('#finish').isVisible());

  const share = await shareOf(page);
  assert.equal(share.origin + share.pathname, 'https://x.com/intent/post');
  assert.match(share.searchParams.get('text'), new RegExp(`^中学の部活、${pressed.length}問で当てられた。\\n\\n卓球部\\n決め手は「.+」に[○×]\\n$`));
  // リンクは、結果と答えの並びをまとめた符号 (1 がはい、0 がいいえ、2 がわからない)
  const marks = pressed.map(([, a]) => (a === 1 ? '1' : a === 0 ? '0' : '2')).join('');
  assert.equal(share.searchParams.get('url'), `${app.origin}/r/${packShare('takkyu', marks)}`);
  assert.equal(share.searchParams.get('hashtags'), '中学の部活当てます');

  const [row, ...rest] = await posted(page, 1);
  assert.equal(rest.length, 0);
  assert.equal(row.hit, 1);
  assert.equal(row.g1, 'takkyu');
  assert.equal(row.truth, 'takkyu');
  assert.equal(row.v, data.DATA_VERSION);
  assert.deepEqual(JSON.parse(row.answers), pressed, '押した答えが、そのまま記録される');
  assert.deepEqual(problems, []);
  await close();
});

e2e('「もう一度」は前の質問を避け、ページを開き直すと前の質問は覚えていない', async (t) => {
  resetDb();
  const model = buildModel(data);
  const truth = data.CLUBS.findIndex((c) => c.id === 'takkyu');
  function next(seed, remember) {
    const rng = mulberry32(seed);
    const game = new Game(model, rng);
    while (game.state === 'ask') game.answer(data.QUESTIONS[game.question].p[truth] >= 0.5 ? YES : NO);
    game.confirm(true);
    const recent = remember ? game.answers.map((a) => a.q) : [];
    return data.QUESTIONS[new Game(model, rng, recent).question].id;
  }
  // 前回の質問を渡し忘れた場合に必ず違いの出る種を使う。
  const seed = Array.from({ length: 30 }, (_, i) => i + 1).find((s) => next(s, true) !== next(s, false));
  assert.ok(seed);
  const { page, close } = await open(`/?still&seed=${seed}`);
  t.after(close);
  await page.locator('#start').click();
  const first = await answerAs(page, 'takkyu');
  await page.locator('.ans[data-a="1"]').click();
  await idle(page);
  await page.locator('#again').click();
  await idle(page);
  assert.equal((await currentQuestion(page)).id, next(seed, true));
  assert.deepEqual(await page.evaluate(() => [localStorage.length, sessionStorage.length]), [0, 0]);
  await page.reload();
  await idle(page);
  await page.locator('#start').click();
  await idle(page);
  assert.equal((await currentQuestion(page)).id, first[0][0]);
});

e2e('どの画面にも、使い方の説明を出さない', async () => {
  const { page, close } = await open();
  const date = today();
  assert.deepEqual(await visibleText(page), ['部活動調査票', date, '中学の部活、', '当てます', 'はじめる', 'このゲームについて'], '表紙');

  await page.locator('#start').click();
  await idle(page);
  const head = ['中学の部活、当てます', date];
  const q1 = await currentQuestion(page);
  const names = ['はい', 'いいえ', 'わからない'];
  assert.deepEqual(await visibleText(page), [...head, '第1問', ...q1.q.split('|'), ...names], '1問目は、番号と質問文と、答えの名前だけ');
  for (const name of names) assert.equal(await page.getByRole('button', { name, exact: true }).count(), 1, `読み上げでも「${name}」と呼ばれる`);

  await page.locator('.ans[data-a="1"]').click();
  await idle(page);
  const q2 = await currentQuestion(page);
  assert.deepEqual(await visibleText(page), [...head, '第2問', ...q2.q.split('|'), 'はい', 'いいえ', 'ひとつ戻る', 'わからない'], '2問目から、戻るが出る');
  await page.locator('#back').click();
  await idle(page);

  const pressed = await answerAs(page, 'takkyu');
  assert.deepEqual(await visibleText(page), [...head, 'あなたは中学のとき、', '卓球部', 'でしたね', 'はい', 'いいえ'], '判定への返事も、同じ名前で答える');

  await page.locator('.ans[data-a="1"]').click();
  await idle(page);
  const texts = await visibleText(page);
  const club = data.CLUBS.find((c) => c.id === 'takkyu');
  const reasons = await page.locator('#clinch li').allInnerTexts();
  assert.deepEqual(texts, [...head, 'あなたは中学のとき、', '卓球部', 'でしたね', '決め手', ...reasons.map((t) => t.trim()), ...club.memo.split(/(?<=[、。])/), 'Xで共有', 'もう一度'], '結果');
  assert.ok(!texts.join('').includes(`${pressed.length}問`), '解答欄を見ればわかる数を、文で言い直さない');
  await close();
});

e2e('○ と × は、質問のあいだも判定のときも同じ場所にある', async () => {
  const { page, close } = await open();
  await page.locator('#start').click();
  await idle(page);
  const place = () => page.locator('.ans[data-a="1"], .ans[data-a="0"]').evaluateAll((list) => list.map((b) => { const r = b.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round); }));
  const asking = await place();
  await answerAs(page, 'takkyu');
  assert.equal(await screen(page), 'verdict');
  assert.deepEqual(await place(), asking);
  assert.ok(await page.locator('.ans[data-a="-1"]').isHidden(), '判定に △ は出さない');
  assert.ok(await page.locator('#back').isHidden());
  await close();
});

e2e('答えてから次の質問に答えられるまでが短い', async () => {
  const { page, close } = await open('/?seed=4');
  await page.locator('#start').click();
  await idle(page);
  /** 押してから、次に押せるようになるまでの時間 (ページの中の時計で測る)。 */
  const press = (selector) =>
    page.evaluate(async (sel) => {
      const html = document.documentElement;
      const t0 = performance.now();
      document.querySelector(sel).click();
      await new Promise((done) => {
        const mo = new MutationObserver(() => html.dataset.busy === '0' && (mo.disconnect(), done()));
        mo.observe(html, { attributes: true, attributeFilter: ['data-busy'] });
      });
      return performance.now() - t0;
    }, selector);
  const c = data.CLUBS.findIndex((x) => x.id === 'takkyu');
  const times = [];
  let verdict = 0;
  for (let i = 0; i < 20; i++) {
    const q = await currentQuestion(page);
    const ms = await press(`.ans[data-a="${q.p[c] >= 0.5 ? 1 : 0}"]`);
    if ((await screen(page)) !== 'play') {
      verdict = ms;
      break;
    }
    times.push(ms);
  }
  times.sort((a, b) => a - b);
  const median = times[times.length >> 1];
  // 実測はおよそ310ms。作り直す前は640msで、もたついて感じた
  assert.ok(median <= 420, `答える→次の質問 ${Math.round(median)}ms`);
  // 判定は、名前を書く間をふくめて1.4秒ほど。作り直す前は2.2秒
  assert.ok(verdict <= 1900, `最後の答え→判定 ${Math.round(verdict)}ms`);
  await close();
});

e2e('ひとつ戻ると、同じ質問をやり直せる', async () => {
  const { page, close } = await open();
  await page.locator('#start').click();
  await idle(page);
  const first = await currentQuestion(page);
  assert.ok(await page.locator('#back').isHidden(), '1問目では出さない');
  assert.equal(await page.locator('#qno').innerText(), '第1問');
  await page.locator('.ans[data-a="1"]').click();
  await idle(page);
  assert.equal(await page.locator('#qno').innerText(), '第2問');
  assert.equal(await page.locator('#cells li').count(), 2);
  await page.locator('#back').click();
  await idle(page);
  assert.equal((await currentQuestion(page)).id, first.id);
  assert.equal(await page.locator('#cells li').count(), 1);
  await close();
});

e2e('外れたら追試をして、当たればそう記録する', async () => {
  resetDb();
  const { page, problems, close } = await open();
  await page.locator('#start').click();
  await answerAs(page, 'takkyu');
  await page.locator('.ans[data-a="0"]').click(); // 卓球部と言われたが、ちがうと答える
  await answerAs(page, 'badminton');
  assert.equal(await screen(page), 'verdict');
  assert.equal(await page.locator('#say-pre').innerText(), 'では、');
  assert.equal(await page.locator('#say-post').innerText(), 'でしょうか');
  assert.deepEqual(await page.locator('#wrong li').allInnerTexts(), ['卓球部']);
  const second = await page.locator('#guess-text').innerText();
  assert.notEqual(second, '卓球部');

  await page.locator('.ans[data-a="1"]').click();
  await idle(page);
  assert.equal(await page.locator('#stamp title').textContent(), '的中');
  assert.match((await shareOf(page)).searchParams.get('text'), /^中学の部活、追試で当てられた。/);
  const [row] = await posted(page, 1);
  assert.equal(row.hit, 2);
  assert.equal(row.g1, 'takkyu');
  assert.equal(data.CLUBS.find((c) => c.id === row.g2).name, second);
  assert.equal(row.truth, row.g2);
  assert.deepEqual(problems, []);
  await close();
});

e2e('2回外れたら正解を聞き、教えてもらった正解を同じ記録に足す', async () => {
  resetDb();
  const { page, problems, close } = await open('/?still&seed=2');
  await page.locator('#start').click();
  const first = await answerAs(page, 'tennis');
  await page.locator('.ans[data-a="0"]').click();
  const second = await answerAs(page, 'tennis');
  await page.locator('.ans[data-a="0"]').click();
  await idle(page);

  assert.equal(await page.locator('#stamp title').textContent(), '不覚');
  assert.equal(await page.locator('#say-pre').innerText(), '正解は');
  assert.ok(await page.locator('#guessline').evaluate((n) => n.classList.contains('blank')), '正解を書きこむ空欄が出ている');
  assert.equal(await page.locator('#wrong li').count(), 2);
  const wrong = await page.locator('#wrong li').allInnerTexts();
  // 札にするのは、見込みの高い近そうな部活だけ (4つから8つ)。ほかの部活は名前を打ってもらう
  const guessed = wrong.map((name) => data.CLUBS.findIndex((c) => c.name === name));
  const post = posterior(buildModel(data), [...first, ...second].map(([id, a]) => ({ q: data.QUESTIONS.findIndex((q) => q.id === id), a })), guessed);
  const likely = data.CLUBS.map((c, i) => i).filter((i) => !guessed.includes(i)).sort((a, b) => post[b] - post[a] || a - b);
  const chips = await page.locator('.chip').allInnerTexts();
  assert.ok(chips.length >= 4 && chips.length <= 8, `札は${chips.length}枚`);
  assert.deepEqual(chips, likely.slice(0, chips.length).map((i) => data.CLUBS[i].name));
  const mass = (n) => likely.slice(0, n).reduce((sum, i) => sum + post[i], 0) / likely.reduce((sum, i) => sum + post[i], 0);
  assert.ok(chips.length === 8 || mass(chips.length) >= 0.9, '見込みの合計が9割に届くまで並べる');
  assert.ok(chips.length === 4 || mass(chips.length - 1) < 0.9, '届いたあとは足さない');
  assert.ok(await page.locator('#other-input').isVisible(), '名前を打つ欄は、はじめから出ている');
  assert.equal(await page.evaluate(() => document.activeElement.id), '', '打つ欄に勝手に移らない (キーボードが札を隠すため)');
  assert.ok(await noSideScroll(page));
  assert.ok(await page.locator('#controls').isHidden());
  let rows = await posted(page, 1);
  assert.equal(rows[0].hit, 0);
  assert.equal(rows[0].truth, null, '正解を聞く前に、外れたことを記録する');

  await page.locator('#other-input').fill('馬術部');
  await page.locator('#other button[type="submit"]').click();
  await idle(page);
  assert.ok(await page.locator('#teach').isHidden());
  assert.equal(await page.locator('#say-pre').innerText(), '正解は');
  assert.equal(await page.locator('#guess-text').innerText(), '馬術部');
  assert.equal(await page.locator('#say-post').innerText(), 'でした');
  assert.ok(!(await page.locator('#guessline').evaluate((n) => n.classList.contains('blank'))));
  assert.equal((await page.locator('#memo').innerText()).replace(/\s/g, ''), '知らない部活でした。覚えておきます');
  assert.ok(await page.locator('#clinch-box').isHidden());
  const share = await shareOf(page);
  assert.match(share.searchParams.get('text'), /^中学の部活、当てられなかった。\n\n予想は.+と.+\n正解は馬術部\n$/);
  const missMarks = [...first, ...second].map(([, a]) => (a === 1 ? '1' : a === 0 ? '0' : '2')).join('');
  assert.equal(share.searchParams.get('url'), `${app.origin}/r/${packShare('miss', missMarks)}`);

  for (let i = 0; i < 50 && plays(app.env)[0].truth === null; i++) await page.waitForTimeout(20);
  rows = plays(app.env);
  assert.equal(rows.length, 1, '2通目は新しい行を作らない');
  assert.equal(rows[0].truth, 'other');
  assert.equal(rows[0].truth_other, '馬術部');

  await page.locator('#again').click();
  await idle(page);
  assert.equal(await screen(page), 'play');
  assert.equal(await page.locator('#qno').innerText(), '第1問');
  assert.equal(await page.locator('#cells li').count(), 1);
  assert.deepEqual(problems, []);
  await close();
});

e2e('打ちこまれた名前が収録している部活の別の呼び名なら、その部活として受けとる', async () => {
  const miss = async () => {
    resetDb();
    const opened = await open('/?still&seed=2');
    await opened.page.locator('#start').click();
    await answerAs(opened.page, 'tennis');
    await opened.page.locator('.ans[data-a="0"]').click();
    await answerAs(opened.page, 'tennis');
    await opened.page.locator('.ans[data-a="0"]').click();
    await idle(opened.page);
    return opened;
  };
  const sent = async () => {
    for (let i = 0; i < 50 && plays(app.env)[0].truth === null; i++) await new Promise((done) => setTimeout(done, 20));
    return plays(app.env)[0];
  };

  let { page, problems, close } = await miss();
  await page.locator('#other-input').fill(' ブラスバンド');
  await page.locator('#other-input').press('Enter');
  await idle(page);
  assert.equal(await page.locator('#guess-text').innerText(), '吹奏楽部', '収録している名前に直して見せる');
  assert.equal(await page.locator('#clinch-label').innerText(), '読み違い');
  assert.match((await shareOf(page)).searchParams.get('text'), /\n正解は吹奏楽部\n$/);
  let row = await sent();
  assert.equal(row.truth, 'suisogaku');
  assert.equal(row.truth_other, null);
  assert.deepEqual(problems, []);
  await close();

  // すでに外した部活の名前を打たれたら、同じ部活だと決めつけず、打たれた字のまま受けとる
  ({ page, problems, close } = await miss());
  const wrong = await page.locator('#wrong li').allInnerTexts();
  assert.ok(wrong.includes('テニス部'));
  await page.locator('#other-input').fill('ソフトテニス部');
  await page.locator('#other-input').press('Enter');
  await idle(page);
  assert.equal(await page.locator('#guess-text').innerText(), 'ソフトテニス部');
  assert.ok(await page.locator('#clinch-box').isHidden());
  row = await sent();
  assert.equal(row.truth, 'other');
  assert.equal(row.truth_other, 'ソフトテニス部');
  assert.deepEqual(problems, []);
  await close();

  // 収録していない名前でも、近い部活があれば、回答にいちばん合う部活として受けとる。名前は打たれたまま見せる
  ({ page, problems, close } = await miss());
  const likely = makeFinder(data.CLUBS, data.NEAR)('物理部').ids.map((c) => data.CLUBS[c]);
  assert.deepEqual(likely.map((c) => c.id).sort(), ['gijutsu', 'kagaku', 'pc', 'robot']);
  await page.locator('#other-input').fill('物理部 (電気部)');
  await page.locator('#other-input').press('Enter');
  await idle(page);
  assert.equal(await page.locator('#guess-text').innerText(), '物理部 (電気部)');
  const memo = (await page.locator('#memo').innerText()).replace(/\s/g, '');
  const near = likely.find((c) => memo === `${c.name}の仲間として、覚えておきます`);
  assert.ok(near, `ひとことは「${memo}」`);
  assert.equal(await page.locator('#clinch-label').innerText(), '読み違い');
  assert.match((await shareOf(page)).searchParams.get('text'), /\n正解は物理部 \(電気部\)\n$/);
  assert.ok(await noSideScroll(page));
  row = await sent();
  assert.equal(row.truth, near.id);
  assert.equal(row.truth_other, '物理部 (電気部)');
  assert.deepEqual(problems, []);
  await close();
});

e2e('外れたあとで収録している部活を教えると、読み違えた回答を見せる', async () => {
  resetDb();
  const { page, problems, close } = await open('/?still&seed=2');
  await page.locator('#start').click();
  const first = await answerAs(page, 'tennis');
  await page.locator('.ans[data-a="0"]').click();
  const second = await answerAs(page, 'tennis');
  await page.locator('.ans[data-a="0"]').click();
  await idle(page);
  await pickTruth(page, 'suisogaku');
  await idle(page);

  assert.equal(await page.locator('#guess-text').innerText(), '吹奏楽部');
  assert.equal(await page.locator('#clinch-label').innerText(), '読み違い');
  const rows = page.locator('#clinch li');
  const count = await rows.count();
  assert.ok(count >= 1 && count <= 2);
  const pressed = new Map([...first, ...second]);
  const c = data.CLUBS.findIndex((x) => x.id === 'suisogaku');
  for (let i = 0; i < count; i++) {
    const label = (await rows.nth(i).evaluate((li) => li.childNodes[1].textContent)).trim();
    const q = data.QUESTIONS.find((x) => x.k === label);
    assert.ok(q && pressed.has(q.id), `答えた質問から選ぶ: ${label}`);
    const a = pressed.get(q.id);
    assert.ok((a === 1 ? q.p[c] : 1 - q.p[c]) < 0.25, `${label} は吹奏楽部にしては意外な答え`);
    assert.equal(await rows.nth(i).getAttribute('aria-label'), `${label}、${a === 1 ? 'はい' : 'いいえ'}`);
  }
  assert.ok(await noSideScroll(page));
  for (let i = 0; i < 50 && plays(app.env)[0].truth === null; i++) await page.waitForTimeout(20);
  assert.equal(plays(app.env)[0].truth, 'suisogaku');

  // もう一度遊んで当たれば、見出しは決め手に戻る
  await page.locator('#again').click();
  await answerAs(page, 'takkyu');
  await page.locator('.ans[data-a="1"]').click();
  await idle(page);
  assert.equal(await page.locator('#clinch-label').innerText(), '決め手');
  assert.deepEqual(problems, []);
  await close();
});

e2e('共有されたリンクを開くと、貼った人の結果と、その部活の画像が付く', async () => {
  const { page, problems, close } = await open('/r/takkyu?still');
  assert.ok(await page.locator('#from').isVisible());
  assert.equal((await page.locator('#from').innerText()).replace(/\s/g, ''), 'リンクを貼った人は、卓球部でした');
  const image = await page.locator('meta[property="og:image"]').getAttribute('content');
  assert.equal(image, `${app.origin}/og/takkyu.png`);
  for (const id of [...data.CLUBS.map((c) => c.id), 'miss', 'default']) {
    const res = await page.request.get(`${app.origin}/og/${id}.png`);
    assert.equal(res.status(), 200, `og/${id}.png が無い → pnpm og`);
    assert.equal(res.headers()['content-type'], 'image/png');
  }
  assert.deepEqual(problems, []);
  await close();

  const plain = await open('/?still');
  assert.ok(await plain.page.locator('#from').isHidden());
  assert.equal(await plain.page.locator('#sample .pen.on').count(), 15, '見本の解答欄は、15ますとも埋まっている');
  await plain.close();
});

e2e('答えの並びが付いたリンクを開くと、貼った人の並びが表紙に出て、その並びの画像が付く', async () => {
  const marks = '10210011';
  const token = packShare('takkyu', marks);
  const { page, problems, close } = await open(`/r/${token}?still`);
  assert.equal((await page.locator('#from').innerText()).replace(/\s/g, ''), 'リンクを貼った人は、卓球部でした');
  const shown = await page.locator('#sample li').evaluateAll((cells) => cells.map((cell) => cell.querySelector('use')?.getAttribute('href') ?? ''));
  assert.deepEqual(shown, [...[...marks].map((code) => ({ 1: '#m-yes', 0: '#m-no', 2: '#m-unk' })[code]), ...Array(15 - marks.length).fill('')], '答えた数だけ書き、残りのますは空ける');
  const image = await page.locator('meta[property="og:image"]').getAttribute('content');
  assert.equal(image, `${app.origin}/card/${token}.png`);
  // ブラウザが画像として開ける
  const size = await page.evaluate(async (src) => {
    const img = new Image();
    img.src = new URL(src).pathname;
    await img.decode();
    return [img.naturalWidth, img.naturalHeight];
  }, image);
  assert.deepEqual(size, [1200, 630]);
  assert.ok(await noSideScroll(page));
  assert.deepEqual(problems, []);
  await close();

  // 追試まで進んだ人の並びは、ますを足して全部書く
  const long = await open(`/r/${packShare('miss', '10'.repeat(9))}?still`);
  assert.equal(await long.page.locator('#sample li').count(), 20);
  assert.equal(await long.page.locator('#sample .pen.on').count(), 18);
  assert.deepEqual(long.problems, []);
  await long.close();
});

e2e('みんなの回答がたまると、的中率を出し、推論に混ぜる', async () => {
  resetDb();
  const tally = { n: 1300, hit1: 880, hit2: 120, miss: 300, clubs: { takkyu: [200, 148] }, cells: {} };
  app.env.DB.raw.prepare('UPDATE snapshot SET body = ? WHERE id = 1').run(JSON.stringify(tally));
  const { page, close } = await open();
  await page.locator('#crowd').waitFor();
  assert.equal(await page.locator('#crowd').innerText(), 'これまでに1,300人が挑戦、的中率77%');
  await page.locator('#start').click();
  await answerAs(page, 'takkyu');
  await page.locator('.ans[data-a="1"]').click();
  await idle(page);
  assert.equal(await page.locator('#stats').innerText(), '卓球部の的中率74% (200人)');
  await close();
  resetDb();
});

e2e('件数が少ないうちは、的中率を出さない', async () => {
  resetDb();
  app.env.DB.raw.prepare('UPDATE snapshot SET body = ? WHERE id = 1').run(JSON.stringify({ n: 12, hit1: 9, hit2: 1, miss: 2, clubs: { takkyu: [5, 5] }, cells: {} }));
  const { page, close } = await open();
  await page.waitForLoadState('networkidle');
  assert.ok(await page.locator('#crowd').isHidden());
  await close();
  resetDb();
});

e2e('小さい画面でも横にはみ出さず、答えのボタンが画面内に収まる', async () => {
  for (const viewport of [{ width: 320, height: 568 }, { width: 360, height: 640 }, { width: 390, height: 760 }]) {
    const label = `${viewport.width}×${viewport.height}`;
    const { page, close } = await open('/?still&seed=4', { ...PHONE, viewport });
    assert.ok(await noSideScroll(page), `${label}: はじめの画面`);
    await page.locator('#start').click();
    await idle(page);
    assert.ok(await noSideScroll(page), `${label}: 質問`);
    const fits = await page.evaluate(() => [...document.querySelectorAll('.ans, #back')].every((b) => b.getBoundingClientRect().bottom <= innerHeight));
    assert.ok(fits, `${label}: 答えのボタンが、スクロールせずに押せる`);
    const small = await page.evaluate(() => [...document.querySelectorAll('button:not([disabled]), a.btn')].filter((b) => b.offsetParent && b.getBoundingClientRect().height < 44).map((b) => b.textContent.trim()));
    assert.deepEqual(small, [], `${label}: 押す場所は高さ44px以上`);
    await answerAs(page, 'badminton');
    assert.ok(await noSideScroll(page), `${label}: 判定`);
    await page.locator('.ans[data-a="0"]').click();
    await answerAs(page, 'badminton');
    await page.locator('.ans[data-a="0"]').click();
    await idle(page);
    assert.ok(await noSideScroll(page), `${label}: 正解を聞く画面`);
    const smallChips = await page.evaluate(() => [...document.querySelectorAll('#teach button')].filter((b) => b.offsetParent && b.getBoundingClientRect().height < 44).map((b) => b.textContent.trim()));
    assert.deepEqual(smallChips, [], `${label}: 札は高さ44px以上`);
    await page.locator('.chip').first().click();
    await idle(page);
    assert.ok(await noSideScroll(page), `${label}: 結果`);
    await close();
  }
});

e2e('どの質問も、いちばん小さい画面で3行に収まり、区切りの途中で折り返さない', async () => {
  const { page, close } = await open('/?still&seed=4', { ...PHONE, viewport: { width: 320, height: 568 } });
  await page.locator('#start').click();
  await idle(page);
  const bad = await page.evaluate((questions) => {
    const box = document.getElementById('qtext');
    const lineHeight = parseFloat(getComputedStyle(box).lineHeight);
    const out = [];
    for (const q of questions) {
      box.replaceChildren(
        ...q.q.split('|').map((seg) => {
          const span = document.createElement('span');
          span.className = 'ph';
          span.textContent = seg;
          return span;
        }),
      );
      const lines = Math.round(box.scrollHeight / lineHeight);
      const split = [...box.children].some((s) => s.getBoundingClientRect().height > lineHeight * 1.5);
      if (lines > 3 || split || box.scrollWidth > box.clientWidth) out.push(`${q.id} (${lines}行${split ? '、区切りの途中で折り返し' : ''})`);
    }
    return out;
  }, data.QUESTIONS);
  assert.deepEqual(bad, []);
  await close();
});

e2e('どの部活の名前も、判子と重ならず1行で出る', async () => {
  for (const width of [320, 390]) {
    const { page, close } = await open('/?still&seed=4', { ...PHONE, viewport: { width, height: 700 } });
    await page.locator('#start').click();
    await answerAs(page, 'takkyu');
    await page.locator('.ans[data-a="1"]').click();
    await idle(page);
    const bad = await page.evaluate((names) => {
      const guess = document.getElementById('guess');
      const text = document.getElementById('guess-text');
      const stamp = document.getElementById('stamp').getBoundingClientRect();
      const out = [];
      for (const name of names) {
        text.textContent = name;
        guess.dataset.len = String(Math.min(name.length, 7));
        const r = text.getBoundingClientRect();
        // 判子は少し傾いているので、枠どうしが12pxまで重なるのは見た目に問題ない
        if (r.right > stamp.left + 12) out.push(`${name}: 判子に${Math.round(r.right - stamp.left)}px重なる`);
        if (r.height > parseFloat(getComputedStyle(guess).lineHeight) * 1.2) out.push(`${name}: 2行になる`);
      }
      return out;
    }, data.CLUBS.map((c) => c.name));
    assert.deepEqual(bad, [], `幅${width}px`);
    await close();
  }
});

e2e('切り出した全字を、配信された書体だけで描ける', async () => {
  // 共有リンク専用の定型文は、その書体を丸ごと埋めこんでいる /r/miss で調べる。
  const { 'kurenaido-cover': note, ...rest } = usedChars();
  for (const [path, chars] of [['/', rest], ['/r/miss', { 'kurenaido-cover': note }]]) {
    const { page, close } = await open(path);
    try {
      await page.evaluate(async (chars) => {
        for (const [name, text] of Object.entries(chars)) {
          const p = document.createElement('p');
          p.id = name;
          p.style.font = name === 'klee' ? '600 24px "Klee One Text"' : name === 'klee-cover' ? '600 24px "Klee One"' : '24px "Zen Kurenaido"';
          p.textContent = text;
          document.body.append(p);
          await document.fonts.load(p.style.font, text);
        }
        await document.fonts.ready;
      }, chars);
      await checkFonts(page, Object.keys(chars).map((name) => ['#' + name, name.startsWith('klee') ? /Klee One/ : /Zen Kurenaido/]));
    } finally {
      await close();
    }
  }
});

// 書体は、どの文字をどの書体で出すかを決めて切り出している (scripts/lib/charset.mjs)。
// 文言を足したのに切り出しの決まりを直していないと、その字だけ端末の書体で出る。実際に描いた書体を、画面ごとに調べる。
async function strayGlyphs(page) {
  await page.evaluate(() => document.fonts.ready);
  const checked = await page.evaluate(() => {
    const OURS = ['Klee One', 'Klee One Text', 'Zen Kurenaido'];
    const hosts = new Set();
    for (const root of [document.getElementById('sheet'), document.querySelector('dialog[open]')]) {
      if (!root) continue;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const host = node.parentElement;
        // 打ちこまれた名前は、どんな字でも来るので端末の書体で出す
        if (!node.textContent.trim() || host.closest('noscript, title, .typed')) continue;
        if (!host.checkVisibility({ visibilityProperty: true })) continue;
        if (OURS.includes(getComputedStyle(host).fontFamily.split(',')[0].replaceAll('"', '').trim())) hosts.add(host);
      }
    }
    let n = 0;
    for (const host of hosts) host.dataset.fontcheck = String(n++);
    return n;
  });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('DOM.enable');
  await cdp.send('CSS.enable');
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeIds } = await cdp.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: '[data-fontcheck]' });
  const stray = [];
  for (const nodeId of nodeIds) {
    const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
    const outside = fonts.filter((f) => !f.isCustomFont);
    if (!outside.length) continue;
    const { outerHTML } = await cdp.send('DOM.getOuterHTML', { nodeId });
    stray.push(`${outerHTML.replace(/\s+/g, ' ').slice(0, 90)} → ${outside.map((f) => `${f.familyName} で${f.glyphCount}字`).join('、')}`);
  }
  await cdp.detach();
  await page.evaluate(() => document.querySelectorAll('[data-fontcheck]').forEach((n) => n.removeAttribute('data-fontcheck')));
  return { checked, stray };
}

e2e('どの画面でも、決めた書体で出す文字が端末の書体に落ちない', async () => {
  const seen = [];
  const look = async (page, label, atLeast) => {
    const { checked, stray } = await strayGlyphs(page);
    assert.ok(checked >= atLeast, `${label}: 調べた場所が${checked}か所しかない`);
    assert.deepEqual(stray, [], label);
    seen.push(label);
  };
  // 当たる流れ
  let { page, close } = await open();
  await look(page, '表紙', 3);
  await page.locator('#about-open').click();
  await look(page, 'このゲームについて', 5);
  await page.locator('#about button').click();
  await page.locator('#start').click();
  await idle(page);
  await look(page, '質問', 5);
  await answerAs(page, 'takkyu');
  await look(page, '判定', 6);
  await page.locator('.ans[data-a="1"]').click();
  await idle(page);
  await look(page, '当たりの結果', 7);
  await close();

  // 共有されたリンクの表紙
  ({ page, close } = await open('/r/takkyu?still&seed=4'));
  assert.ok(await page.locator('#from').isVisible());
  await look(page, '共有されたリンクの表紙', 4);
  await close();

  // 外れる流れ
  ({ page, close } = await open('/?still&seed=2'));
  await page.locator('#start').click();
  await answerAs(page, 'tennis');
  await page.locator('.ans[data-a="0"]').click();
  await idle(page);
  await look(page, '追試の質問', 5);
  await answerAs(page, 'tennis');
  await look(page, '追試の判定', 6);
  await page.locator('.ans[data-a="0"]').click();
  await idle(page);
  await look(page, '正解を聞く', 10);
  await pickTruth(page, 'suisogaku');
  await idle(page);
  await look(page, '外れの結果', 6);
  await close();
  assert.equal(seen.length, 10);
});

e2e('書体が読みこまれ、画面の文字がその書体で出る', async () => {
  const { page, close } = await open();
  const fonts = await page.evaluate(async () => {
    await Promise.all([document.fonts.load('600 24px "Klee One"', '部'), document.fonts.load('24px "Zen Kurenaido"', '部')]);
    return {
      klee: document.fonts.check('600 24px "Klee One"', '中学の部活、当てます'),
      hand: document.fonts.check('24px "Zen Kurenaido"', '書かなくてよい'),
      title: getComputedStyle(document.querySelector('.title')).fontFamily.split(',')[0].replaceAll('"', ''),
    };
  });
  assert.deepEqual(fonts, { klee: true, hand: true, title: 'Klee One' });
  await close();
});

e2e('動きを止めない設定でも、同じ流れで最後まで進む', async () => {
  resetDb();
  const { page, problems, close } = await open('/?seed=4');
  await page.locator('#start').click();
  const pressed = await answerAs(page, 'takkyu');
  assert.equal(await page.locator('#guess-text').innerText(), '卓球部');
  assert.equal(await page.locator('#guess').evaluate((n) => getComputedStyle(n).visibility), 'visible', '名前が書かれている');
  assert.ok(await page.locator('.ans[data-a="1"]').isVisible());
  await page.locator('.ans[data-a="1"]').click();
  await idle(page);
  await page.waitForTimeout(1200);
  assert.equal(await page.locator('#finish').evaluate((n) => getComputedStyle(n).opacity), '1');
  assert.equal(await page.locator('#stamp').evaluate((n) => getComputedStyle(n).opacity), '1');
  assert.deepEqual(await page.evaluate(() => document.getAnimations().length), 0, '動きがすべて終わっている');
  assert.equal(await page.locator('#clinch .pen:not(.on)').count(), 0, '決め手の印がすべて書かれている');
  assert.equal((await posted(page, 1)).length, 1);
  assert.equal(JSON.parse(plays(app.env)[0].answers).length, pressed.length);
  assert.deepEqual(problems, []);
  await close();
});

e2e('このゲームについてを開いて閉じられる', async () => {
  const { page, close } = await open();
  await page.locator('#about-open').click();
  assert.ok(await page.locator('#about').isVisible());
  const lists = await page.locator('#about .about-items').evaluateAll((uls) => uls.map((ul) => [...ul.children].map((li) => li.textContent.trim())));
  assert.deepEqual(lists, [['質問への答え', '判定した部活', '教えてもらった正解'], ['名前', '学校名', '位置情報']], '記録するものと、しないものを箇条書きで出す');
  assert.deepEqual(await page.locator('#about h3').allInnerTexts(), ['記録するもの', '記録しないもの', '使いみち']);
  assert.doesNotMatch(await page.locator('#about').innerText(), /種類|License|書体/, '遊ぶ人が知る必要のないことは書かない');
  await page.locator('#about button').click();
  assert.ok(await page.locator('#about').isHidden());
  await close();
});

e2e('1ファイル版は、通信なしで最後まで遊べる', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bukatsu-single-'));
  try {
    const file = join(dir, 'single.html');
    execFileSync(process.execPath, ['scripts/build-single.mjs', file]);
    const context = await browser.newContext(PHONE);
    const page = await context.newPage();
    const problems = [];
    const requests = [];
    page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
    page.on('console', (m) => m.type() === 'error' && problems.push(`console: ${m.text()}`));
    page.on('request', (r) => requests.push(r.url().slice(0, 40)));
    await page.goto(`${pathToFileURL(file).href}?still&seed=4`);
    await page.evaluate(() => document.fonts.ready);
    await idle(page);
    const fonts = await page.evaluate(async () => {
      await Promise.all([document.fonts.load('600 24px "Klee One"', '部'), document.fonts.load('24px "Zen Kurenaido"', '部')]);
      return [document.fonts.check('600 24px "Klee One"', '中学の部活、当てます'), document.fonts.check('24px "Zen Kurenaido"', '書かなくてよい')];
    });
    assert.deepEqual(fonts, [true, true], '書体もファイルの中に入っている');

    await page.locator('#start').click();
    await answerAs(page, 'takkyu');
    assert.equal(await page.locator('#guess-text').innerText(), '卓球部');
    await page.locator('.ans[data-a="1"]').click();
    await idle(page);
    assert.equal(await page.locator('#stamp title').textContent(), '的中');
    const share = await shareOf(page);
    assert.equal(share.searchParams.get('url'), null, '戻ってくる先が無いので、リンクは付けない');
    assert.match(share.searchParams.get('text'), /^中学の部活、\d+問で当てられた。/);
    assert.deepEqual(requests.filter((u) => !u.startsWith('file:') && !u.startsWith('data:')), [], 'ファイルの外に何も取りに行かない');
    assert.deepEqual(problems, []);
    await context.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

e2e('枠の中に置く版は、決めた高さの用紙になり、ページの背景を持たない', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bukatsu-embed-'));
  try {
    const file = join(dir, 'embed.html');
    execFileSync(process.execPath, ['scripts/build-single.mjs', file, '--embed', '640']);
    for (const width of [360, 728]) {
      const context = await browser.newContext({ viewport: { width, height: 400 }, locale: 'ja-JP', timezoneId: 'Asia/Tokyo' });
      const page = await context.newPage();
      await page.goto(`${pathToFileURL(file).href}?still&seed=4`);
      await idle(page);
      const box = await page.evaluate(() => ({
        sheet: document.getElementById('sheet').getBoundingClientRect().height,
        page: document.documentElement.scrollHeight,
        body: getComputedStyle(document.body).backgroundColor,
        html: getComputedStyle(document.documentElement).backgroundColor,
      }));
      assert.deepEqual(box, { sheet: 640, page: 640, body: 'rgba(0, 0, 0, 0)', html: 'rgba(0, 0, 0, 0)' }, `幅${width}px。窓の高さに引きずられない`);
      await page.locator('#start').click();
      await answerAs(page, 'badminton');
      await page.locator('.ans[data-a="1"]').click();
      await idle(page);
      assert.equal(await page.evaluate(() => document.documentElement.scrollHeight), 640, '結果が出ても、ページの高さは変わらない');
      assert.ok(await noSideScroll(page));
      await context.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
