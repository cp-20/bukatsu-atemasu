import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import worker, { aggregate } from '../src/worker.js';
import { makeEnv, plays } from '../scripts/lib/app.mjs';
import { proposalName } from '../public/names.js';
import { packShare } from '../public/share.js';
import { decode } from '../scripts/lib/png.mjs';

const origin = 'https://bukatsu.cp20.dev';
const call = (env, path, body) => worker.fetch(new Request(origin + path, body && {
  method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify(body),
}), env, { waitUntil() {} });
const post = (env, body) => call(env, '/api/aruaru', body);
const send = (env, body) => call(env, '/api/plays', body);
const model = async (env) => (await call(env, '/api/model')).json();
const later = Date.now() + 600_000;
const id = (n) => n.toString(16).padStart(32, '0');
const play = (n, truth = 'takkyu') => ({
  pid: id(n), hit: 1, v: 'test', truth, guesses: [truth],
  answers: ['window', 'gut', 'makeshinpan', 'outdoor', 'joshi'].map((q, i) => [q, n >> i & 1]),
});
const correction = (n, other = 'コーフボール部', propose = true) => ({
  ...play(n), hit: 0, guesses: ['takkyu', 'tennis'], truth: 'other', other, propose,
});

test('公開への同意と形式検査がそろった辞書外の部活名だけ、違う回答が3件集まると予想に入る', async () => {
  const env = makeEnv();
  assert.equal(proposalName(' ｺｰﾌﾎﾞｰﾙ同好会 '), 'コーフボール部');
  for (const text of ['田中太郎部', '学校名部', '新宿中学校部', 'abc@example.com', '<script>', 'ああああ部', '09012345678部', '卓球部にいた', '○○高校野球部',
    'バカ部', 'ばか部', 'シネシネ部', 'チンコ部', '太郎サン部', 'ーー部']) {
    assert.equal(proposalName(text), '', text);
  }
  for (const b of [correction(1), correction(2, 'ｺｰﾌﾎﾞｰﾙ同好会'), correction(3, undefined, false),
    { ...correction(1), pid: id(4) }, correction(5, '田中太郎部')]) assert.equal((await send(env, b)).status, 200);
  await aggregate(env, later);
  const initial = JSON.stringify(await model(env));
  assert.doesNotMatch(initial, /コーフ|田中|ﾎﾞｰﾙ/);
  assert.equal(plays(env)[2].suggested_name, null);
  await send(env, correction(6, 'コーフボール'));
  await aggregate(env, later);
  const tally = await model(env);
  assert.equal(tally.n, 6);
  const [club] = tally.additions;
  assert.equal(club.name, 'コーフボール部');
  assert.deepEqual(tally.clubs[club.id], [4, 0], '同意なしの回答を公開用に転用しない');
  assert.equal(await aggregate(env, later), 0);
  assert.equal((await send(env, play(9, club.id))).status, 200);
  assert.equal((await send(env, play(10, 'u9999999'))).status, 400);
  const token = packShare(club.id, '10210011');
  const html = await (await call(env, '/r/' + token)).text();
  assert.match(html, /コーフボール部/);
  assert.ok(html.includes('data-marks="10210011"'));
  const longest = '012'.repeat(7) + '00';
  const extended = await (await call(env, '/r/' + packShare(club.id, longest))).text();
  assert.ok(extended.includes(`data-marks="${longest}"`));
  assert.equal((await call(env, '/card/' + token + '.png')).status, 200);
  await aggregate(env, later);
  assert.deepEqual((await model(env)).clubs[club.id], [5, 1]);
  env.DB.raw.exec('UPDATE community_clubs SET enabled=0');
  await aggregate(env, later);
  assert.doesNotMatch(JSON.stringify(await model(env)), /コーフ/);
  assert.equal((await call(env, '/r/' + token)).status, 404);
});

const story = 'ユニフォームのポケットから、洗濯後の球が出てくる。';
const write = (n, text = story) => ({ action: 'post', pid: id(n), device: id(n + 100), text });
const list = async (env, n, device) => (await post(env, { action: 'list', pid: id(n), device })).json();
const vote = (postId, device, liked = true) => ({ action: 'like', postId, device, liked });

async function sharedHtml(res, font) {
  const html = await res.text();
  const src = html.match(/<script type="module" src="([^"]+)"/)[1];
  assert.ok(res.headers.get('link')?.includes(`<${src}>; rel=preload; as=script; crossorigin`));
  assert.doesNotMatch(html, /<link rel="stylesheet"/);
  const css = html.match(/<style>([\s\S]*?)<\/style>/)?.[1];
  assert.ok(css?.includes('/fonts/' + font + '.woff2?v='), font);
  for (const selector of ['.post-page h1', '.btn-primary', '.manual-copy', '.privacy summary', 'prefers-reduced-motion']) {
    assert.ok(css.includes(selector), selector);
  }
  assert.ok(!css.includes('.sample-cells') && !css.includes('.guessline'), '投稿ページに出題や判定のCSSを含めない');
  const hash = createHash('sha256').update(css).digest('base64');
  const policy = res.headers.get('content-security-policy');
  assert.ok(policy.includes(`style-src 'self' 'sha256-${hash}';`));
  assert.doesNotMatch(policy, /unsafe-inline|unsafe-eval/);
  return html;
}

test('移行前の票、追加、取り消し、種類の変更と削除後も、いいねの実数と表示が一致する', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const migrate = (name) => db.exec(readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8'));
  migrate('0001_init');
  migrate('0002_community');
  migrate('0003_late_corrections');
  db.exec(`INSERT INTO plays(pid, v, answers, n, g1, hit) VALUES ('p', 'v', '[]', 0, 'pc', 1), ('q', 'v', '[]', 0, 'pc', 1);
    INSERT INTO aruaru(play_id, club, author, body) VALUES (1, 'pc', 'a', 'ひとつめの投稿'), (2, 'pc', 'b', 'ふたつめの投稿');
    INSERT INTO reactions VALUES (1, 'a', 'like'), (1, 'b', 'like'), (1, 'c', 'report');`);
  migrate('0004_aruaru_rank');
  const check = (expected) => assert.deepEqual(db.prepare('SELECT likes FROM aruaru ORDER BY id').all().map((row) => row.likes), expected);
  check([2, 0]);
  db.exec("INSERT OR IGNORE INTO reactions VALUES (1, 'a', 'like'), (2, 'b', 'like'), (2, 'c', 'report')");
  check([2, 1]);
  db.exec("UPDATE reactions SET kind = 'like' WHERE actor = 'c'");
  check([3, 2]);
  db.exec("UPDATE reactions SET post_id = 2 WHERE actor = 'a'");
  check([2, 3]);
  db.exec("UPDATE reactions SET kind = 'report' WHERE actor = 'c'; DELETE FROM reactions WHERE actor = 'b'");
  check([0, 1]);
  db.exec('DELETE FROM plays WHERE id = 2');
  check([0]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reactions WHERE post_id = 2').get().n, 0);
});

test('新旧の部活IDをまとめても、一覧は全投稿の再集計や並べ替えをしない', async () => {
  const env = makeEnv();
  const { raw, prepare } = env.DB;
  await send(env, play(1, 'history'));
  await send(env, play(2, 'takkyu'));
  raw.exec("INSERT INTO community_clubs(name) VALUES ('クイ研部'), ('コーフボール部')");
  await send(env, play(3, 'u1'));
  await send(env, play(4, 'u2'));
  const queries = [];
  env.DB.prepare = (sql) => {
    queries.push(sql);
    return prepare(sql);
  };
  for (const n of [1, 2, 3, 4]) {
    queries.length = 0;
    assert.deepEqual(await list(env, n), { items: [], more: false, submitted: false });
    assert.equal(queries.length, 2);
    const sql = queries.find((query) => query.includes('ORDER BY likes'));
    const plan = raw.prepare('EXPLAIN QUERY PLAN ' + sql).all().map((row) => row.detail).join('\n');
    assert.match(plan, /USING INDEX aruaru_rank/);
    assert.doesNotMatch(plan, /TEMP B-TREE|SCAN a\b/);
    assert.doesNotMatch(sql, /count\(/i);
  }
});

test('初期候補に加える前のあるあるも、今の部活と同じ一覧に出る', async () => {
  const env = makeEnv();
  await send(env, play(1, 'club:歴史研究部'));
  await send(env, play(2, 'history'));
  await post(env, write(1, '休みの日も古い地図を持って歩いた'));
  await env.DB.prepare("UPDATE aruaru SET club = 'club:歴史部'").run();
  assert.equal((await list(env, 2)).items.length, 1);
  await post(env, write(2, '地元の博物館ですぐに友達に会う'));
  assert.equal((await list(env, 1)).items.length, 2);
});

test('投稿から採用した別名が初期候補になったら、回答・取り違え・あるあるをまとめる', async () => {
  const env = makeEnv();
  env.DB.raw.exec("INSERT INTO community_clubs(name) VALUES ('クイ研部')");
  await send(env, play(1, 'u1'));
  await send(env, play(2, 'quiz'));
  await send(env, { ...play(3), guesses: ['u1', 'takkyu'], hit: 2 });
  await send(env, correction(4, 'クイ研部'));
  env.DB.raw.exec("UPDATE plays SET suggested_name = 'クイ研部' WHERE id = 4");
  await aggregate(env, later);
  const tally = await model(env);
  assert.deepEqual(tally.clubs, { quiz: [3, 2], takkyu: [1, 1] });
  assert.deepEqual(tally.mistakes.quiz, { takkyu: 1 });
  assert.equal(tally.additions, undefined);
  assert.match(await (await call(env, '/r/' + packShare('u1', '10210011'))).text(), /クイズ研究部/);
  await post(env, write(1, '早押しの練習では机をたたいていた'));
  env.DB.raw.exec("UPDATE aruaru SET club = 'u1'");
  await post(env, write(2, '家のテレビに向かってつい答えてしまう'));
  assert.equal((await list(env, 1)).items.length, 2);
  assert.equal((await list(env, 2)).items.length, 2);
  env.DB.raw.exec('UPDATE community_clubs SET enabled=0');
  assert.equal((await list(env, 2)).items.length, 1);
});

test('あるあるの共有画像に部活名と本文を描く。100字目の違いも画像の末尾に出る', async () => {
  const env = makeEnv();
  const prefix = '放課後の体育館に入ると、'.repeat(9).slice(0, 99);
  assert.equal(prefix.length, 99);
  const pixels = async (n, club, text) => {
    await send(env, play(n, club));
    const { item } = await (await post(env, write(n, text))).json();
    const path = '/aruaru/' + item.id;
    const html = await (await call(env, path + '?via=line')).text();
    const url = new URL(html.match(/<meta property="og:image" content="([^"]+)"/)[1]);
    assert.equal(url.origin + url.pathname, origin + path + '/og.png');
    assert.match(url.search, /^\?v=\d+$/);
    const res = await call(env, url.pathname + url.search);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/png');
    assert.equal(res.headers.get('x-robots-tag'), 'noindex');
    assert.match(res.headers.get('cache-control'), /no-store/);
    const image = decode(new Uint8Array(await res.arrayBuffer()));
    assert.deepEqual([image.width, image.height], [1200, 630]);
    return Buffer.from(image.pixels);
  };
  const a = await pixels(1, 'takkyu', prefix + '球');
  const b = await pixels(2, 'takkyu', prefix + '台');
  const c = await pixels(3, 'club:物理部', prefix + '球');
  const offset = (y) => y * 1200 * 3;
  assert.ok(a.subarray(0, offset(400)).equals(b.subarray(0, offset(400))));
  assert.ok(!a.subarray(offset(400)).equals(b.subarray(offset(400))), '最後の文字を省略しない');
  assert.ok(!a.subarray(0, offset(240)).equals(c.subarray(0, offset(240))), '同じ本文でも見出しに部活名が入る');
  assert.ok(a.subarray(offset(240)).equals(c.subarray(offset(240))));
});

test('的中した回だけ匿名で1件投稿できる。部活は記録から決め、同じ部活の結果にだけ出る', async () => {
  const env = makeEnv();
  for (const round of [play(1), play(2, 'tennis'), correction(3), { ...play(4), guesses: ['tennis', 'takkyu'], hit: 2 }]) await send(env, round);
  for (const n of [3, 5]) assert.equal((await post(env, write(n))).status, 403);
  for (const text of ['', '  ', '短い', 'あ'.repeat(101), '学校名と住所です', 'https://example.com', '連絡は test@mail.example', '<script>悪い投稿</script>', '電話は０９０ー１２３４ー５６７８',
    '新宿中学校で待ってます', '先輩は死 ネばいい', 'おいチンコ部']) {
    assert.equal((await post(env, write(1, text))).status, 400, text);
  }
  assert.deepEqual((await list(env, 1)).items, []);
  const saved = await post(env, { ...write(1), club: 'tennis' });
  assert.equal(saved.status, 200);
  assert.match(saved.headers.get('cache-control'), /no-store/);
  assert.equal((await post(env, write(1))).status, 200, '通信の再試行で投稿を増やさない');
  assert.equal((await post(env, write(1, '違う投稿をもう一つ'))).status, 409);
  assert.equal((await post(env, write(4))).status, 409, '同じ部活に重複投稿しない');
  assert.deepEqual((await list(env, 2)).items, []);
  const mine = await list(env, 1, id(101));
  assert.equal(mine.items.length, 1);
  assert.equal(mine.items[0].text, story);
  assert.equal(mine.items[0].mine, true);
  const others = await list(env, 4);
  assert.equal(others.items[0].mine, false);
  assert.ok(!JSON.stringify(others).includes(id(101)));
  assert.ok(!JSON.stringify(others).includes(id(1)));
  assert.ok(!JSON.stringify(await model(env)).includes(story));
  const shared = await sharedHtml(await call(env, '/aruaru/' + mine.items[0].id), 'klee-post');
  assert.ok(shared.includes(story) && shared.includes('卓球部あるある'));
  assert.doesNotMatch(shared, /60選|data-device|data-pid/);
});

test('いいねは押し直しても1票で、取り消しと順位変更ができる。削除は投稿者だけ', async () => {
  const env = makeEnv();
  for (const n of [1, 2]) await send(env, play(n));
  await post(env, write(1));
  await post(env, write(2, 'ネットを片付けるときだけ全員が手際よくなる。'));
  const first = (await list(env, 1)).items.find((p) => p.text === story).id;
  for (const device of [id(8), id(8), id(9)]) assert.equal((await post(env, vote(first, device))).status, 200);
  const ranked = (await list(env, 2, id(8))).items;
  assert.equal(ranked[0].id, first);
  assert.equal(ranked[0].likes, 2);
  assert.equal(ranked[0].liked, true);
  assert.equal((await list(env, 2, id(7))).items[0].liked, false);
  for (let i = 0; i < 2; i++) await post(env, vote(first, id(8), false));
  assert.equal((await list(env, 2, id(8))).items[0].likes, 1);
  await post(env, vote(first, id(9), false));
  assert.notEqual((await list(env, 2)).items[0].id, first);
  const del = { action: 'delete', postId: first };
  assert.equal((await post(env, { ...del, device: id(8) })).status, 403);
  assert.equal((await post(env, { ...del, device: id(101) })).status, 200);
  assert.equal((await list(env, 2)).items.length, 1);
  assert.equal((await call(env, '/aruaru/' + first)).status, 404);
  assert.equal((await call(env, '/aruaru/' + first + '/og.png')).status, 404);
});

test('通報は受け付けない。運営が非公開にした投稿は共有ページにも出さない', async () => {
  const env = makeEnv();
  await send(env, play(1));
  await post(env, write(1));
  const postId = (await list(env, 1)).items[0].id;
  assert.equal((await post(env, { action: 'report', postId, device: id(8) })).status, 400);
  assert.equal((await list(env, 1, id(8))).items.length, 1);
  env.DB.raw.prepare('UPDATE aruaru SET hidden = 1 WHERE id = ?').run(postId);
  assert.equal((await list(env, 1)).items.length, 0);
  assert.equal((await call(env, '/aruaru/' + postId)).status, 404);
  assert.equal((await call(env, '/aruaru/' + postId + '/og.png')).status, 404);
});

test('公開を止めた部活では投稿のページも画像も取得できない', async () => {
  const env = makeEnv();
  env.DB.raw.exec("INSERT INTO community_clubs(name) VALUES ('コーフボール部')");
  await send(env, play(1, 'u1'));
  const { item } = await (await post(env, write(1))).json();
  const path = '/aruaru/' + item.id;
  await sharedHtml(await call(env, path), 'klee');
  assert.equal((await call(env, path + '/og.png')).status, 200);
  env.DB.raw.exec('UPDATE community_clubs SET enabled=0');
  for (const target of [path, path + '/og.png', '/aruaru/888/og.png']) {
    const res = await call(env, target);
    assert.equal(res.status, 404);
    assert.match(res.headers.get('cache-control'), /no-store/);
    assert.ok(!(await res.text()).includes(story));
  }
});

test('投稿が多いときも、いいね順で続きを読める。非表示の投稿は件数に含めない', async () => {
  const env = makeEnv();
  for (let n = 1; n <= 15; n++) {
    await send(env, play(n));
    assert.equal((await post(env, write(n, story + n))).status, 200);
  }
  await post(env, vote(1, id(90)));
  env.DB.raw.exec('UPDATE aruaru SET hidden = 1 WHERE id = 14');
  const first = await list(env, 1, id(90));
  assert.ok(first.more);
  assert.equal(first.items.length, 12);
  assert.equal(first.items[0].id, 1);
  const next = await (await post(env, { action: 'list', pid: id(1), device: id(90), offset: first.items.length })).json();
  assert.equal(next.more, false);
  assert.deepEqual([...first.items, ...next.items].map((it) => it.id), [1, 15, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
  assert.equal((await post(env, { action: 'list', pid: id(1), offset: -1 })).status, 400);
  for (const limit of [0, -1, 3.5, 13, '2']) {
    assert.equal((await post(env, { action: 'list', pid: id(1), limit })).status, 400);
  }
});

test('他サイトからの投稿と制限を超えた連投は保存しない', async () => {
  const env = makeEnv();
  await send(env, play(1));
  const res = await worker.fetch(new Request(origin + '/api/aruaru', {
    method: 'POST', headers: { origin: 'https://example.org', 'content-type': 'application/json' }, body: JSON.stringify(write(1)),
  }), env, { waitUntil() {} });
  assert.equal(res.status, 403);
  env.PLAYS_LIMIT = { limit: async ({ key }) => ({ success: !key.includes('write') }) };
  assert.equal((await post(env, write(1))).status, 429);
  assert.equal((await list(env, 1)).items.length, 0);
});
