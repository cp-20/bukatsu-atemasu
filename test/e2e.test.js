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
import { buildModel, posterior, Game, mulberry32, LIMITS, YES, NO, UNK } from '../public/engine.js';
import { makeFinder } from '../public/names.js';
import { packShare } from '../public/share.js';
import { launch, PHONE } from '../scripts/lib/browser.mjs';
import { idle, screen, answerAs, currentQuestion, pickTruth } from '../scripts/lib/drive.mjs';
import { startApp, plays } from '../scripts/lib/app.mjs';
import { usedChars } from '../scripts/lib/charset.mjs';
import { candidateFor } from '../src/learned.js';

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
const xResultLink = async (page) => (await shareOf(page)).searchParams.get('text').split('\n').at(-1);
async function checkXPost(page, body, slug, answers) {
  const share = await shareOf(page);
  assert.equal(share.origin + share.pathname, 'https://x.com/intent/post');
  const marks = answers.map(([, a]) => (a === 1 ? '1' : a === 0 ? '0' : '2')).join('');
  const link = `${app.origin}/r/${packShare(slug, marks)}?via=x`;
  assert.deepEqual([...share.searchParams], [['text', `${body}\n\n#中学の部活当てます\n${link}`]]);
}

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

// 本番のURLでも全リクエストを手元に閉じる。GA本体は読み込みを検出するだけの代役。
async function measured(t, path, { privacy = false, addon = false } = {}) {
  const context = await browser.newContext(PHONE);
  t.after(() => context.close());
  const page = await context.newPage();
  const external = [];
  const origin = 'https://bukatsu.cp20.dev';
  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) {
      external.push(url.href);
      return route.abort();
    }
    if (url.pathname === '/~partytown/partytown.js') {
      return route.fulfill({ contentType: 'text/javascript', body: 'window.forwardGA = (...args) => (window.forwarded ??= []).push(args)' });
    }
    const response = await context.request.fetch(app.origin + url.pathname + url.search, {
      method: req.method(), data: req.postDataBuffer() ?? undefined, headers: { 'content-type': 'application/json' },
    });
    return route.fulfill({ response });
  });
  await page.addInitScript(({ privacy, addon }) => {
    localStorage.setItem('ga-debug', 'on');
    if (addon) window._gaUserPrefs = { ioo: () => true };
    if (privacy) Object.defineProperty(navigator, 'globalPrivacyControl', { value: true });
    // 最初の空き時間だけ手動で進める。操作直後に延期された分はブラウザに任せる。
    const requestIdle = window.requestIdleCallback;
    window.requestIdleCallback = (callback) => {
      window.runTag = () => {
        window.requestIdleCallback = requestIdle;
        callback();
      };
    };
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => { window.copied = text; } } });
  }, { privacy, addon });
  await page.goto(origin + path, { referer: 'https://example.org/r/private-path?email=private' });
  const logs = () => page.evaluate(() => (window.dataLayer ?? []).map((args) => [...args]));
  const events = async () => (await logs()).filter(([kind]) => kind === 'event').map(([, name, params]) => [name, params]);
  return { page, external, logs, events };
}

e2e('GAは表示後の空き時間にだけ読み、共有からのプレイと再挑戦を重複なく記録する', async (t) => {
  const token = packShare('takkyu', '10210011');
  const { page, external, logs, events } = await measured(t, `/r/${token}?via=line&still&seed=4&email=private#secret`);
  await idle(page);
  await page.waitForFunction(() => window.runTag, undefined, { timeout: 6000 });
  await page.locator('#start').click();
  await idle(page);
  assert.equal(await screen(page), 'play');
  assert.deepEqual(external, []);
  const [first, ...pending] = await logs();
  assert.equal(first?.[0], 'set');
  assert.equal(first[1].send_page_view, false);
  assert.equal(first[1].allow_google_signals, false);
  assert.equal(first[1].allow_ad_personalization_signals, false);
  assert.equal(first[1].page_location, 'https://bukatsu.cp20.dev/');
  assert.equal(first[1].page_title, '中学の部活、当てます');
  assert.equal(first[1].page_referrer, 'https://example.org/');
  assert.equal(pending.filter(([cmd]) => cmd === 'config').length, 1);
  assert.deepEqual((await events()).map(([name]) => name), ['page_view', 'game_start', 'shared_play']);
  assert.deepEqual(external, []);
  await page.evaluate(() => window.runTag());
  await page.waitForFunction(() => window.forwarded?.length, undefined, { timeout: 3000 });
  assert.deepEqual(external, []);
  assert.equal(await page.locator('script[src*="partytown.js"]').getAttribute('fetchpriority'), 'low');
  assert.equal(await page.locator('script[type="text/partytown"][data-ptworkeronly]').count(), 1);
  const answers = await answerAs(page, 'takkyu');
  await page.locator('.ans[data-a="1"]').click();
  await idle(page);
  await page.locator('#copy').click();
  await page.locator('#again').click();
  await idle(page);
  const list = await events();
  assert.deepEqual(list.map(([name]) => name), ['page_view', 'game_start', 'shared_play', 'guess_shown', 'game_complete', 'share', 'game_start']);
  for (const [, params] of list) {
    assert.equal(params.entry_point, 'shared');
    assert.equal(params.share_via, 'line');
  }
  assert.equal(list[4][1].game_outcome, 'hit');
  assert.equal(list[4][1].question_count, answers.length);
  assert.ok(Number.isInteger(list[4][1].play_seconds));
  assert.equal(list[5][1].method, 'copy');
  assert.equal(list[5][1].content_type, 'result');
  assert.equal(list.at(-1)[1].play_type, 'replay');
  assert.doesNotMatch(JSON.stringify(await logs()), new RegExp(`${token}|private|seed|secret|卓球|takkyu|10210011|/r/|answers|pid`));
  assert.deepEqual(await page.evaluate(() => window.forwarded), await logs());
});

e2e('別スレッドで計測を初期化する。タグを読み込む前にページ情報を設定し、停止時は計測を無効にする', async (t) => {
  const context = await browser.newContext(PHONE);
  t.after(() => context.close());
  const page = await context.newPage();
  await context.route('**/app.js*', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, body: (await res.text()).replaceAll('bukatsu.cp20.dev', '127.0.0.1') });
  });
  const external = [];
  await context.route('https://**/*', async (route) => {
    external.push(route.request().url());
    // ここは計測先の代役。タグを動かすスレッド内で実際に受け取れた値を返す。
    const body = `const initial = Array.from(window.dataLayer, a => [...a]);
      const report = () => fetch('https://www.google-analytics.com/g/collect', {
        method: 'POST', body: JSON.stringify({ initial, date: initial[2][1] instanceof Date, disabled: window['ga-disable-G-4BSH8779M1'] })
      });
      report();
      const timer = setInterval(() => { if (window['ga-disable-G-4BSH8779M1']) { clearInterval(timer); report(); } }, 100);`;
    return route.fulfill({
      headers: { 'Access-Control-Allow-Origin': app.origin, 'Access-Control-Allow-Credentials': 'true' },
      contentType: 'text/javascript', body: route.request().method() === 'GET' ? body : '',
    });
  });
  await page.addInitScript(() => localStorage.setItem('ga-debug', 'on'));
  const report = () => context.waitForEvent('requestfinished', (r) => r.url().includes('/g/collect')).then((r) => JSON.parse(r.postData()));
  const first = report();
  const token = packShare('takkyu', '10210011');
  await page.goto(app.origin + '/r/' + token + '?via=line&email=private&still');
  const { initial, date } = await first;
  assert.deepEqual(external, ['https://www.googletagmanager.com/gtag/js?id=G-4BSH8779M1', 'https://www.google-analytics.com/g/collect']);
  assert.equal(date, true);
  assert.deepEqual(initial.slice(0, 4).map((a) => a[0]), ['set', 'consent', 'js', 'config']);
  assert.equal(initial[0][1].send_page_view, false);
  assert.equal(initial[0][1].page_location, app.origin + '/');
  assert.doesNotMatch(JSON.stringify(initial), /private|\/r\/|卓球部/);
  assert.equal(await page.locator('script[src*="googletagmanager"]:not([type^="text/partytown"])').count(), 0);
  const stopped = report();
  await page.evaluate(() => { window._gaUserPrefs = { ioo: () => true }; });
  await page.locator('#start').click();
  assert.equal((await stopped).disabled, true);
  assert.equal(await screen(page), 'play');
});

e2e('GAの外れは追試後に1回だけ数え、正解の自由入力も不明な共有元も送らない', async (t) => {
  const { page, events, logs } = await measured(t, '/?still&seed=2&via=秘密');
  await page.locator('#start').click();
  for (let i = 0; i < 2; i++) {
    await answerAs(page, 'tennis');
    await page.locator('.ans[data-a="0"]').click();
  }
  await idle(page);
  await page.locator('#other-input').fill('ここだけの部活');
  await page.locator('#other-input').press('Enter');
  await idle(page);
  const list = await events();
  assert.deepEqual(list.map(([name]) => name), ['page_view', 'game_start', 'guess_shown', 'retry_start', 'guess_shown', 'game_complete']);
  assert.equal(list.at(-1)[1].game_outcome, 'miss');
  assert.equal(list[4][1].guess_stage, 'retry');
  assert.doesNotMatch(JSON.stringify(await logs()), /秘密|ここだけ|テニス|tennis|private|truth|answers/);
});

e2e('あるあるの本文・部活・投稿番号はGAに渡さず、共有からの挑戦を判別する', async (t) => {
  resetDb();
  const { page, events, logs } = await measured(t, '/?still&seed=4');
  await page.locator('#start').click();
  await answerAs(page, 'takkyu');
  await page.locator('.ans[data-a="1"]').click();
  await page.locator('#thread textarea').fill('体育館に転がるピンポン球を追いかける。');
  await page.locator('#thread button[type="submit"]').click();
  await page.locator('#thread .like').click();
  await page.locator('#thread .like[aria-pressed="true"]').waitFor();
  await page.locator('#thread .send').click();
  const url = await page.evaluate(() => window.copied);
  assert.match(url, /^https:\/\/bukatsu\.cp20\.dev\/aruaru\/\d+\?via=copy$/);
  assert.deepEqual((await events()).slice(-3).map(([name]) => name), ['aruaru_post', 'aruaru_like', 'share']);
  assert.equal((await events()).at(-1)[1].content_type, 'aruaru');
  assert.doesNotMatch(JSON.stringify(await logs()), /卓球部|takkyu|ピンポン|post_id|device/);
  await page.goto(url);
  await page.locator('#thread .like').waitFor();
  assert.doesNotMatch(JSON.stringify(await logs()), /卓球部|takkyu|ピンポン|aruaru\/\d/);
  await page.locator('a[href*="#play"]').click();
  await page.waitForSelector('#sheet[data-screen="play"]', { timeout: 4000 });
  const list = await events();
  assert.equal(list[1][1].entry_point, 'aruaru');
  assert.equal(list[1][1].share_via, 'copy');
  assert.equal(list[2][0], 'shared_play');
  await page.goto(url.split('?')[0]);
  await page.locator('a[href*="#play"]').click();
  await page.waitForSelector('#sheet[data-screen="play"]', { timeout: 4000 });
  const direct = await events();
  assert.equal(direct[1][1].share_via, 'untagged');
  assert.equal(direct[2][0], 'shared_play');
});

e2e('計測を止めた端末や不正な結果URLでは、GAの準備も通信もしない', async (t) => {
  for (const [path, options] of [['/?still', { addon: true }], ['/?still', { privacy: true }], ['/r/unknown?still', {}]]) {
    const { page, logs, external } = await measured(t, path, options);
    if (!path.startsWith('/aruaru/')) {
      await page.locator('#start').click();
      await idle(page);
    }
    assert.deepEqual(await logs(), []);
    assert.deepEqual(external, []);
    assert.equal(await page.evaluate(() => typeof window.runTag), 'undefined');
  }
});

e2e('アドオンが遅れて停止を通知した場合も、待機中のGAを読み込まない', async (t) => {
  const { page, external } = await measured(t, '/?still');
  await page.waitForFunction(() => !!window.runTag);
  await page.evaluate(() => {
    document.documentElement.setAttribute('data-google-analytics-opt-out', '');
    window.runTag();
  });
  assert.equal(await page.locator('script[src*="partytown"]').count(), 0);
  assert.deepEqual(external, []);
});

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
      await page.goto(app.origin + '/r/' + packShare(id, '01021'), { waitUntil: 'domcontentloaded' });
      await idle(page);
      const text = (await page.locator('#from').textContent()).replace(/\s/g, '');
      assert.ok(text.includes(data.CLUBS.find((c) => c.id === id)?.name ?? '逃げ切った'), id);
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
  assert.equal(await page.locator('.head time, #date').count(), 0);
  await page.locator('#start').click();
  const pressed = await answerAs(page, 'takkyu');
  assert.equal(await screen(page), 'verdict');
  assert.equal(await page.title(), '判定 | 中学の部活、当てます');
  assert.equal(await page.locator('#say-pre').innerText(), 'あなたは中学のとき、');
  assert.equal(await page.locator('#guess-text').innerText(), '卓球部');
  assert.equal(await page.locator('#cells li').count(), pressed.length, '解答欄は、判定のあいだも残る');
  assert.ok(await page.locator('#stamp').isHidden());

  await page.locator('.ans[data-a="1"]').click();
  await idle(page);
  assert.equal(await page.locator('#stamp title').textContent(), '的中');
  assert.ok(await page.locator('#stamp').isVisible());
  assert.ok(await page.locator('#clinch-box').isHidden());
  assert.doesNotMatch((await visibleText(page)).join(''), /決め手/);
  assert.ok(await page.locator('#memo').isHidden());
  await page.locator('#thread h2').waitFor();
  assert.equal(await page.locator('#thread h2').textContent(), '卓球部あるある');
  assert.ok(await page.locator('#stats').isHidden(), '集計が無いうちは、数字を出さない');
  assert.ok(await page.locator('#controls').isHidden());
  assert.ok(await page.locator('#finish').isVisible());

  assert.equal(await page.title(), `卓球部、${pressed.length}問で的中 | 中学の部活、当てます`);
  await checkXPost(page, `卓球部だったの、${pressed.length}問でバレた。`, 'takkyu', pressed);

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
  resetDb();
  assert.deepEqual(await visibleText(page), ['部活動調査票', '中学の部活、', '当てます', 'はじめる', '遊び方'], '表紙');

  await page.locator('#start').click();
  await idle(page);
  const head = ['中学の部活、当てます'];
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
  await page.locator('#thread textarea').waitFor();
  const texts = await visibleText(page);
  const send = await page.evaluate(() => navigator.share ? '友達に送る' : 'LINEで送る');
  assert.deepEqual(texts, [...head, 'あなたは中学のとき、', '卓球部', 'でしたね', '結果を共有', 'Xで共有', send, 'リンクをコピー', 'もう一度', '卓球部あるある', '部活名と本文が公開されます', '匿名で投稿'], '結果');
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

e2e('印を見せている間と次の質問が出始めたときの連打は回答に数えない', async (t) => {
  const { page, close } = await open('/?seed=4');
  t.after(close);
  await page.locator('#start').click();
  await idle(page);
  // 経過時間の推測ではなく、ボタンを押した直後と質問番号の更新直後にもう一度押す。
  const busy = await page.evaluate(async () => {
    const number = document.getElementById('qno');
    const repeated = document.querySelector('.ans[data-a="0"]');
    const states = [];
    function repeat() {
      states.push(document.documentElement.dataset.busy);
      repeated.click();
    }
    const changed = new Promise((resolve) => {
      const observer = new MutationObserver(() => {
        observer.disconnect();
        repeat();
        resolve();
      });
      observer.observe(number, { childList: true });
    });
    document.querySelector('.ans[data-a="1"]').click();
    repeat();
    await changed;
    return states;
  });
  assert.deepEqual(busy, ['1', '1']);
  await idle(page);
  assert.equal(await page.locator('#qno').innerText(), '第2問');
  assert.equal(await page.locator('#cells li').count(), 2);
  await page.locator('.ans[data-a="0"]').click();
  await idle(page);
  assert.equal(await page.locator('#qno').innerText(), '第3問');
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
  assert.equal(await page.title(), '第2問 | 中学の部活、当てます');
  assert.equal(await page.locator('#cells li').count(), 2);
  await page.locator('#back').click();
  await idle(page);
  assert.equal((await currentQuestion(page)).id, first.id);
  assert.equal(await page.title(), '第1問 | 中学の部活、当てます');
  assert.equal(await page.locator('#cells li').count(), 1);
  await close();
});

e2e('外れたら追試をして、当たればそう記録する', async () => {
  resetDb();
  const { page, problems, close } = await open();
  await page.locator('#start').click();
  const firstRound = await answerAs(page, 'takkyu');
  await page.locator('.ans[data-a="0"]').click(); // 卓球部と言われたが、ちがうと答える
  const retry = await answerAs(page, 'badminton');
  assert.equal(await screen(page), 'verdict');
  assert.equal(await page.title(), '追試の判定 | 中学の部活、当てます');
  assert.equal(await page.locator('#say-pre').innerText(), 'では、');
  assert.equal(await page.locator('#say-post').innerText(), 'でしょうか');
  assert.deepEqual(await page.locator('#wrong li').allInnerTexts(), ['卓球部']);
  const second = await page.locator('#guess-text').innerText();
  assert.notEqual(second, '卓球部');

  await page.locator('.ans[data-a="1"]').click();
  await idle(page);
  assert.equal(await page.locator('#stamp title').textContent(), '的中');
  assert.equal(await page.title(), `${second}、追試で的中 | 中学の部活、当てます`);
  const [row] = await posted(page, 1);
  assert.equal(row.hit, 2);
  assert.equal(row.g1, 'takkyu');
  assert.equal(data.CLUBS.find((c) => c.id === row.g2).name, second);
  await checkXPost(page, `最初は卓球部って言われたのに、\n追試で${second}ってバレた。`, row.g2, [...firstRound, ...retry]);
  assert.equal(row.truth, row.g2);
  assert.deepEqual(problems, []);
  await close();
});

e2e('小さな画面でも全問△で上限まで進み、追試を含む全回答を保存して共有できる', async (t) => {
  resetDb();
  const { page, problems, close } = await open('/?still&seed=19', { ...PHONE, viewport: { width: 320, height: 568 } });
  t.after(close);
  await page.locator('#start').click();
  const answers = [];
  const wrong = [];
  for (const count of [LIMITS.maxQ, LIMITS.extraQ]) {
    for (let i = 0; i < count; i++) {
      await idle(page);
      assert.equal(await screen(page), 'play');
      assert.equal(await page.locator('#qno').innerText(), `${wrong.length ? '追試' : ''}第${answers.length + 1}問`);
      answers.push([(await currentQuestion(page)).id, UNK]);
      await page.locator('.ans[data-a="-1"]').click();
    }
    await idle(page);
    assert.equal(await screen(page), 'verdict');
    assert.equal(await page.locator('#cells li').count(), answers.length);
    assert.ok(await noSideScroll(page));
    wrong.push(await page.locator('#guess-text').innerText());
    await page.locator('.ans[data-a="0"]').click();
  }
  await idle(page);
  const [row] = await posted(page, 1);
  assert.equal(new Set(answers.map(([id]) => id)).size, answers.length);
  assert.deepEqual(JSON.parse(row.answers), answers);
  await pickTruth(page, 'quiz');
  await idle(page);
  await checkXPost(page, `${wrong[0]}でも${wrong[1]}でもありません。\nクイズ研究部でした。`, 'miss', answers);
  assert.ok(await noSideScroll(page));
  assert.deepEqual(problems, []);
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
  assert.equal(await page.title(), '正解の部活は？ | 中学の部活、当てます');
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
  assert.equal(await page.title(), '追試もはずれ | 中学の部活、当てます');
  await checkXPost(page, `${wrong[0]}でも${wrong[1]}でもありません。\n馬術部でした。`, 'miss', [...first, ...second]);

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

e2e('正解の保存を待たずに結果を出し、保存できないときは覚えたと伝えない', async (t) => {
  resetDb();
  const { page, close } = await open('/?still&seed=2');
  t.after(close);
  const gate = Promise.withResolvers();
  await page.route('**/api/plays', async (route) => {
    if (!route.request().postDataJSON().truth) return route.continue();
    await gate.promise;
    return route.fulfill({ status: 503, body: '' });
  });
  await page.locator('#start').click();
  for (let i = 0; i < 2; i++) {
    await answerAs(page, 'tennis');
    await page.locator('.ans[data-a="0"]').click();
  }
  await idle(page);
  await page.locator('.chip').first().click();
  await page.locator('#again').waitFor({ timeout: 2000 });
  const memo = page.locator('#memo');
  assert.doesNotMatch(await memo.innerText(), /覚え/);
  gate.resolve();
  await page.getByText('記録できませんでした', { exact: true }).waitFor({ timeout: 2000 });
  assert.doesNotMatch(await memo.innerText(), /覚え/);
  assert.equal((await posted(page, 1))[0].truth, null);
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
  assert.match((await shareOf(page)).searchParams.get('text'), /\n吹奏楽部でした。\n\n#/);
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

  // 一部が既存の名前と同じでも、別の活動として照合できるときは省略しない
  ({ page, problems, close } = await miss());
  await page.locator('#other-input').fill('ローラーホッケー部');
  assert.ok(await page.locator('#propose').isHidden());
  await page.locator('#other-input').press('Enter');
  await idle(page);
  assert.equal(await page.locator('#guess-text').innerText(), 'ローラーホッケー部');
  assert.equal((await sent()).truth_other, 'ローラーホッケー部');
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
  assert.equal(memo, '覚えておきます。次は当てます');
  assert.equal(await page.locator('#clinch-label').innerText(), '読み違い');
  assert.match((await shareOf(page)).searchParams.get('text'), /\n物理部 \(電気部\)でした。\n\n#/);
  assert.ok(await noSideScroll(page));
  row = await sent();
  assert.ok(likely.some((c) => c.id === row.truth));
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

  // 次に当たったときは、前の読み違いが残らない
  await page.locator('#again').click();
  await answerAs(page, 'takkyu');
  await page.locator('.ans[data-a="1"]').click();
  await idle(page);
  assert.ok(await page.locator('#clinch-box').isHidden());
  await page.locator('#thread h2').waitFor();
  assert.deepEqual(problems, []);
  await close();
});

e2e('通常の表紙では飾りの回答を描き、トップには専用の画像がある', async () => {
  const plain = await open('/?still');
  const res = await plain.page.request.get(app.origin + '/og/default.png');
  assert.equal(res.status(), 200);
  assert.equal(res.headers()['content-type'], 'image/png');
  assert.ok(await plain.page.locator('#from').isHidden());
  assert.equal(await plain.page.locator('#sample .pen.on').count(), 15, '通常の表紙にだけ飾りの回答を描く');
  assert.equal(await plain.page.locator('#sample-stamp').count(), 0);
  await plain.close();
});

e2e('結果を端末から送れる。キャンセルは何もせず、コピー不可なら選択できるURLを出す', async (t) => {
  const { page, problems, close } = await open();
  t.after(close);
  await page.evaluate(() => {
    navigator.share = async (data) => {
      window.shared = data;
      throw new DOMException('取り消し', 'AbortError');
    };
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => { window.copied = text; } } });
  });
  await page.locator('#start').click();
  await answerAs(page, 'takkyu');
  await page.locator('.ans[data-a="1"]').click();
  await idle(page);
  const result = new URL(await xResultLink(page));
  assert.ok(await page.locator('#line').isHidden());
  await page.locator('#native').click();
  const sent = await page.evaluate(() => window.shared);
  assert.equal(sent.url, result.origin + result.pathname + '?via=native');
  assert.match(sent.text, /卓球部.*[？]/s);
  assert.equal(await page.evaluate(() => window.copied), undefined);
  const copy = page.locator('#copy');
  await copy.click();
  const link = result.origin + result.pathname + '?via=copy';
  assert.equal(await page.evaluate(() => window.copied), link);
  assert.equal(await copy.innerText(), 'コピーしました');
  await page.evaluate(() => { navigator.clipboard.writeText = async () => { throw new Error('denied'); }; });
  await copy.click();
  const manual = page.locator('#finish input[readonly]');
  assert.equal(await manual.inputValue(), link);
  assert.ok(await manual.evaluate((el) => el.selectionEnd - el.selectionStart === el.value.length));
  await page.locator('#again').click();
  await idle(page);
  assert.equal(await manual.count(), 0);
  assert.deepEqual(problems, []);
});

e2e('共有メニューのない端末ではLINEへ送れる。手入力の文字はリンクやLINEの本文に載らない', async (t) => {
  const { page, close, problems } = await open('/?still&seed=2');
  t.after(close);
  await page.evaluate(() => { navigator.share = undefined; });
  await page.locator('#start').click();
  for (let i = 0; i < 2; i++) {
    await answerAs(page, 'tennis');
    await page.locator('.ans[data-a="0"]').click();
  }
  await idle(page);
  await page.locator('#other-input').fill('テスト学校専用部');
  await page.locator('#other-input').press('Enter');
  await idle(page);
  assert.ok(await page.locator('#native').isHidden());
  const line = new URL(await page.locator('#line').getAttribute('href'));
  assert.equal(line.origin + line.pathname, 'https://social-plugins.line.me/lineit/share');
  assert.match(line.searchParams.get('text'), /当てられなかった/);
  assert.doesNotMatch(decodeURIComponent(line.href), /テスト学校/);
  assert.equal(line.searchParams.get('url'), (await xResultLink(page)).replace('?via=x', '?via=line'));
  assert.deepEqual(problems, []);
});

e2e('共有元のタイトルは表紙だけ。追試で答えずに終えたら自分の問数を共有し、再挑戦で第1問に戻る', async (t) => {
  resetDb();
  const { page, close, problems } = await open(`/r/${packShare('takkyu', '10210011')}?still&seed=4&via=x`);
  t.after(close);
  const cover = await page.title();
  assert.match(cover, /卓球部/);
  await page.locator('#start').click();
  await idle(page);
  const answers = [];
  for (const prefix of ['', '追試・']) {
    assert.equal(await page.title(), `${prefix}第${answers.length + 1}問 | 中学の部活、当てます`);
    while (await screen(page) === 'play') {
      answers.push([(await currentQuestion(page)).id, -1]);
      await page.locator('.ans[data-a="-1"]').click();
      await idle(page);
    }
    await page.locator('.ans[data-a="0"]').click();
    await idle(page);
  }
  await page.locator('#skip').click();
  await idle(page);
  assert.equal(await page.title(), `${answers.length}問、逃げ切った | 中学の部活、当てます`);
  await checkXPost(page, `${answers.length}問、逃げ切った。`, 'miss', answers);
  await page.locator('#again').click();
  await idle(page);
  assert.equal(await page.title(), '第1問 | 中学の部活、当てます');
  assert.equal(await page.locator('meta[property="og:title"]').getAttribute('content'), cover);
  assert.deepEqual(problems, []);
});

e2e('答えの並びが付いたリンクを開くと、貼った人の並びが表紙に出て、その並びの画像が付く', async () => {
  const marks = '10210011';
  const token = packShare('takkyu', marks);
  const { page, problems, close } = await open(`/r/${token}?still`);
  assert.equal(await page.locator('#start').innerText(), '私のも当てて');
  assert.equal((await page.locator('#from').innerText()).replace(/\s/g, ''), '卓球部、8問でバレた。そっちは？');
  const shown = await page.locator('#sample li').evaluateAll((cells) => cells.map((cell) => cell.querySelector('use')?.getAttribute('href') ?? ''));
  assert.deepEqual(shown, [...[...marks].map((code) => ({ 1: '#m-yes', 0: '#m-no', 2: '#m-unk' })[code]), '', ''], '実際の並びを最後の行まで表示する');
  const image = await page.locator('meta[property="og:image"]').getAttribute('content');
  assert.equal(new URL(image).pathname, `/card/${token}.png`);
  // ブラウザが画像として開ける
  const size = await page.evaluate(async (src) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    return [img.naturalWidth, img.naturalHeight];
  }, image);
  assert.deepEqual(size, [1200, 630]);
  assert.ok(await noSideScroll(page));
  assert.deepEqual(problems, []);
  await close();

  // 追試まで進んだ人の並びは、ますを足して全部書く
  const long = await open(`/r/${packShare('miss', '10'.repeat(11) + '2')}?still`);
  assert.equal(await long.page.locator('#sample li').count(), 24);
  assert.equal(await long.page.locator('#sample .pen.on').count(), 23);
  assert.equal((await long.page.locator('#from').innerText()).replace(/\s/g, ''), '23問、逃げ切った。そっちは？');
  for (const [width, height] of [[320, 568], [360, 640], [390, 760], [430, 900]]) {
    await long.page.setViewportSize({ width, height });
    assert.equal(await long.page.locator('#sample .pen:visible').count(), 23);
    assert.ok(await noSideScroll(long.page));
    const box = await long.page.locator('#start').boundingBox();
    assert.ok(box.y + box.height <= height, `ボタンを画面内に ${width}×${height}`);
  }
  assert.deepEqual(long.problems, []);
  await long.close();
});

e2e('みんなの回答がたまると、プレイ回数と的中率を出し、推論に混ぜる', async () => {
  resetDb();
  const tally = { n: 1300, hit1: 880, hit2: 120, miss: 300, clubs: { takkyu: [200, 148] }, cells: {} };
  app.env.DB.raw.prepare('UPDATE snapshot SET body = ? WHERE id = 1').run(JSON.stringify(tally));
  const { page, close } = await open();
  await page.locator('#crowd').waitFor();
  assert.equal(await page.locator('#crowd').innerText(), 'みんなで1,300回挑戦、的中率77%');
  await page.locator('#start').click();
  await answerAs(page, 'takkyu');
  await page.locator('.ans[data-a="1"]').click();
  await idle(page);
  assert.equal(await page.locator('#stats').innerText(), '卓球部の的中率74% (200回)');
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

e2e('最初の集計が遅くてもすぐ回答できる。回答後に届いた集計で途中の出題を変えない', async (t) => {
  const context = await browser.newContext(PHONE);
  t.after(() => context.close());
  const page = await context.newPage();
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  await page.route('**/api/model', async (route) => {
    await gate.promise;
    const responses = Object.fromEntries(data.QUESTIONS.map(({ id }) => [id, id === 'mame' ? [1000, 0] : [0, 100000]]));
    await route.fulfill({ json: { n: 100, hit1: 80, hit2: 10, miss: 10, clubs: {}, cells: {}, responses } });
  });
  await page.goto(app.origin + '/?still&seed=7');
  await page.locator('#start').click();
  const reference = new Game(buildModel(data), mulberry32(7));
  for (let i = 0; i < 4; i++) {
    await idle(page);
    assert.equal((await currentQuestion(page)).id, data.QUESTIONS[reference.question].id);
    if (i === 1) {
      gate.resolve();
      await page.waitForFunction(() => {
        const text = document.getElementById('crowd').textContent;
        return text.includes('100') && text.includes('90%');
      }, null, { timeout: 3000 });
    }
    await page.locator('.ans[data-a="1"]').click();
    reference.answer(YES);
  }
});

e2e('開いたままの「もう一度」でも、新しい集計を待たずに始め、届いたら次の出題に使う', async (t) => {
  resetDb();
  t.after(resetDb);
  const { page, close, problems } = await open();
  t.after(close);
  await page.waitForLoadState('networkidle');
  let requests = 0;
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  await page.route('**/api/model', async (route) => {
    requests++;
    const responses = await gate.promise;
    await route.fulfill({ json: { n: 50000, hit1: 45000, hit2: 3000, miss: 2000, clubs: {}, cells: {}, responses } });
  });
  await page.locator('#start').click();
  await answerAs(page, 'takkyu');
  await page.locator('.ans[data-a="1"]').click();
  await idle(page);
  assert.equal(requests, 0, '表紙で集計を読んだばかりなら取り直さない');

  await page.clock.setFixedTime(Date.now() + 6 * 60_000);
  await page.locator('#again').click();
  await idle(page);
  const first = await currentQuestion(page);
  const easy = first.id === 'sunrise' ? 'mame' : 'sunrise';
  // この1問だけ○×で答えてもらえた集計を、第1問の表示後に返す。
  gate.resolve(Object.fromEntries(data.QUESTIONS.map(({ id }) => [id, id === easy ? [2000, 0] : [0, 2000]])));
  await page.waitForFunction(() => document.getElementById('crowd').textContent.includes('50,000'), null, { timeout: 3000 });
  assert.equal(requests, 1);
  assert.equal((await currentQuestion(page)).id, first.id, '答えようとしている質問を差し替えない');
  await page.locator('.ans[data-a="1"]').click();
  await idle(page);
  assert.equal((await currentQuestion(page)).id, easy);
  assert.deepEqual(problems, []);
});

e2e('集計の取り直しに失敗したら、前回の集計で遊び、次の回に取り直す', async (t) => {
  resetDb();
  t.after(resetDb);
  const tally = { n: 100, hit1: 80, hit2: 10, miss: 10, clubs: {}, cells: {} };
  app.env.DB.raw.prepare('UPDATE snapshot SET body = ? WHERE id = 1').run(JSON.stringify(tally));
  const { page, close, problems } = await open();
  t.after(close);
  await page.locator('#crowd').waitFor();
  let requests = 0;
  await page.route('**/api/model', (route) => ++requests === 1
    ? route.fulfill({ contentType: 'application/json', body: 'null' })
    : route.fulfill({ json: { ...tally, n: 101, hit1: 81 } }));
  await page.clock.setFixedTime(Date.now() + 6 * 60_000);
  await page.locator('#start').click();
  await answerAs(page, 'takkyu');
  await page.locator('.ans[data-a="1"]').click();
  await idle(page);
  assert.equal(requests, 1);
  assert.match(await page.locator('#stats').innerText(), /90% \(100回\)/);
  await page.locator('#again').click();
  await page.waitForFunction(() => document.getElementById('crowd').textContent.includes('101回'), null, { timeout: 3000 });
  assert.deepEqual(problems, []);
});

e2e('新しく覚えた部活を予想し、的中の記録と共有リンクにも同じ部活と答えが残る', async (t) => {
  resetDb();
  t.after(resetDb);
  const horse = candidateFor('馬術部');
  const cells = Object.fromEntries(data.QUESTIONS.map(({ id }, i) => [id, { [horse.id]: i * 7 % 19 < 10 ? [3, 0] : [0, 3] }]));
  const tally = { n: 51, hit1: 0, hit2: 0, miss: 51, additions: [horse], clubs: { [horse.id]: [51, 0] }, cells };
  app.env.DB.raw.prepare('UPDATE snapshot SET body = ? WHERE id = 1').run(JSON.stringify(tally));
  const { page, close, problems } = await open('/?still&seed=3');
  t.after(close);
  await page.locator('#crowd').waitFor();
  await page.locator('#start').click();
  const marks = [];
  await idle(page);
  while (await screen(page) === 'play') {
    const { id } = await currentQuestion(page);
    const a = cells[id][horse.id][0] ? 1 : 0;
    marks.push(a);
    await page.locator(`.ans[data-a="${a}"]`).click();
    await idle(page);
  }
  assert.equal(await page.locator('#guess-text').innerText(), horse.name);
  await page.locator('.ans[data-a="1"]').click();
  await idle(page);
  const [play] = await posted(page, 1);
  assert.equal(play.truth, horse.id);
  assert.equal(play.g1, horse.id);
  assert.equal(play.hit, 1);
  const link = await xResultLink(page);
  assert.equal(link, `${app.origin}/r/${packShare(horse.id, marks.join(''))}?via=x`);
  await page.goto(link + '&still');
  await idle(page);
  assert.ok((await page.locator('#from').textContent()).includes(horse.name));
  assert.equal(await page.locator('#sample .pen.on').count(), marks.length);
  const image = await page.locator('meta[property="og:image"]').getAttribute('content');
  assert.equal((await page.request.get(image)).status(), 200);
  assert.deepEqual(problems, []);
});

e2e('小さい画面でも的中の直後に共有ともう一度が見える', async (t) => {
  resetDb();
  const { page, close } = await open('/?still&seed=5', { ...PHONE, viewport: { width: 320, height: 568 } });
  t.after(close);
  await page.locator('#start').click();
  await answerAs(page, 'handball');
  await page.locator('.ans[data-a="1"]').click();
  await idle(page);
  await page.locator('#thread textarea').waitFor();
  for (const id of ['share', 'line', 'copy', 'again']) {
    const box = await page.locator('#' + id).boundingBox();
    assert.ok(box.height >= 44 && box.y + box.height <= 568, `${id}の下端が${box.y + box.height}px`);
  }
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
  // 共有リンク専用の定型文は、その書体を丸ごと埋めこんでいる 外れの共有ページで調べる。
  const { 'kurenaido-cover': note, ...rest } = usedChars();
  for (const [path, chars] of [['/', rest], ['/r/' + packShare('miss', '01021'), { 'kurenaido-cover': note }]]) {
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

async function showAllPostHeadings(page) {
  const title = page.locator('h1');
  await title.evaluate(async (h, names) => {
    h.textContent = names + 'あるある';
    // 差し替えた直後は書体が読み込み済みでも、実際に描いた字の一覧がまだ空のことがある。
    await document.fonts.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, data.CLUBS.map((c) => c.name).join(''));
  return title;
}

e2e('投稿の部名を切り出した書体でも、画素比1の画面で元の字と線の位置が揃う', async (t) => {
  resetDb();
  t.after(resetDb);
  const db = app.env.DB.raw;
  const play = db.prepare("INSERT INTO plays(pid,v,answers,n,g1,truth,hit) VALUES ('font','test','[]',5,'takkyu','takkyu',1)").run();
  const row = db.prepare("INSERT INTO aruaru(play_id,club,author,body) VALUES (?, 'takkyu', 'test', '卓球のあるある')").run(play.lastInsertRowid);
  const page = await browser.newPage({ deviceScaleFactor: 1, locale: 'ja-JP' });
  t.after(() => page.close());
  await page.goto(app.origin + '/aruaru/' + row.lastInsertRowid);
  const title = await showAllPostHeadings(page);
  const compact = await title.screenshot();
  await title.evaluate(async (h) => {
    const full = new FontFace('Reference', 'url(/fonts/klee.woff2)', { weight: '600' });
    document.fonts.add(await full.load());
    h.style.fontFamily = 'Reference';
  });
  assert.ok(compact.equals(await title.screenshot()), '見出し用の書体で線の位置が変わった');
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
  await look(page, '遊び方', 5);
  await page.getByRole('button', { name: '閉じる' }).click();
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
  ({ page, close } = await open('/r/' + packShare('takkyu', '01021') + '?still&seed=4'));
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
  assert.ok(await page.locator('#thread textarea').isVisible());
  assert.equal((await posted(page, 1)).length, 1);
  assert.equal(JSON.parse(plays(app.env)[0].answers).length, pressed.length);
  assert.deepEqual(problems, []);
  await close();
});

e2e('遊び方では短い一言と3つの答えだけを案内し、そのまま遊べる', async (t) => {
  const { page, close } = await open('/?still', { ...PHONE, viewport: { width: 320, height: 568 } });
  t.after(close);
  await page.locator('#about-open').click();
  const dialog = page.getByRole('dialog', { name: '遊び方' });
  assert.ok(await dialog.isVisible());
  const copy = (await dialog.innerText()).replace(/\s/g, '');
  assert.match(copy, /中学の部活.*質問/);
  assert.ok(copy.length <= 60, copy);
  assert.deepEqual(await dialog.locator('li').allInnerTexts(), ['はい', 'いいえ', 'わからない']);
  assert.ok(await dialog.evaluate((d) => d.scrollHeight === d.clientHeight && d.scrollWidth === d.clientWidth));
  assert.equal(await dialog.locator('.privacy[open], input').count(), 0);
  await dialog.locator('.privacy summary').click();
  assert.ok(await dialog.locator('a[href^="https://tools.google.com/dlpage/gaoptout"]').isVisible());
  await dialog.getByRole('button', { name: '閉じる' }).click();
  await page.locator('#about-open').click();
  assert.equal(await dialog.locator('.privacy[open]').count(), 0);
  await dialog.getByRole('button', { name: 'はじめる' }).click();
  await idle(page);
  assert.ok(await dialog.isHidden());
  assert.equal(await screen(page), 'play');
});

e2e('的中の下に部活ごとのあるあるが並ぶ。2台で投稿、いいね、取り消し、削除を試す', async (t) => {
  resetDb();
  const hit = async (seed, width) => {
    const { page, close } = await open('/?still&seed=' + seed, { ...PHONE, viewport: { width, height: 720 } });
    t.after(close);
    assert.equal(await page.locator('#thread textarea').count(), 0);
    await page.locator('#start').click();
    await answerAs(page, 'takkyu');
    await page.locator('.ans[data-a="1"]').click();
    await page.locator('#thread h2').waitFor({ timeout: 5000 });
    await page.locator('#thread textarea').waitFor({ timeout: 5000 });
    assert.ok(await noSideScroll(page));
    const form = page.locator('#thread form');
    assert.equal(await form.getByRole('textbox').evaluate((el) => document.getElementById(el.getAttribute('aria-describedby'))?.textContent), '部活名と本文が公開されます');
    assert.ok(await form.getByRole('button', { name: '匿名で投稿' }).isVisible());
    const heading = await page.getByRole('heading', { name: '結果を共有' }).boundingBox();
    const actions = await page.getByRole('group', { name: '結果を共有' }).boundingBox();
    const thread = await page.locator('#thread').boundingBox();
    assert.ok(heading.y + heading.height < actions.y && actions.y + actions.height + 16 <= thread.y, '結果の共有とあるあるを余白で区切る');
    return page;
  };
  const first = await hit(4, 320);
  assert.equal(await first.locator('#thread article').count(), 0);
  const text = 'ラバーを貼り替えた日は、まず友達に触らせたくなる。';
  await first.locator('#thread textarea').fill(text);
  await first.locator('#thread button[type="submit"]').click();
  await first.locator('#thread article').waitFor();
  assert.ok(await first.locator('#thread textarea').isHidden());
  assert.ok(await first.getByRole('heading', { name: '結果を共有' }).isVisible());
  assert.ok(await noSideScroll(first));
  const second = await hit(9, 390);
  assert.equal(await second.locator('#thread article p').textContent(), text);
  assert.equal(await second.locator('#thread .remove').count(), 0);
  const like = second.locator('#thread .like');
  await like.click();
  await second.locator('#thread .like[aria-pressed="true"]').waitFor();
  assert.equal(await like.innerText(), '1');
  assert.match(await like.getAttribute('aria-label'), /いいね/);
  assert.doesNotMatch(await second.locator('#thread').innerText(), /通報|いいね|個人名|学校名/);
  assert.equal(await second.locator('.post-controls small').innerText(), '部活名と本文が公開されます');
  const story = await second.locator('#thread article').boundingBox();
  const share = await second.locator('#share').boundingBox();
  assert.ok(share.y < story.y && story.y + story.height <= 720, '共有の下の、スクロールなしで読める位置に最初の投稿を出す');
  await like.click();
  await second.locator('#thread .like[aria-pressed="false"]').waitFor();
  assert.equal(await like.innerText(), '0');
  const postId = await second.locator('#thread article').getAttribute('data-id');
  const shared = await second.context().newPage();
  await shared.goto(app.origin + '/aruaru/' + postId);
  await shared.locator('.like').waitFor();
  const fonts = await shared.evaluate(async () => {
    await document.fonts.ready;
    return performance.getEntriesByType('resource').map((r) => new URL(r.name).pathname);
  });
  assert.ok(fonts.includes('/fonts/klee-post.woff2') && !fonts.includes('/fonts/klee.woff2'), fonts.join(' '));
  await showAllPostHeadings(shared);
  await checkFonts(shared, [['h1', /Klee One/]]);
  const image = await shared.locator('meta[property="og:image"]').getAttribute('content');
  assert.equal(await shared.locator('meta[name="twitter:image:alt"]').getAttribute('content'), '卓球部あるある。' + text);
  assert.deepEqual(await shared.evaluate(async (url) => {
    const img = new Image();
    img.src = url;
    await img.decode();
    return [img.naturalWidth, img.naturalHeight];
  }, image), [1200, 630]);
  assert.equal(await shared.locator('.like').innerText(), '0');
  assert.doesNotMatch(await shared.locator('#thread').innerText(), /通報|いいね|削除/);
  assert.equal(await shared.locator('#ga-off').count(), 0);
  assert.equal(await shared.locator('a[href^="https://tools.google.com/dlpage/gaoptout"]').count(), 1);
  await shared.close();
  first.once('dialog', (dialog) => dialog.accept());
  await first.locator('#thread .remove').click();
  await first.locator('#thread textarea').waitFor();
  assert.equal((await first.request.get(image)).status(), 404);
  assert.equal(await first.locator('#thread article').count(), 0);
  await second.locator('#again').click();
  await idle(second);
  assert.equal(await second.locator('#thread article').count(), 0);
});

e2e('あるあるが多くても上位の投稿からすぐ書き足せて、続きもすべて読める', async (t) => {
  resetDb();
  const db = app.env.DB.raw;
  for (let i = 1; i <= 14; i++) {
    const play = db.prepare(`INSERT INTO plays(pid,v,answers,n,g1,truth,hit)
      VALUES (?, 'test', '[]', 5, 'takkyu', 'takkyu', 1)`).run('test' + i);
    const row = db.prepare("INSERT INTO aruaru(play_id, club, author, body) VALUES (?, 'takkyu', 'test', ?)")
      .run(play.lastInsertRowid, '卓球のあるあるその' + i);
    if (i <= 2) db.prepare("INSERT INTO reactions(post_id, actor, kind) VALUES (?, 'test', 'like')").run(row.lastInsertRowid);
  }
  const { page, close } = await open();
  t.after(close);
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'share', { value: undefined });
    Object.defineProperty(navigator, 'clipboard', { value: undefined });
  });
  await page.locator('#start').click();
  await answerAs(page, 'takkyu');
  await page.locator('.ans[data-a="1"]').click();
  const thread = page.locator('#thread');
  const posts = thread.locator('article p');
  await thread.locator('textarea').waitFor();
  assert.deepEqual(await posts.allTextContents(), ['卓球のあるあるその2', '卓球のあるあるその1']);
  const shareY = () => page.locator('#share').evaluate((button) => button.getBoundingClientRect().top + scrollY);
  const initial = await shareY();
  assert.ok(initial < (await thread.boundingBox()).y);
  const first = await posts.first().elementHandle();
  await thread.locator('article').nth(1).locator('.send').click();
  await thread.locator('.manual-copy').waitFor();
  const text = '台を片付けた瞬間にもう一試合したくなる';
  await thread.locator('textarea').fill(text);
  await thread.locator('button[type="submit"]').click();
  await thread.locator('.remove').waitFor();
  assert.equal(await thread.locator('.manual-copy').count(), 0, '一覧の更新で共有の一時表示を閉じる');
  assert.ok((await posts.allTextContents()).includes(text));
  for (let i = 0; i < 2 && await thread.locator('.more').isVisible(); i++) {
    await thread.locator('.more').click();
    await page.waitForFunction(() => !document.querySelector('#thread .more').disabled);
  }
  await thread.locator('.more').waitFor({ state: 'hidden', timeout: 5000 });
  assert.equal(new Set(await posts.allTextContents()).size, 15);
  assert.equal(await thread.locator('article .remove').count(), 1, '自分の投稿だけに削除ボタンを出す');
  assert.equal(await thread.locator('article:has(.remove) p').innerText(), text);
  assert.deepEqual(await thread.locator('article .like span').allTextContents(), ['1', '1', ...Array(13).fill('0')]);
  assert.ok(await first.evaluate((p) => p.isConnected), '既に描いた投稿は、続きの読み込みで作り直さない');
  await first.evaluate((p) => p.closest('article').querySelector('.like').click());
  await thread.locator('article:first-child .like[aria-pressed="true"]').waitFor();
  assert.equal(await thread.locator('article:first-child .like').innerText(), '2');
  assert.equal(await thread.locator('article .like[aria-pressed="true"]').count(), 1);
  assert.equal(await shareY(), initial, '投稿をすべて開いても、結果の共有は遠くならない');
});

e2e('未収録の部名は公開への明示的な同意を求める。名前を直したら同意を引き継がない', async (t) => {
  resetDb();
  const { page, close } = await open('/?still&seed=2');
  t.after(close);
  await page.locator('#start').click();
  for (let i = 0; i < 2; i++) {
    await answerAs(page, 'tennis');
    await page.locator('.ans[data-a="0"]').click();
  }
  await idle(page);
  const input = page.locator('#other-input');
  await input.fill('コーフボール部');
  const check = page.locator('#propose');
  assert.ok(await check.isVisible());
  assert.ok(!await check.isChecked());
  await check.check();
  await input.fill('キンボール部');
  assert.ok(!await check.isChecked());
  await input.fill('田中太郎部');
  assert.ok(await check.isHidden());
  await input.fill('男子ホッケー部');
  assert.ok(await check.isHidden());
  await input.fill('水中ホッケー部');
  assert.ok(await check.isVisible());
  await check.check();
  const sent = page.waitForResponse((r) => r.url().endsWith('/api/plays'));
  await input.press('Enter');
  assert.equal((await sent).status(), 200);
  await idle(page);
  assert.equal(plays(app.env)[0].suggested_name, '水中ホッケー部');
  assert.equal(await page.locator('#guess-text').innerText(), '水中ホッケー部');
  assert.ok(await page.locator('#thread').isHidden());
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
    assert.equal(await page.locator('a[href="/aruaru/"],link[rel="canonical"]').count(), 0);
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
    const count = await page.locator('#cells li').count();
    assert.deepEqual([...share.searchParams], [['text', `卓球部だったの、${count}問でバレた。\n\n#中学の部活当てます`]]);
    await page.locator('#again').click();
    for (let i = 0; i < 2; i++) {
      await answerAs(page, 'tennis');
      await page.locator('.ans[data-a="0"]').click();
    }
    await idle(page);
    await page.locator('.chip').first().click();
    await idle(page);
    assert.doesNotMatch(await page.locator('#memo').innerText(), /覚え|記録/);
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
