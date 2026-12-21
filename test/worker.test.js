import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import worker, { parsePlay, aggregate } from '../src/worker.js';
import * as data from '../public/data.js';
import { buildModel, Game, mulberry32 } from '../public/engine.js';
import { packShare, slugCode, unpackShare } from '../public/share.js';
import { additions, candidateFor, formerIds } from '../src/learned.js';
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
  assert.equal(row.correction_id, null);
  assert.deepEqual(Object.keys(row).sort(), ['answers', 'correction_id', 'created_at', 'g1', 'g2', 'hit', 'id', 'n', 'pid', 'suggested_name', 'truth', 'truth_other', 'v'], '決めた項目のほかは保存しない');
});

test('おかしな内容は受けつけない', async () => {
  const bad = [
    { pid: 'short' },
    { pid: 'G'.repeat(32) },
    { v: 'x'.repeat(21) },
    { answers: [] },
    { answers: [['window', 1]] }, // 質問が少なすぎる
    { answers: Array.from({ length: 24 }, (_, i) => [data.QUESTIONS[i].id, 1]) }, // 多すぎる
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

test('的中や未回答の記録では訂正用の更新を準備せず、同じ回答への正解だけを足す', async (t) => {
  const env = makeEnv();
  const { raw, prepare } = env.DB;
  t.after(() => raw.close());
  const updates = [];
  env.DB.prepare = (sql) => {
    if (sql.includes('INSERT INTO plays')) updates.push(/DO\s+UPDATE/i.test(sql));
    return prepare(sql);
  };
  const miss = base({ hit: 0, guesses: ['takkyu', 'tennis'], truth: null });
  for (const play of [miss, miss, { ...miss, hit: 2, truth: 'tennis' }, base()]) {
    assert.equal((await post(env, play)).status, 200);
  }
  assert.deepEqual(updates, [false, false, false, false]);
  const correct = { ...miss, truth: 'basket' };
  await post(env, { ...correct, answers: miss.answers.toReversed() });
  await post(env, { ...correct, guesses: ['takkyu', 'badminton'] });
  assert.equal(rows(env)[0].truth, null);
  await post(env, correct);
  assert.equal(rows(env)[0].truth, 'basket');
  assert.equal(rows(env).length, 2);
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
  await post(env, base({ hit: 0, guesses: ['takkyu', 'badminton'], truth: 'other', other: '架空中学の秘密部' }));

  // 届いたばかりの記録は、正解が足されるかもしれないので、まだ数えない
  assert.equal(await aggregate(env, Date.now()), 0);
  assert.deepEqual(await (await call(env, '/api/model')).json(), {
    n: 0, hit1: 0, hit2: 0, miss: 0, clubs: {}, cells: {}, responses: {}, mistakes: {},
  });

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
  assert.equal(tally.cells.joshi, undefined, '△を部活ごとの○×に混ぜない');
  assert.deepEqual(tally.responses.joshi, [0, 44], '正解が分からなかった回も、答えやすさには使う');
  assert.deepEqual(tally.responses.window, [44, 0]);
  assert.deepEqual(tally.mistakes, {
    tennis: { badminton: 1 }, takkyu: { tennis: 1 }, badminton: { tennis: 1 },
  }, '正解が分かった回だけ、初回と追試で違う部活を予想した数を残す');

  // ブラウザと同じ手順で混ぜると、実測に寄る
  const q = data.QUESTIONS.findIndex((x) => x.id === 'window');
  const c = data.CLUBS.findIndex((x) => x.id === 'takkyu');
  const model = buildModel(data, tally);
  assert.ok(model.p[q * model.C + c] < 0.45 && buildModel(data).p[q * model.C + c] > 0.85);

  // あとから増えたぶんだけを足す
  await post(env, base());
  assert.equal(await aggregate(env, later + 10 * 60_000), 1);
  const next = await (await call(env, '/api/model')).json();
  assert.equal(next.n, 45);
  assert.deepEqual(next.responses.joshi, [0, 45]);
  assert.deepEqual(next.mistakes, tally.mistakes);
});

test('集計済みなら本文を転送しない。公開先の変更時や未集計の記録があるときは読み直す', async () => {
  const env = makeEnv();
  const later = Date.now() + 600_000;
  await post(env, base());
  assert.equal(await aggregate(env, later), 1);
  const original = await (await call(env, '/api/model')).text();
  const { batch, raw } = env.DB;
  let metadata;
  env.DB.batch = async (statements) => {
    const result = await batch(statements);
    metadata = result[0].results[0];
    return result;
  };
  assert.equal(await aggregate(env, later), 0);
  assert.ok(!metadata.body.includes('cells'));
  assert.equal(await (await call(env, '/api/model')).text(), original);
  raw.exec("INSERT INTO community_clubs(name) VALUES ('コーフボール部')");
  assert.equal(await aggregate(env, later), 1);
  assert.equal((await (await call(env, '/api/model')).json()).registry, 'u1');
  await post(env, base());
  assert.equal(await aggregate(env, later), 1);
  assert.ok(metadata.body.includes('cells'));
  assert.equal((await (await call(env, '/api/model')).json()).n, 2);
  raw.exec("UPDATE snapshot SET body = '{'");
  assert.equal((await (await call(env, '/api/model')).json()).n, 0);
  assert.equal(await aggregate(env, later), 2);
  assert.equal((await (await call(env, '/api/model')).json()).n, 2);
});

test('集計中に正解が届いたかの確認は、未入力分の索引だけを調べる', async (t) => {
  const env = makeEnv();
  const { raw, prepare } = env.DB;
  t.after(() => raw.close());
  await post(env, base({ hit: 0, guesses: ['takkyu', 'tennis'], truth: null }));
  let plan;
  env.DB.prepare = (sql) => {
    if (sql.includes('UPDATE snapshot SET last_play_id')) {
      plan = raw.prepare('EXPLAIN QUERY PLAN ' + sql).all().map(({ detail }) => detail).join('\n');
    }
    return prepare(sql);
  };
  assert.equal(await aggregate(env, Date.now() + 600_000), 1);
  assert.match(plan, /USING (?:COVERING )?INDEX plays_unanswered/);
});

test('一度に読む2,000件を超えても集計に抜けや重複がなく、最後の外れにも訂正を反映する', async (t) => {
  const env = makeEnv();
  const { raw } = env.DB;
  t.after(() => raw.close());
  raw.exec(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n < 2000)
    INSERT INTO plays(pid, v, answers, n, g1, truth, hit)
    SELECT 'game-' || n, 'v', '[["window",1],["joshi",-1]]', 2, 'takkyu', 'takkyu', 1 FROM seq`);
  const miss = base({ hit: 0, guesses: ['takkyu', 'tennis'], truth: null });
  await post(env, miss);
  const later = Date.now() + 600_000;
  assert.equal(await aggregate(env, later), 2001);
  assert.equal(await aggregate(env, later), 0);
  await post(env, { ...miss, truth: 'basket' });
  assert.equal(await aggregate(env, later), 1, '集計順が最後の1件だけ訂正する');
  const tally = await (await call(env, '/api/model')).json();
  assert.equal(tally.n, 2001);
  assert.equal(tally.hit1, 2000);
  assert.equal(tally.miss, 1);
  assert.deepEqual(tally.responses.joshi, [0, 2001]);
  assert.deepEqual(tally.cells.window, { takkyu: [2000, 0], basket: [1, 0] });
  assert.deepEqual(tally.mistakes, { takkyu: { basket: 1 }, tennis: { basket: 1 } });
});

test('新しいプレイがなくても訂正を2,000件ずつ反映し、読み終わったら集計本文を取得しない', async (t) => {
  const env = makeEnv();
  const { raw, batch } = env.DB;
  t.after(() => raw.close());
  const later = Date.now() + 600_000;
  raw.exec(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n < 2001)
    INSERT INTO plays(pid, v, answers, n, g1, g2, hit)
    SELECT 'late-' || n, 'v', '[["window",1],["joshi",-1]]', 2, 'takkyu', 'tennis', 0 FROM seq`);
  assert.equal(await aggregate(env, later), 2001);
  raw.exec("UPDATE plays SET truth = 'basket', correction_id = 2002 - id");
  const cells = [];
  env.DB.batch = async (statements) => {
    const result = await batch(statements);
    cells.push(result[0].results[0].body.includes('cells'));
    return result;
  };
  assert.equal(await aggregate(env, later), 2000);
  assert.equal(await aggregate(env, later), 1);
  assert.equal(await aggregate(env, later), 0);
  assert.deepEqual(cells, [true, true, false]);
  const tally = await (await call(env, '/api/model')).json();
  assert.equal(tally.n, 2001);
  assert.deepEqual(tally.cells.window.basket, [2001, 0]);
  assert.deepEqual(tally.responses.joshi, [0, 2001]);
});

test('以前の回答も集計し直し、削除した質問と意味を変えた質問は学習に使わない', async () => {
  const env = makeEnv();
  await post(env, base());
  const retired = ['kanji', 'wind', 'ink', 'musicplay', 'place'];
  const answers = [['window', 1], ...retired.map((id) => [id, 1])];
  env.DB.raw.prepare('UPDATE plays SET answers = ?, n = ?').run(JSON.stringify(answers), answers.length);
  env.DB.raw.prepare('UPDATE snapshot SET last_play_id=1, body=?').run(JSON.stringify({
    version: 2, registry: '', n: 1, hit1: 1, hit2: 0, miss: 0,
    cells: { kanji: { takkyu: [1, 0] } }, additions: [{ id: 'club:クイズ部', name: 'クイズ部' }],
  }));
  const interim = await (await call(env, '/api/model')).json();
  assert.equal(interim.hit1, 1, '再集計までの間も全体の成績を表示する');
  assert.deepEqual(interim.cells, {});
  assert.equal(interim.additions, undefined, '旧版で追加された候補を重ねない');
  assert.equal(await aggregate(env, Date.now() + 900_000), 1);
  const tally = await (await call(env, '/api/model')).json();
  assert.deepEqual(tally.cells, { window: { takkyu: [1, 0] } });
  assert.deepEqual(tally.responses, { window: [1, 0] });
});

test('新しい部活の表記をまとめる。入力の一部だけを拾ったり、既存の別名と二重に登録したりしない', () => {
  assert.equal(candidateFor(' 物理部 ').name, '物理部');
  assert.equal(candidateFor('物理同好会').id, candidateFor('物理').id);
  assert.equal(candidateFor('ﾌｯﾄｻﾙ部').name, 'フットサル部');
  assert.equal(candidateFor('馬術部').id, candidateFor('乗馬クラブ').id);
  for (const text of ['馬術部の山田', 'テスト学校専用部', '卓球部', 'ブラスバンド', '野球部<script>', 'abc@物理部', '物理部 (電気部)', '__proto__']) {
    assert.equal(candidateFor(text), undefined, text);
  }
  const slugs = [...data.CLUBS.map((c) => c.id), 'miss', ...additions.keys(), ...formerIds.keys()];
  assert.equal(new Set(slugs.map(slugCode)).size, slugs.length, '共有の符号は新しい部活どうしでも重ならない');
  for (const club of additions.values()) {
    assert.ok(club.near.every((id) => data.CLUBS.some((c) => c.id === id)), club.name);
    assert.equal(unpackShare(packShare(club.id, '01021'), slugs)?.slug, club.id);
  }
});

test('初期候補に加えた部は、古い正解・訂正・間違いを引き継いで1つの候補にする', async () => {
  const env = makeEnv();
  const old = 'club:クイズ部';
  await post(env, base({ guesses: [old], truth: old }));
  await post(env, base({ guesses: ['quiz'], truth: 'quiz' }));
  await post(env, base({ guesses: ['takkyu', 'tennis'], hit: 0, truth: 'other', other: 'クイズ研究部' }));
  await post(env, base({ guesses: ['takkyu', 'tennis'], hit: 0, truth: 'suiei', other: '水球部' }));
  await post(env, base({ guesses: [old, 'takkyu'], hit: 2, truth: 'takkyu' }));
  // すでに記録済みの行は、今の parsePlay を通らず旧IDのまま残っている。
  env.DB.raw.exec("UPDATE plays SET truth='club:クイズ部', g1='club:クイズ部' WHERE id=1");
  env.DB.raw.exec("UPDATE plays SET g1='club:クイズ部' WHERE id=5");
  assert.equal(await aggregate(env, Date.now() + 600_000), 5);
  const tally = await (await call(env, '/api/model')).json();
  assert.deepEqual(tally.clubs, { quiz: [3, 2], waterpolo: [1, 0], takkyu: [1, 1] });
  assert.deepEqual(tally.cells.window.quiz, [3, 0]);
  assert.deepEqual(tally.mistakes.quiz, { takkyu: 1 });
  assert.equal(buildModel(data, tally).C, data.CLUBS.length);
  assert.equal(parsePlay(base({ guesses: [old, 'quiz'], truth: 'quiz', hit: 2 })), null);
  const shared = await call(env, '/r/' + packShare(old, '01021'));
  assert.equal(shared.status, 200);
  assert.match(await shared.text(), /クイズ研究部/);
});

test('旧集計を作り直し、近い部活に入っていた正解と未知の正解を独立した予想に使う', async () => {
  const env = makeEnv();
  const miss = { hit: 0, guesses: ['takkyu', 'tennis'] };
  const secret = 'テスト学校専用部';
  await post(env, base({ ...miss, truth: 'kagaku', other: '物理部' }));
  env.DB.raw.prepare('UPDATE snapshot SET last_play_id=1, body=?').run(JSON.stringify({ n: 1, miss: 1, clubs: { kagaku: [1, 0] }, cells: {} }));
  const later = Date.now() + 900_000;
  assert.equal(await aggregate(env, later), 1);
  assert.equal(await aggregate(env, later), 0);
  const physics = candidateFor('物理部');
  const riding = candidateFor('馬術部');
  const first = await (await call(env, '/api/model')).json();
  assert.deepEqual(first.clubs, { [physics.id]: [1, 0] });
  assert.equal(first.additions.length, 1);
  assert.ok(buildModel(data, first).clubs.some((c) => c.name === '物理部'));
  await post(env, base({ ...miss, truth: 'other', other: '馬術部' }));
  await post(env, base({ ...miss, truth: 'other', other: '乗馬クラブ' }));
  await post(env, base({ ...miss, truth: 'other', other: secret }));
  assert.equal(await aggregate(env, later), 3);
  const result = await (await call(env, '/api/model')).json();
  assert.equal(result.n, 4);
  assert.equal(result.additions.length, 2);
  assert.deepEqual(result.clubs[riding.id], [2, 0]);
  assert.deepEqual(result.cells.window[riding.id], [2, 0]);
  assert.equal(result.cells.joshi, undefined);
  assert.ok(!JSON.stringify(result).includes(secret));
  assert.ok(!JSON.stringify(result).includes('乗馬クラブ'));
  const model = buildModel(data, result);
  assert.equal(model.C, data.CLUBS.length + 2);
  assert.ok(model.p.every((x) => Number.isFinite(x) && x > 0 && x < 1));
  assert.equal(data.CLUBS.length, buildModel(data).C, '別の回のモデルを変えない');
  const hit = base({ truth: physics.id, guesses: [physics.id] });
  assert.equal((await post(env, hit)).status, 200);
  assert.equal(await aggregate(env, later), 1);
  assert.deepEqual((await (await call(env, '/api/model')).json()).clubs[physics.id], [2, 1]);
  const token = packShare(physics.id, '102101');
  const html = await (await call(env, '/r/' + token)).text();
  assert.ok(html.includes('物理部、'));
  assert.ok(html.includes('物理部と当てられました'));
  assert.ok(html.includes('/card/' + token + '.png'));
  assert.equal((await call(env, '/card/' + token + '.png')).status, 200);
});

test('正解の入力より集計が先に済んだ場合も遭遇回数を増やさずに学習する', async () => {
  const env = makeEnv();
  const miss = base({ hit: 0, guesses: ['takkyu', 'tennis'], truth: null });
  await post(env, miss);
  const later = Date.now() + 900_000;
  await aggregate(env, later);
  const { prepare, raw } = env.DB;
  const correction = { ...miss, truth: 'other', other: '馬術部' };
  let writes = 0;
  env.DB.prepare = (sql) => { writes++; return prepare(sql); };
  await post(env, correction);
  env.DB.prepare = prepare;
  assert.equal(writes, 1, '正解を記録するときに訂正番号を付ける');
  assert.equal(raw.prepare('SELECT last_play_id FROM snapshot').get().last_play_id, 1);
  assert.equal(rows(env)[0].correction_id, 1);
  assert.equal(await aggregate(env, later), 1);
  await post(env, correction);
  assert.equal(await aggregate(env, later), 0, '再送は集計済みの記録を読み直さない');
  const result = await (await call(env, '/api/model')).json();
  assert.equal(result.n, 1);
  const horse = candidateFor('馬術部').id;
  assert.deepEqual(result.clubs[horse], [1, 0]);
  assert.deepEqual(result.mistakes, { takkyu: { [horse]: 1 }, tennis: { [horse]: 1 } });
  assert.deepEqual(result.responses.joshi, [0, 1], '正解が届く前の△を二重に数えない');
});

test('1回の集計の上限を超える履歴でも、遅れた訂正で直近の学習が消えない', async () => {
  const env = makeEnv();
  const later = Date.now() + 900_000;
  const miss = base({ hit: 0, guesses: ['takkyu', 'tennis'], truth: null });
  await post(env, miss);
  env.DB.raw.exec(`
    WITH RECURSIVE nums(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM nums WHERE i<20000)
    INSERT INTO plays (pid, v, answers, n, g1, truth, hit)
    SELECT 'old-' || i, v, answers, n, 'tennis', 'tennis', 1 FROM nums, plays WHERE plays.id=1`);
  await post(env, base({ truth: 'karuta', guesses: ['karuta'] }));
  assert.equal(await aggregate(env, later) + await aggregate(env, later), 20002);
  const correction = { ...miss, truth: 'basket' };
  await post(env, correction);
  await post(env, correction);
  await aggregate(env, later);
  const result = await (await call(env, '/api/model')).json();
  assert.equal(result.n, 20002);
  assert.deepEqual(result.clubs.karuta, [1, 1]);
  assert.deepEqual(result.clubs.basket, [1, 0]);
  assert.deepEqual(result.cells.window.basket, [1, 0]);
  assert.deepEqual(result.responses.joshi, [0, 20002]);
  assert.equal(await aggregate(env, later), 0);
});

test('集計前の正解、集計後の順不同の訂正、再送、再集計でも部ごとに1回ずつ学ぶ', async () => {
  const env = makeEnv();
  const later = Date.now() + 900_000;
  const misses = Array.from({ length: 4 }, () => base({ hit: 0, guesses: ['takkyu', 'tennis'], truth: null }));
  for (const miss of misses) await post(env, miss);
  const correct = (i, truth) => post(env, { ...misses[i], truth });
  await correct(1, 'igo');
  await aggregate(env, later);
  await correct(2, 'karuta');
  await correct(0, 'basket');
  await correct(2, 'karuta');
  assert.deepEqual(rows(env).map((r) => r.correction_id), [2, null, 1, null]);
  await post(env, base());
  await aggregate(env, later);
  const model = async () => (await call(env, '/api/model')).json();
  const tally = await model();
  assert.equal(tally.n, 5);
  assert.equal(tally.miss, 4);
  assert.deepEqual(tally.clubs, { igo: [1, 0], karuta: [1, 0], basket: [1, 0], takkyu: [1, 1] });
  assert.deepEqual(tally.responses.joshi, [0, 5]);
  assert.deepEqual(tally.mistakes.tennis, { igo: 1, karuta: 1, basket: 1 });
  await correct(3, 'shogi');
  // 集計方法が変わった場合は、まだ反映されていない訂正も含めて読み直す。
  env.DB.raw.exec("UPDATE snapshot SET body = '{}'");
  await aggregate(env, later);
  assert.equal(await aggregate(env, later), 0);
  assert.deepEqual((await model()).clubs, { ...tally.clubs, shogi: [1, 0] });
});

test('訂正を数回に分けて読み、集計が同時に走っても同じ訂正を重ねない', async () => {
  const env = makeEnv();
  const later = Date.now() + 900_000;
  await post(env, base({ hit: 0, guesses: ['takkyu', 'tennis'], truth: null }));
  env.DB.raw.exec(`
    WITH RECURSIVE nums(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM nums WHERE i<2000)
    INSERT INTO plays (pid, v, answers, n, g1, g2, hit)
    SELECT 'miss-' || i, v, answers, n, g1, g2, 0 FROM nums, plays WHERE plays.id=1`);
  assert.equal(await aggregate(env, later), 2001);
  env.DB.raw.exec("UPDATE plays SET truth='karuta', correction_id=2002-id");
  const counts = await Promise.all([aggregate(env, later), aggregate(env, later)]);
  const remainder = await aggregate(env, later);
  assert.equal(counts[0] + counts[1] + remainder, 2001);
  assert.equal(await aggregate(env, later), 0);
  const tally = await (await call(env, '/api/model')).json();
  assert.equal(tally.n, 2001);
  assert.deepEqual(tally.responses.joshi, [0, 2001]);
  assert.deepEqual(tally.cells.window.karuta, [2001, 0]);
  assert.equal(tally.mistakes.tennis.karuta, 2001);
});

test('集計の読み取りと保存の間に届いた正解も、次の集計で一度だけ学ぶ', async () => {
  const env = makeEnv();
  const later = Date.now() + 900_000;
  await post(env, base());
  await aggregate(env, later);
  const miss = base({ hit: 0, guesses: ['takkyu', 'tennis'], truth: null });
  await post(env, miss);
  const prepare = env.DB.prepare;
  env.DB.prepare = (sql) => {
    const statement = prepare(sql);
    if (sql.includes('FROM plays WHERE id >')) {
      const read = statement.raw;
      statement.raw = async () => {
        const result = await read();
        env.DB.prepare = prepare;
        assert.equal((await post(env, { ...miss, truth: 'basket' })).status, 200);
        return result;
      };
    }
    return statement;
  };
  await aggregate(env, later);
  await aggregate(env, later);
  const result = await (await call(env, '/api/model')).json();
  assert.equal(result.n, 2);
  assert.deepEqual(result.clubs.basket, [1, 0]);
  assert.deepEqual(result.cells.window.basket, [1, 0]);
  assert.deepEqual(result.responses.joshi, [0, 2]);
  assert.equal(await aggregate(env, later), 0);
});

test('新しい部活の回答を重ねると、その傾向に合う別の人に実際にその部活を予想できる', async () => {
  const env = makeEnv();
  const answers = data.QUESTIONS.map(({ id }, i) => [id, (i * 7 % 19) < 10 ? 1 : 0]);
  for (let start = 0; start < answers.length; start += 15) {
    for (let n = 0; n < 3; n++) {
      const subset = answers.slice(start, start + 15);
      const body = base({ answers: subset.length < 5 ? answers.slice(-5) : subset, hit: 0, guesses: ['takkyu', 'tennis'], truth: 'other', other: '馬術部' });
      assert.equal((await post(env, body)).status, 200);
    }
  }
  await aggregate(env, Date.now() + 900_000);
  const model = buildModel(data, await (await call(env, '/api/model')).json());
  const game = new Game(model, mulberry32(3));
  while (game.state === 'ask') game.answer(answers[game.question][1]);
  assert.equal(model.clubs[game.guess]?.name, '馬術部');
});

test('10分ごとの実行で数え上げる', async () => {
  const env = makeEnv();
  await post(env, base());
  env.DB.raw.exec("UPDATE plays SET created_at = '2020-01-01T00:00:00.000Z'");
  let job;
  await worker.scheduled({}, env, { waitUntil: (p) => (job = p) });
  assert.equal(await job, 1);
});

test('表紙の原稿を使い回しても、別のホスト・別の回答・別の配信内容が混ざらない', async () => {
  const env = makeEnv();
  const fetch = env.ASSETS.fetch;
  let reads = 0;
  env.ASSETS.fetch = (req) => {
    reads++;
    if (reads === 1) return new Response('一時停止', { status: 503 });
    return fetch(req);
  };
  assert.equal((await call(env, '/')).status, 503);
  const first = await (await call(env, '/')).text();
  assert.match(first, /https:\/\/bukatsu.example\/og\/default.png/);
  const other = await worker.fetch(new Request('https://other.example/'), env, ctx);
  assert.match(await other.text(), /https:\/\/other.example\/og\/default.png/);
  for (const marks of ['01201', '11202']) {
    const shared = await (await call(env, '/r/' + packShare('pc', marks))).text();
    assert.ok(shared.includes(`data-marks="${marks}"`));
  }
  assert.equal((await call(env, '/r/broken')).status, 404);
  assert.equal(await (await call(env, '/')).text(), first);
  assert.equal(reads, 2);
  const updated = makeEnv({}, (await (await fetch(new Request('https://other.example/'))).text()).replace('<body>', '<body id="new">'));
  assert.match(await (await call(updated, '/')).text(), /<body id="new">/);
});

test('追試と訂正に含まれる公開中の部活をまとめて確認し、1つでも非公開なら保存しない', async () => {
  const env = makeEnv();
  env.DB.raw.exec("INSERT INTO community_clubs(name) VALUES ('その一部'), ('その二部'), ('その三部')");
  const { prepare } = env.DB;
  let lookups = 0;
  env.DB.prepare = (sql) => {
    if (sql.includes('community_clubs')) lookups++;
    return prepare(sql);
  };
  const correction = () => base({ guesses: ['u1', 'u2'], truth: 'u3', hit: 0 });
  assert.equal((await post(env, correction())).status, 200);
  assert.equal(lookups, 1);
  env.DB.raw.exec('UPDATE community_clubs SET enabled = 0 WHERE id = 2');
  assert.equal((await post(env, correction())).status, 400);
  assert.equal(rows(env).length, 1);
});

test('表紙の CSS とタップの受け付けは、その本文のハッシュだけを CSP で許可する', async () => {
  const env = makeEnv();
  for (const slug of ['', ...data.CLUBS.map((club) => club.id), 'miss', 'unknown']) {
    const path = slug ? '/r/' + packShare(slug, '01021') : '/';
    const res = await call(env, path);
    const html = await res.text();
    const app = html.match(/<script type="module" src="(\/app\.js\?v=[a-f0-9]+)"/)[1];
    assert.equal(res.headers.get('link'), `<${app}>; rel=preload; as=script; crossorigin; fetchpriority=high`);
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
    const club = data.CLUBS.find((c) => c.id === slug);
    const shared = club || slug === 'miss';
    assert.equal(html.match(/data:font\/woff2;base64,/g)?.length, shared ? 2 : 1, path);
    if (club) assert.ok(html.includes(sharedFonts.clubs[club.name]), 'リンクの部名を初回の HTML に入れる');
    if (slug === 'miss') assert.ok(html.includes(sharedFonts.miss));
  }
});

test('通常の表紙にも共有リンクにも右上の日付を入れない', async () => {
  const env = makeEnv();
  for (const path of ['/', '/r/' + packShare('takkyu', '01021'), '/r/' + packShare('miss', '01021')]) {
    const html = await (await call(env, path)).text();
    assert.doesNotMatch(html, /<time\b|head-date|id="date"|令和[0-9元]+年/);
  }
});

test('共有ページは、部活ごとの見出しと画像を入れて返す', async () => {
  const env = makeEnv();
  const home = await (await call(env, '/')).text();
  assert.match(home, /<meta property="og:image" content="https:\/\/bukatsu\.example\/og\/default\.png">/);
  assert.match(home, /<meta property="og:url" content="https:\/\/bukatsu\.example\/">/);
  assert.doesNotMatch(home, /<!--og-->/);
  assert.match(home, /<h1 class="title">/, '画面の中身はそのまま');

  const token = packShare('takkyu', '01021');
  const res = await call(env, '/r/' + token);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.match(res.headers.get('cache-control'), /no-transform/);
  const shared = await res.text();
  assert.match(shared, /<meta property="og:title" content="卓球部と当てられました \| 中学の部活、当てます">/);
  assert.ok(shared.includes(`content="https://bukatsu.example/card/${token}.png?v=`));
  assert.ok(shared.includes(`content="https://bukatsu.example/r/${token}"`));

  const miss = packShare('miss', '01021');
  assert.ok((await (await call(env, '/r/' + miss)).text()).includes('/card/' + miss + '.png'));
  assert.match(await (await call(env, '/r/zzz')).text(), /og\/default\.png/, '知らない名前は、ふつうの見出しで返す');
  assert.equal((await call(env, '/nope.png')).status, 404);
  assert.equal((await call(env, '/api/nope')).status, 404);
});

test('共有用の見出しは、収録しているすべての部活で作れる', async () => {
  const env = makeEnv();
  for (const club of data.CLUBS) {
    const token = packShare(club.id, '10210011');
    const tags = await (await call(env, '/r/' + token)).text();
    assert.ok(tags.includes(`${club.name}と当てられました`));
    assert.ok(tags.includes(`/card/${token}.png`));
  }
});
