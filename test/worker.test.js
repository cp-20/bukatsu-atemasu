import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import worker, { parsePlay, aggregate, ogTags } from '../src/worker.js';
import * as data from '../public/data.js';
import { buildModel } from '../public/engine.js';
import { makeEnv, plays as rows } from '../scripts/lib/app.mjs';
import sharedFonts from '../src/club-fonts.json' with { type: 'json' };

const ctx = { waitUntil() {} };
const call = (env, path, init) => worker.fetch(new Request(`https://bukatsu.example${path}`, init), env, ctx);
const post = (env, body, headers = { 'content-type': 'application/json' }) =>
  call(env, '/api/plays', { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });

let serial = 0;
const pid = () => (++serial).toString(16).padStart(32, '0');
const base = (over = {}) => ({
  pid: pid(),
  v: data.DATA_VERSION,
  answers: [['window', 1], ['gut', 0], ['makeshinpan', 1], ['outdoor', 0], ['joshi', -1]],
  guesses: ['takkyu'],
  hit: 1,
  truth: 'takkyu',
  other: '',
  ...over,
});

test('的中した遊びを記録する', async () => {
  const env = makeEnv();
  const res = await post(env, base());
  assert.equal(res.status, 200);
  const [row] = rows(env);
  assert.equal(row.g1, 'takkyu');
  assert.equal(row.truth, 'takkyu');
  assert.equal(row.hit, 1);
  assert.equal(row.n, 5);
  assert.deepEqual(JSON.parse(row.answers)[0], ['window', 1]);
  assert.deepEqual(Object.keys(row).sort(), ['answers', 'created_at', 'g1', 'g2', 'hit', 'id', 'n', 'pid', 'truth', 'truth_other', 'v'], '決めた項目のほかは保存しない');
});

test('おかしな内容は受けつけない', async () => {
  const bad = [
    { pid: 'short' },
    { pid: 'G'.repeat(32) },
    { v: 'x'.repeat(21) },
    { answers: [] },
    { answers: [['window', 1]] }, // 質問が少なすぎる
    { answers: Array.from({ length: 19 }, (_, i) => [data.QUESTIONS[i].id, 1]) }, // 多すぎる
    { answers: [['nope', 1], ['gut', 0], ['makeshinpan', 1], ['outdoor', 0], ['joshi', 1]] },
    { answers: [['window', 1], ['window', 0], ['makeshinpan', 1], ['outdoor', 0], ['joshi', 1]] }, // 同じ質問が2度
    { answers: [['window', 2], ['gut', 0], ['makeshinpan', 1], ['outdoor', 0], ['joshi', 1]] },
    { guesses: [] },
    { guesses: ['nope'] },
    { guesses: ['takkyu', 'takkyu'], hit: 2 },
    { hit: 3 },
    { hit: 1, truth: 'tennis' }, // 的中なのに正解が別
    { hit: 2, guesses: ['takkyu'] }, // 追試の的中なのに予想が1つ
    { hit: 0, guesses: ['takkyu'], truth: null }, // 1回外れただけでは終わらない
    { hit: 0, guesses: ['takkyu', 'tennis'], truth: 'takkyu' }, // 外れと言った部活が正解
    { hit: 0, guesses: ['takkyu', 'tennis'], truth: 'nope' },
    { hit: 0, guesses: ['takkyu', 'tennis'], truth: 'other', other: '   ' },
  ];
  for (const over of bad) assert.equal(parsePlay(base(over)), null, JSON.stringify(over));
  const env = makeEnv();
  assert.equal((await post(env, base({ hit: 3 }))).status, 400);
  assert.equal((await post(env, '{')).status, 400);
  assert.equal((await post(env, base(), { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await post(env, JSON.stringify(base()) + ' '.repeat(5000))).status, 413);
  assert.equal((await call(env, '/api/plays')).status, 405);
  assert.equal(rows(env).length, 0);
});

test('外れは先に記録し、あとから届いた正解を1度だけ足す', async () => {
  const env = makeEnv();
  const miss = base({ hit: 0, guesses: ['takkyu', 'badminton'], truth: null });
  await post(env, miss);
  assert.equal(rows(env)[0].truth, null);
  await post(env, { ...miss, truth: 'other', other: '  馬術部\u0000  ' });
  assert.equal(rows(env)[0].truth, 'other');
  assert.equal(rows(env)[0].truth_other, '馬術部');
  await post(env, { ...miss, truth: 'tennis' }); // 2度目の書きかえは無視する
  assert.equal(rows(env)[0].truth, 'other');
  assert.equal(rows(env).length, 1);
});

test('近い部活として受けとった名前は、部活といっしょに、打たれた名前も残す', () => {
  const miss = { hit: 0, guesses: ['takkyu', 'tennis'] };
  const near = parsePlay(base({ ...miss, truth: 'robot', other: ' 物理部 (電気部) ' }));
  assert.equal(near.truth, 'robot');
  assert.equal(near.other, '物理部 (電気部)');
  // 札を押したときや、名前そのものを打ったときは、名前を送ってこない
  assert.equal(parsePlay(base({ ...miss, truth: 'robot', other: '' })).other, null);
  assert.equal(parsePlay(base({ ...miss, truth: 'robot' })).other, null);
  assert.equal(parsePlay(base({ ...miss, truth: 'robot', other: 'あ'.repeat(40) })).other.length, data.OTHER_MAX);
  // 当たった遊びに名前を付けて送っても、残さない
  assert.equal(parsePlay(base({ other: '物理部' })).other, null);
});

test('同じ pid で、的中の記録を書きかえられない', async () => {
  const env = makeEnv();
  const hit = base();
  await post(env, hit);
  await post(env, { ...hit, hit: 0, guesses: ['takkyu', 'badminton'], truth: 'tennis' });
  assert.equal(rows(env)[0].hit, 1);
  assert.equal(rows(env)[0].truth, 'takkyu');
});

test('ここにない部活の名前は、入力欄と同じ字数に切る', () => {
  const play = parsePlay(base({ hit: 0, guesses: ['takkyu', 'tennis'], truth: 'other', other: 'あ'.repeat(40) }));
  assert.equal([...play.other].length, data.OTHER_MAX);
  // 字の途中 (サロゲートペアの片方) で切らない
  const rare = parsePlay(base({ hit: 0, guesses: ['takkyu', 'tennis'], truth: 'other', other: '𠮷'.repeat(40) }));
  assert.equal(rare.other, '𠮷'.repeat(data.OTHER_MAX));
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.equal(html.match(/id="other-input"[^>]*maxlength="(\d+)"/)?.[1], String(data.OTHER_MAX));
});

test('連投は 429 で断り、記録しない', async () => {
  const env = makeEnv({ PLAYS_LIMIT: { limit: async () => ({ success: false }) } });
  assert.equal((await post(env, base())).status, 429);
  assert.equal(rows(env).length, 0);
});

test('記録を数え上げて、推論に混ぜられる形で返す', async () => {
  const env = makeEnv();
  for (let i = 0; i < 40; i++) await post(env, base({ answers: [['window', 0], ['gut', 0], ['makeshinpan', 1], ['outdoor', 0], ['joshi', -1]] }));
  await post(env, base({ hit: 2, guesses: ['tennis', 'badminton'], truth: 'badminton' }));
  await post(env, base({ hit: 0, guesses: ['takkyu', 'badminton'], truth: 'tennis' }));
  await post(env, base({ hit: 0, guesses: ['takkyu', 'badminton'], truth: null }));
  await post(env, base({ hit: 0, guesses: ['takkyu', 'badminton'], truth: 'other', other: '馬術部' }));

  // 届いたばかりの記録は、正解が足されるかもしれないので、まだ数えない
  assert.equal(await aggregate(env, Date.now()), 0);
  assert.deepEqual(await (await call(env, '/api/model')).json(), { n: 0, hit1: 0, hit2: 0, miss: 0, clubs: {}, cells: {} });

  const later = Date.now() + 10 * 60_000;
  assert.equal(await aggregate(env, later), 44);
  assert.equal(await aggregate(env, later), 0, '同じ記録を2度数えない');

  const res = await call(env, '/api/model');
  assert.match(res.headers.get('cache-control'), /max-age=300/);
  const tally = await res.json();
  assert.equal(tally.n, 44);
  assert.equal(tally.hit1, 40);
  assert.equal(tally.hit2, 1);
  assert.equal(tally.miss, 3);
  assert.deepEqual(tally.clubs, { takkyu: [40, 40], badminton: [1, 1], tennis: [1, 0] });
  assert.deepEqual(tally.cells.window, { takkyu: [0, 40], badminton: [1, 0], tennis: [1, 0] });
  assert.equal(tally.cells.joshi, undefined, '「わからない」は数えない');

  // ブラウザと同じ手順で混ぜると、実測に寄る
  const q = data.QUESTIONS.findIndex((x) => x.id === 'window');
  const c = data.CLUBS.findIndex((x) => x.id === 'takkyu');
  const model = buildModel(data, tally);
  assert.ok(model.p[q * model.C + c] < 0.45 && buildModel(data).p[q * model.C + c] > 0.85);

  // あとから増えたぶんだけを足す
  await post(env, base());
  assert.equal(await aggregate(env, later + 10 * 60_000), 1);
  assert.equal((await (await call(env, '/api/model')).json()).n, 45);
});

test('10分ごとの実行で数え上げる', async () => {
  const env = makeEnv();
  await post(env, base());
  env.DB.raw.exec("UPDATE plays SET created_at = '2020-01-01T00:00:00.000Z'");
  let job;
  await worker.scheduled({}, env, { waitUntil: (p) => (job = p) });
  assert.equal(await job, 1);
});

test('表紙の CSS とタップの受け付けは、その本文のハッシュだけを CSP で許可する', async () => {
  const env = makeEnv();
  for (const path of ['/', ...data.CLUBS.map((club) => '/r/' + club.id), '/r/archery/', '/r/miss', '/r/unknown']) {
    const res = await call(env, path);
    const html = await res.text();
    const csp = res.headers.get('content-security-policy');
    assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
    assert.match(csp, /default-src 'self';/);
    assert.match(csp, /font-src 'self' data:;/);
    for (const tag of ['style', 'script']) {
      const body = html.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`))?.[1];
      assert.ok(body, tag);
      const hash = createHash('sha256').update(body).digest('base64');
      assert.ok(csp.includes(`${tag}-src 'self' 'sha256-${hash}';`), tag);
    }
    assert.doesNotMatch(html, /<link rel="stylesheet"|src="\/(?:data|engine)\.js"/);
    const club = data.CLUBS.find((c) => c.id === path.split('/')[2]);
    const shared = club || path === '/r/miss';
    assert.equal(html.match(/data:font\/woff2;base64,/g)?.length, shared ? 2 : 1, path);
    if (club) assert.ok(html.includes(sharedFonts.clubs[club.name]), 'リンクの部名を初回の HTML に入れる');
    if (path === '/r/miss') assert.ok(html.includes(sharedFonts.miss));
  }
});

test('日本で日付が替わった直後から、表紙の HTML にその日の和暦が入る', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2019-04-30T14:59:59Z') });
  const env = makeEnv();
  assert.match(await (await call(env, '/')).text(), /<time [^>]*datetime="2019-04-30">平成31年4月30日<\/time>/);
  t.mock.timers.tick(1000);
  assert.match(await (await call(env, '/r/takkyu')).text(), /<time [^>]*datetime="2019-05-01">令和元年5月1日<\/time>/);
});

test('共有ページは、部活ごとの見出しと画像を入れて返す', async () => {
  const env = makeEnv();
  const home = await (await call(env, '/')).text();
  assert.match(home, /<meta property="og:image" content="https:\/\/bukatsu\.example\/og\/default\.png">/);
  assert.match(home, /<meta property="og:url" content="https:\/\/bukatsu\.example\/">/);
  assert.doesNotMatch(home, /<!--og-->/);
  assert.match(home, /<h1 class="title">/, '画面の中身はそのまま');

  const res = await call(env, '/r/takkyu');
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.match(res.headers.get('cache-control'), /no-transform/);
  const shared = await res.text();
  assert.match(shared, /<meta property="og:title" content="卓球部と当てられました \| 中学の部活、当てます">/);
  assert.match(shared, /content="https:\/\/bukatsu\.example\/og\/takkyu\.png"/);
  assert.match(shared, /content="https:\/\/bukatsu\.example\/r\/takkyu"/);

  assert.match(await (await call(env, '/r/miss')).text(), /og\/miss\.png/);
  assert.match(await (await call(env, '/r/zzz')).text(), /og\/default\.png/, '知らない名前は、ふつうの見出しで返す');
  assert.equal((await call(env, '/nope.png')).status, 404);
  assert.equal((await call(env, '/api/nope')).status, 404);
});

test('共有用の見出しは、収録しているすべての部活で作れる', () => {
  for (const club of data.CLUBS) {
    const tags = ogTags('https://x.example', club.id);
    assert.ok(tags.includes(`${club.name}と当てられました`));
    assert.ok(tags.includes(`/og/${club.id}.png`));
  }
});
