// 使い方: node scripts/perf.mjs [--runs 5] [--load-only] [--json]
// 体感の速さを測る。遅い回線と遅い端末をまねて、はじめの表示・押してから次の質問が出るまで・動きのコマ落ちを数える。
// 回線: 下り1.6Mbps、往復150ms (Lighthouse のモバイルと同じ)。端末: CPU を4分の1の速さにする。
import { packShare } from '../public/share.js';
import { parseArgs } from 'node:util';
import { launch, PHONE } from './lib/browser.mjs';
import { startApp } from './lib/app.mjs';
import { idle, currentQuestion } from './lib/drive.mjs';
import * as data from '../public/data.js';

const SLOW_4G = { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 };
const { values } = parseArgs({ options: {
  runs: { type: 'string', default: '1' }, json: { type: 'boolean' }, 'load-only': { type: 'boolean' },
} });
const runs = Number(values.runs);
if (!Number.isSafeInteger(runs) || runs < 1) throw new Error('--runs には1以上の整数を指定する');
const app = await startApp();
const db = app.env.DB.raw;
const playId = db.prepare(`INSERT INTO plays(pid, v, answers, n, g1, truth, hit)
  VALUES ('seed', 'test', '[]', 5, 'takkyu', 'takkyu', 1)`).run().lastInsertRowid;
const postId = db.prepare(`INSERT INTO aruaru(play_id, club, author, body)
  VALUES (?, 'takkyu', 'test', 'ラバーを貼り替えた日は、まず友達に触らせたくなる。')`).run(playId).lastInsertRowid;
const browser = await launch();
const round = (v) => Math.round(v);

/** 回線と端末を遅くした、まっさらな端末で開く。 */
async function open({ net = false, cpu = 1, early = false } = {}) {
  const context = await browser.newContext(PHONE);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  if (net) await cdp.send('Network.emulateNetworkConditions', SLOW_4G);
  if (cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu });
  await page.addInitScript((early) => {
    const p = (window.__perf = { lcp: 0, title: 0, cls: 0, long: [], ready: 0, coverFonts: 0, fonts: 0 });
    if (early) {
      new PerformanceObserver((l, observer) => {
        if (!l.getEntries().some((e) => e.name === 'first-contentful-paint')) return;
        observer.disconnect();
        p.tap = performance.now();
        document.getElementById('start').click();
      }).observe({ type: 'paint', buffered: true });
    }
    new PerformanceObserver((l) => l.getEntries().forEach((e) => {
      p.lcp = e.startTime;
      if (e.element?.closest('.title')) p.title ||= e.startTime;
    })).observe({ type: 'largest-contentful-paint', buffered: true });
    new PerformanceObserver((l) => l.getEntries().forEach((e) => e.hadRecentInput || (p.cls += e.value))).observe({ type: 'layout-shift', buffered: true });
    new PerformanceObserver((l) => l.getEntries().forEach((e) => p.long.push({ at: e.startTime, ms: Math.round(e.duration) }))).observe({ type: 'longtask', buffered: true });
    const post = location.pathname.startsWith('/aruaru/');
    const mo = new MutationObserver(() => {
      if (post ? document.querySelector('#thread .like[aria-pressed]') : document.documentElement.dataset.busy === '0') {
        if (early && document.getElementById('sheet')?.dataset.screen !== 'play') return;
        p.ready = performance.now();
        mo.disconnect();
      }
    });
    mo.observe(document, post ? { childList: true, subtree: true } : { subtree: true, attributeFilter: ['data-busy'] });
    document.fonts.addEventListener('loading', () => {
      // .loaded を観察するだけにして、計測のために書体を先読みしない。
      const fonts = [...document.fonts];
      const cover = fonts.filter((f) => f.display === 'block' && (!post || f.status !== 'unloaded'));
      Promise.all((cover.length ? cover : fonts).map((f) => f.loaded)).then(() => (p.coverFonts = performance.now()));
    }, { once: true });
    document.fonts.addEventListener('loadingdone', () => (p.fonts = performance.now()));
  }, early);
  return { context, page, cdp };
}

/** 表紙が見えてすぐに押した場合。未読の JS・書体・最初の推論と演出を含む。 */
async function firstTap() {
  const { context, page } = await open({ net: true, cpu: 4, early: true });
  await page.goto(app.origin + '/?seed=4');
  await page.waitForFunction(() => window.__perf.ready > 0);
  await currentQuestion(page);
  const { tap, ready } = await page.evaluate(() => window.__perf);
  await context.close();
  return { at: round(tap), wait: round(ready - tap), ready: round(ready) };
}

// ---- はじめの表示 ----
async function load(path) {
  const { context, page } = await open({ net: true, cpu: 4 });
  await page.goto(app.origin + path, { waitUntil: 'load' });
  if (path.startsWith('/aruaru/')) await page.waitForFunction(() => window.__perf.ready > 0);
  else await idle(page);
  await page.evaluate(() => document.fonts.ready);
  // 負荷が高いと、書体がそろっても描画時刻の通知がまだ届いていないことがある。
  await page.waitForFunction(() => window.__perf.lcp && performance.getEntriesByName('first-contentful-paint').length);
  // 表示後に始まる集計やアイコンの通信も数える。
  await page.waitForTimeout(600);
  const m = await page.evaluate(() => ({
    ...window.__perf,
    fcp: performance.getEntriesByName('first-contentful-paint')[0]?.startTime,
    // 本文の実測値。ヘッダーのバイト数や HTML に埋めこんだ URL は含めない。
    requests: [...performance.getEntriesByType('navigation'), ...performance.getEntriesByType('resource')]
      .filter((r) => r.name.startsWith(location.origin + '/'))
      .map((r) => ({ path: new URL(r.name).pathname, raw: r.decodedBodySize, wire: r.encodedBodySize, encoding: r.contentEncoding })),
  }));
  await context.close();
  const { requests } = m;
  if (!m.fcp || !m.lcp || !m.ready || !m.coverFonts || !m.fonts) throw new Error(`計測できなかった項目がある: ${JSON.stringify(m)}`);
  const sum = (key) => requests.reduce((a, r) => a + r[key], 0);
  return {
    requests: requests.length,
    rawKB: +(sum('raw') / 1024).toFixed(1),
    wireKB: +(sum('wire') / 1024).toFixed(1),
    fcp: round(m.fcp),
    lcp: round(m.lcp),
    title: round(m.title),
    coverFonts: round(m.coverFonts),
    fonts: round(m.fonts),
    ready: round(m.ready),
    cls: +m.cls.toFixed(4),
    longTasks: m.long.map((e) => e.ms),
    files: requests.map((r) => `${r.path} ${(r.wire / 1024).toFixed(1)}KB${r.encoding ? ' ' + r.encoding : ''}`),
  };
}

// ---- 押してからの速さと、動きのなめらかさ ----
/** selector を押して、次に押せるようになるまでの時間と、その間のコマの間隔を返す。 */
function press(page, selector) {
  return page.evaluate(async (sel) => {
    const html = document.documentElement;
    const gaps = [];
    let last = performance.now();
    let run = true;
    const tick = (now) => {
      gaps.push(now - last);
      last = now;
      if (run) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    const t0 = performance.now();
    document.querySelector(sel).click();
    await new Promise((done) => {
      const mo = new MutationObserver(() => {
        if (html.dataset.busy === '0') {
          mo.disconnect();
          done();
        }
      });
      mo.observe(html, { attributes: true, attributeFilter: ['data-busy'] });
    });
    run = false;
    return { ms: performance.now() - t0, gaps: gaps.slice(1) };
  }, selector);
}

const frames = (list) => {
  const gaps = list.flatMap((x) => x.gaps);
  return { count: gaps.length, worst: round(Math.max(0, ...gaps)), slow: gaps.filter((g) => g > 25).length };
};

async function play(cpu) {
  const { context, page } = await open({ cpu });
  await page.goto(`${app.origin}/?seed=4`);
  await page.evaluate(() => document.fonts.ready);
  await idle(page);
  const c = data.CLUBS.findIndex((x) => x.id === 'takkyu');
  const playingAt = await page.evaluate(() => performance.now());
  const start = await press(page, '#start');
  const answers = [];
  let verdict = null;
  for (let i = 0; i < 20; i++) {
    const q = await currentQuestion(page);
    const r = await press(page, `.ans[data-a="${q.p[c] >= 0.5 ? 1 : 0}"]`);
    if ((await page.locator('#sheet').getAttribute('data-screen')) !== 'play') {
      verdict = r;
      break;
    }
    answers.push(r);
  }
  const ok = (await page.locator('[data-ok="1"]').count()) ? '[data-ok="1"]' : '.ans[data-a="1"]';
  const hit = await press(page, ok);
  // 結果が出そろうまで (動きが終わるまで) のコマも見る
  const tail = await page.evaluate(async () => {
    const gaps = [];
    let last = performance.now();
    const end = last + 1500;
    await new Promise((done) => {
      const tick = (now) => {
        gaps.push(now - last);
        last = now;
        if (now < end) requestAnimationFrame(tick);
        else done();
      };
      requestAnimationFrame(tick);
    });
    return { gaps: gaps.slice(1) };
  });
  const long = await page.evaluate(() => window.__perf.long);
  await context.close();
  const times = answers.map((a) => a.ms).sort((x, y) => x - y);
  return {
    startMs: round(start.ms),
    answerMs: { median: round(median(times)), worst: round(times.at(-1)), n: times.length },
    verdictMs: round(verdict.ms),
    hitMs: round(hit.ms),
    frames: { start: frames([start]), answer: frames(answers), verdict: frames([verdict]), result: frames([hit, tail]) },
    slowFrames: frames([start, ...answers, verdict, hit, tail]).slow,
    longTasks: long.map((e) => e.ms),
    duringPlay: long.filter((e) => e.at >= playingAt).map((e) => e.ms),
  };
}

// 長い処理は各回の最長、2番目、…ごとに比べる。該当する処理が無い回は0ms。
function median(list) {
  const first = list[0];
  if (typeof first === 'number') {
    const sorted = list.toSorted((a, b) => a - b);
    const i = sorted.length >> 1;
    return sorted.length % 2 ? sorted[i] : (sorted[i - 1] + sorted[i]) / 2;
  }
  if (Array.isArray(first)) {
    const sorted = list.map((a) => a.toSorted((x, y) => y - x));
    return Array.from({ length: Math.max(...list.map((a) => a.length)) }, (_, i) => median(sorted.map((a) => a[i] ?? 0))).filter(Boolean);
  }
  return Object.fromEntries(Object.keys(first).map((k) => [k, k === 'files' ? first[k] : median(list.map((v) => v[k]))]));
}

const samples = [];
try {
  for (let i = 0; i < runs; i++) {
    samples.push({
      load: { home: await load('/'), shared: await load('/r/' + packShare('takkyu', '10210011')), post: await load('/aruaru/' + postId) },
      firstTap: await firstTap(),
      play: values['load-only'] ? {} : { fast: await play(1), slowPhone: await play(4) },
    });
    if (runs > 1) console.error(`${i + 1}/${runs}回目を計測しました`);
  }
} finally {
  await browser.close();
  await app.close();
}
const result = runs === 1 ? samples[0] : { ...median(samples), samples };

if (values.json) {
  console.log(JSON.stringify(result));
} else {
  const { home } = result.load;
  if (runs > 1) console.log(`${runs}回の中央値`);
  console.log(`はじめの表示 (遅い回線・遅い端末)`);
  console.log(`  通信 ${home.requests}件、${home.wireKB}KB (圧縮前${home.rawKB}KB)`);
  console.log(`  最初の描画 ${home.fcp}ms / いちばん大きい要素 ${home.lcp}ms / 表題 ${home.title}ms`);
  console.log(`  表紙の書体 ${home.coverFonts}ms / 初回の書体すべて ${home.fonts}ms / 本体の準備 ${home.ready}ms`);
  console.log(`  レイアウトのずれ ${home.cls} / 50msをこえる処理 ${home.longTasks.length ? home.longTasks.join(', ') + 'ms' : 'なし'}`);
  for (const f of home.files) console.log(`    ${f}`);
  console.log(`  表示直後 (${result.firstTap.at}ms) にタップ → 第1問に回答可能になるまで ${result.firstTap.wait}ms`);
  for (const [label, m] of [['結果の共有', result.load.shared], ['あるあるの共有', result.load.post]]) {
    console.log(`${label}  通信${m.requests}件 / ${m.wireKB}KB / 最大要素の描画 ${m.lcp}ms / 操作可能 ${m.ready}ms / 書体 ${m.fonts}ms / レイアウトのずれ ${m.cls}`);
  }
  for (const [name, p] of Object.entries(result.play)) {
    console.log(`遊んでいるとき (${name === 'fast' ? 'ふつうの端末' : '遅い端末'})`);
    console.log(`  はじめる→第1問 ${p.startMs}ms / 答える→次の質問 中央${p.answerMs.median}ms 最長${p.answerMs.worst}ms (${p.answerMs.n}問) / 最後の答え→判定 ${p.verdictMs}ms / 当たり→結果 ${p.hitMs}ms`);
    for (const [k, f] of Object.entries(p.frames)) console.log(`  コマ ${k}: ${f.count}枚、最長${f.worst}ms、25msをこえたコマ${f.slow}枚`);
    console.log(`  50msをこえる処理 (遊び始めてから) ${p.duringPlay.length ? p.duringPlay.join(', ') + 'ms' : 'なし'}`);
  }
}
