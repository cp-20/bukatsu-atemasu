// 本番に接続せず、Worker の処理、SQLite の検索、端末と共通の推論を測る。
// 時間にはリクエストと応答本文の組み立てを含める。回線・D1 までの往復とエッジキャッシュは含めない。
import { parseArgs } from 'node:util';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { makeEnv } from './lib/app.mjs';
import { playOnce } from './lib/sim.mjs';
import worker, { aggregate } from '../src/worker.js';
import * as data from '../public/data.js';
import { buildModel, mulberry32 } from '../public/engine.js';
import { packShare } from '../public/share.js';

const { values } = parseArgs({ options: {
  runs: { type: 'string', default: '21' }, posts: { type: 'string', default: '5000' }, json: { type: 'boolean' },
  cold: { type: 'string' },
} });
const runs = Number(values.runs);
const posts = Number(values.posts);
if (![runs, posts].every((n) => Number.isSafeInteger(n) && n > 0)) throw new Error('--runs と --posts には正の整数を指定する');

// ビルド・測定データの作成は計測の外。画像の部品も本番用の成果物を読む。
execFileSync(process.execPath, ['scripts/build.mjs']);
const env = makeEnv({ ASSETS: {
  async fetch(req) {
    const { pathname } = new URL(req.url);
    return new Response(readFileSync('dist/site' + (pathname === '/' ? '/index.html' : pathname)));
  },
} });
const db = env.DB.raw;
const stats = {};
const round = (x) => +x.toFixed(3);
// ローカルでは見えない待ち時間を推測で足さず、バッチを1回としたD1の往復数も記録する。
let trips = 0;
const prepare = env.DB.prepare;
env.DB.prepare = (sql) => {
  const statement = prepare(sql);
  for (const name of ['run', 'all', 'raw', 'first']) {
    const method = statement[name];
    if (!method) continue;
    statement[name] = () => { trips++; return method.call(statement); };
  }
  return statement;
};
const batchQuery = env.DB.batch;
env.DB.batch = (queries) => { trips++; return batchQuery(queries); };

async function time(label, fn, { n = runs, warmup = 3, batch = 1, before } = {}) {
  const samples = [];
  let result;
  for (let i = -warmup; i < n; i++) {
    before?.();
    if (i === 0) trips = 0;
    const start = performance.now();
    for (let j = 0; j < batch; j++) result = await fn((i + warmup) * batch + j);
    if (i >= 0) samples.push((performance.now() - start) / batch);
  }
  samples.sort((a, b) => a - b);
  stats[label] = {
    samples: n,
    medianMs: round((samples[(n - 1) >> 1] + samples[n >> 1]) / 2),
    p95Ms: round(samples[Math.ceil(0.95 * n) - 1]),
    ...(trips ? { d1: trips / (n * batch) } : {}),
    ...(result instanceof Uint8Array ? { bytes: result.byteLength } : {}),
  };
}

const pid = (i) => i.toString(16).padStart(32, '0');
const answers = data.QUESTIONS.slice(0, 10).map(({ id }, i) => [id, i % 2]);
const play = (i) => ({ pid: pid(i), v: 'test', answers, guesses: ['takkyu'], truth: 'takkyu', hit: 1 });
const request = async (path, body) => {
  const req = new Request('https://bukatsu.example' + path, body && {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const response = await worker.fetch(req, env, { waitUntil() {} });
  if (!response.ok) throw new Error(path + ' ' + response.status);
  return response.bytes();
};
const community = (action, args) => request('/api/aruaru', { action, device: pid(0), ...args });
const token = (i, slug = 'takkyu') => packShare(slug, i.toString(3).padStart(12, '0'));
const card = (i, slug) => request('/card/' + token(i, slug) + '.png');
const poster = (i) => request('/aruaru/' + (1 + i % posts) + '/og.png');

// 同じ部活への投稿を並べて、1件につき0〜10票のばらつきを持たせる。
function seed() {
  const insert = db.prepare(`INSERT INTO plays(pid, v, answers, n, g1, truth, hit)
    VALUES (?, 'test', ?, 10, 'takkyu', 'takkyu', 1)`);
  const text = 'ラバーを貼り替えた日は、まず友達に触らせたくなる。';
  const entry = db.prepare(`INSERT INTO aruaru(play_id, club, author, body) VALUES (?, 'takkyu', 'author', ?)`);
  const vote = db.prepare("INSERT INTO reactions(post_id, actor, kind) VALUES (?, ?, 'like')");
  db.exec('BEGIN');
  db.exec("INSERT INTO community_clubs(name) VALUES ('コーフボール部')");
  for (let i = 1; i <= posts; i++) {
    insert.run(pid(i), JSON.stringify(answers));
    entry.run(i, text + i);
    for (let j = 0; j < i % 11; j++) vote.run(i, String(j));
  }
  db.exec('COMMIT');
}

async function measure() {
  // 種類ごとの初回は別プロセスで測り、別の画像ですでに起動した Wasm を使わない。
  if (values.cold) {
    const cases = new Map([['result', () => card(1)], ['post', () => poster(0)], ['learned', () => card(1, 'u1')]]);
    if (!cases.has(values.cold)) throw new Error('--cold は result、post、learned のいずれか');
    return time('OG first ' + values.cold, cases.get(values.cold), { n: 1, warmup: 0 });
  }
  await time('GET /', () => request('/'), { batch: 10 });
  await time('GET /r', (i) => request('/r/' + token(i)), { batch: 10 });
  await time('GET /api/model', () => request('/api/model'), { batch: 10 });
  await time('GET /aruaru', () => request('/aruaru/1'), { batch: 10 });
  await time('POST /api/plays', (i) => request('/api/plays', play(posts + i + 1)));
  await time('list', () => community('list', { pid: pid(1), limit: 2 }));
  await time('item', () => community('item', { postId: 1 }));
  await time('like', (i) => community('like', { postId: 1, liked: i % 2 === 0 }));
  await time('post', (i) => community('post', { pid: pid(posts + i + 1), text: '台を片付けたあとにもう一試合したくなる。' + i }));
  await time('delete', (i) => community('delete', { postId: posts + i + 1 }));
  await time('OG result', (i) => card(i + 2));
  await time('OG different clubs', (i) => card(i, data.CLUBS[i % data.CLUBS.length].id));
  await time('OG miss', (i) => card(i, 'miss'));
  await time('OG post', poster);
  await time('OG learned', (i) => card(i, 'u1'));
  const now = Date.now() + 600_000;
  await time('aggregate', () => aggregate(env, now), {
    warmup: 1, n: Math.min(7, runs), before: () => db.exec("UPDATE snapshot SET body = '', last_play_id = 0"),
  });
  await time('aggregate idle', () => aggregate(env, now));
  // 約2割のセルに学習値が入ったスナップショットでも測る。空の集計の速度と混ぜない。
  const learned = JSON.parse(db.prepare('SELECT body FROM snapshot WHERE id = 1').get().body);
  for (const [q, { id }] of data.QUESTIONS.entries()) {
    const cells = learned.cells[id] ??= {};
    for (let c = q % 5; c < data.CLUBS.length; c += 5) cells[data.CLUBS[c].id] = [q % 7 + 1, c % 13 + 1];
  }
  db.prepare('UPDATE snapshot SET body = ?').run(JSON.stringify(learned));
  await time('GET /api/model learned', () => request('/api/model'));
  await time('aggregate idle learned', () => aggregate(env, now));
  await time('buildModel', () => buildModel(data));
  await time('buildModel learned', () => buildModel(data, learned));
  const model = buildModel(data);
  await time('game', () => {
    const rng = mulberry32(42);
    for (let i = 0; i < data.CLUBS.length; i++) playOnce(model, data, i, rng, { noise: 1, unk: 0.08 });
  }, { n: Math.min(11, runs) });

  // 外れを数えたあとに届く正解と、その差分集計。最初の送信と集計は計測の外。
  const corrections = Array.from({ length: runs + 3 }, (_, i) => ({
    ...play(posts + runs + 4 + i), hit: 0, guesses: ['tennis', 'yakyu'], truth: null,
  }));
  for (const miss of corrections) await request('/api/plays', miss);
  await aggregate(env, now);
  const prior = db.prepare('SELECT body, last_correction_id FROM snapshot WHERE id = 1').get();
  await time('POST /api/plays correction', (i) => request('/api/plays', { ...corrections[i], truth: 'takkyu' }));
  const reset = db.prepare('UPDATE snapshot SET body = ?, last_correction_id = ? WHERE id = 1');
  await time('aggregate corrections', () => aggregate(env, now), {
    before: () => reset.run(prior.body, prior.last_correction_id),
  });
  const current = db.prepare('SELECT last_correction_id FROM snapshot WHERE id = 1').get();
  if (current.last_correction_id <= prior.last_correction_id) throw new Error('訂正を反映できなかった');
}

try {
  seed();
  await measure();
} finally {
  db.close();
}
if (values.json) console.log(JSON.stringify({ runs, posts, clubs: data.CLUBS.length, stats }));
else {
  console.log(`ローカルのSQLiteに${posts}投稿。game は${data.CLUBS.length}部を1回ずつ。OG はエッジキャッシュなし。`);
  console.table(stats);
}
