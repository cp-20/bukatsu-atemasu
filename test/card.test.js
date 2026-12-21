// 共有画像に、その人の ○ × △ の並びを書きこむ (src/card.js と Worker の /card/<符号>.png)。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import worker from '../src/worker.js';
import { CARD } from '../src/metadata.js';
import { composePostCard, layoutPost } from '../src/card.js';
import { packShare } from '../public/share.js';
import { decode } from '../scripts/lib/png.mjs';
import * as data from '../public/data.js';
import { makeEnv } from '../scripts/lib/app.mjs';

const ctx = { waitUntil() {} };
const call = (env, path, init) => worker.fetch(new Request(`https://bukatsu.example${path}`, init), env, ctx);
const cardPath = (slug, marks) => `/card/${packShare(slug, marks)}.png`;
const image = async (env, path) => new Uint8Array(await (await call(env, path)).arrayBuffer());
const { width } = CARD;
const bandY = 512, x = 72, y = 530, cell = 56, line = 2;
const paper = [243, 238, 225], rule = [172, 168, 158], red = [199, 40, 30];
const pixel = (png, px, py) => [...png.pixels.subarray((py * png.width + px) * 3, (py * png.width + px) * 3 + 3)];

test('圧縮と解答欄の合成を変えても、旧版と全ての画素が一致する', async () => {
  const env = makeEnv();
  env.DB.raw.exec("INSERT INTO community_clubs(name) VALUES ('コーフボール部')");
  const hash = (png) => createHash('sha256').update(decode(png).pixels).digest('hex');
  for (const [id, marks, expected] of [
    ['takkyu', '10210011', 'd09531cf782628060eb912c7dee1c46245be9fb52f1dfd70f6340dadeb277361'],
    ['miss', '01201', '8c273db0dc3dece5923209b318bbd6a15f060bfe25afc9df8c19cb6fe0f4803b'],
    ['u1', '012'.repeat(7) + '10', '6ca7fd9c626ca17387a2f69ba8dac4b0a41f3f640d42e0ac1435060b3aa38fdb'],
  ]) assert.equal(hash(await image(env, cardPath(id, marks))), expected);
  const post = await composePostCard(env, 'https://bukatsu.example/', '卓球部あるある', '球拾いが一番速い🏓😂');
  assert.equal(hash(post), 'c2117b16d8583d7001f89211f773d6eaeed969507c32c43b997dba375eb3a6f6');
});

test('画像のHEADは公開状態を調べ、書体を取得せずにGETと同じ配信ヘッダーを返す', async () => {
  const env = makeEnv();
  env.DB.raw.exec("INSERT INTO community_clubs(name) VALUES ('コーフボール部')");
  const path = cardPath('u1', '01021');
  let reads = 0;
  const fetch = env.ASSETS.fetch;
  env.ASSETS.fetch = (req) => { reads++; return fetch(req); };
  const head = await call(env, path, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.body, null);
  assert.equal(reads, 0);
  const get = await call(env, path);
  assert.deepEqual([...head.headers], [...get.headers]);
  env.DB.raw.exec('UPDATE community_clubs SET enabled=0');
  assert.equal((await call(env, path, { method: 'HEAD' })).status, 404);
});

test('あるあるの本文は言葉や句読点の区切りを優先し、全文を5行以内で読める', () => {
  const simple = '実験の準備で放課後が終わる。';
  assert.deepEqual(layoutPost(simple).lines, ['実験の準備で', '放課後が終わる。']);
  const short = 'ラバーを貼り替えた日は、まず友達に触らせたくなる。';
  assert.deepEqual(layoutPost(short).lines, ['ラバーを貼り替えた日は、', 'まず友達に触らせたくなる。']);
  for (const text of ['足がしびれる', '「あと1本だけ」と言われてからが、なぜか一番長い。', '先輩の「ラスト」の意味を知った。'.repeat(5),
    'サーブ練習がいつの間にか魔球の開発になってる🏓😂', 'バスケ部の練習が終わった後は、'.repeat(7).slice(0, 100)]) {
    const { size, lines } = layoutPost(text);
    assert.equal(lines.join(''), text);
    assert.ok(lines.length <= 5 && size >= 40, text);
    for (const line of lines) assert.doesNotMatch(line, /^[、。）」ーょっ]|[「（]$/);
  }
});

test('投稿の絵文字を画像から落とさず、文字の種類も描き分ける', async () => {
  const env = makeEnv();
  const card = (suffix) => composePostCard(env, 'https://bukatsu.example/', '卓球部あるある', '球拾いが一番速い' + suffix);
  assert.notDeepEqual(await card('🏓'), await card('😂'));
});

test('過去の画像キャッシュに残った文言とヘッダーを配らず、共有経路が違っても同じ画像を使う', async (t) => {
  const env = makeEnv();
  const path = cardPath('miss', '10210011');
  const cache = new Map([['https://bukatsu.example' + path, new Response('古い画像')]]);
  const original = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'caches', original);
    else delete globalThis.caches;
  });
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: { default: {
    match: async (req) => cache.get(req.url)?.clone(),
    put: async (req, res) => cache.set(req.url, res),
  } } });
  const current = await call(env, path);
  assert.equal(current.headers.get('x-robots-tag'), 'noindex');
  assert.equal(current.headers.get('content-type'), 'image/png');
  const next = await call(env, path + '?via=line');
  assert.deepEqual(await next.bytes(), await current.bytes());
  assert.equal(cache.size, 2);
  const shared = await (await call(env, '/r/' + packShare('miss', '10210011'))).text();
  const url = shared.match(/<meta property="og:image" content="([^"]+)">/)[1];
  assert.ok(url.includes('?v=') && cache.has(url));

  env.DB.raw.exec("INSERT INTO community_clubs(name) VALUES ('コーフボール部')");
  const community = cardPath('u1', '10210011');
  assert.equal((await call(env, community)).status, 200);
  env.DB.raw.exec('UPDATE community_clubs SET enabled=0');
  assert.equal((await call(env, community)).status, 404, '非公開になった画像をキャッシュからも返さない');
});

test('答えの並びごとに正しいPNGができ、実際の回答だけを解答欄に描く', async () => {
  const env = makeEnv();
  const res = await call(env, cardPath('takkyu', '10210011'));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/png');
  assert.match(res.headers.get('cache-control'), /immutable/);
  const png = decode(new Uint8Array(await res.arrayBuffer()));
  assert.deepEqual([png.width, png.height], [CARD.width, CARD.height]);
  // 帯: 答えの数だけますがあり、印は赤、ますの外は紙の色のまま
  const marks = '10210011';
  assert.deepEqual(pixel(png, x, y), rule, '解答欄の左上の角');
  assert.deepEqual(pixel(png, x + marks.length * cell, y + cell), rule, '解答欄の右下の角');
  const inked = (i) => {
    let count = 0;
    for (let py = y + line; py < y + cell; py++) for (let px = x + i * cell + line; px < x + (i + 1) * cell; px++) if (pixel(png, px, py).join() === red.join()) count++;
    return count;
  };
  const amounts = [...marks].map((_, i) => inked(i));
  for (const [i, amount] of amounts.entries()) assert.ok(amount > 40, `${i + 1}つ目のますに印が無い`);
  // 同じ印は同じ形、ちがう印はちがう形
  assert.equal(amounts[0], amounts[3]);
  assert.equal(amounts[1], amounts[4]);
  assert.equal(new Set([amounts[0], amounts[1], amounts[2]]).size, 3);
  assert.equal(inked(marks.length), 0, '答えの数より先に、印を描かない');
  for (const [px, py] of [[0, bandY], [width - 1, CARD.height - 1], [x + marks.length * cell + line, y], [x - 1, y]]) assert.deepEqual(pixel(png, px, py), paper, `${px},${py}`);

  assert.deepEqual(await image(env, cardPath('takkyu', marks)), await image(env, cardPath('takkyu', marks)), '同じ URL からは同じ画像');
  assert.notDeepEqual(await image(env, cardPath('takkyu', marks)), await image(env, cardPath('takkyu', '10210010')));
});

test('辞書と投稿から覚えた部活を、同じ判子と解答欄の間に実際の名前で描く', async () => {
  const env = makeEnv();
  env.DB.raw.exec("INSERT INTO community_clubs(name) VALUES ('コーフボール部'), ('コンピューターゲーム部')");
  const names = new Set();
  let example;
  for (const id of ['club:物理部', 'club:馬術部', 'u1', 'u2']) {
    const png = decode(await image(env, cardPath(id, '10210011')));
    const crop = (x, y, w, h) => Buffer.concat(Array.from({ length: h }, (_, i) => {
      const start = ((y + i) * width + x) * 3;
      return png.pixels.subarray(start, start + w * 3);
    }));
    const name = crop(48, 221, 812, 222);
    assert.ok(name.some((value) => value === red[0]), id);
    names.add(name.toString('base64'));
    const fixed = [crop(870, 180, 330, 322), crop(0, bandY, width, CARD.height - bandY)];
    if (!example) example = fixed;
    for (const [i, part] of fixed.entries()) assert.ok(part.equals(example[i]), id + 'の判子や解答欄が変わった');
  }
  assert.equal(names.size, 4, '部活名ごとに別の絵になる');
});

test('どの部活でも、従来の18問の並びを同じ位置に書きこめる', async () => {
  const env = makeEnv();
  for (const slug of [...data.CLUBS.map((c) => c.id), 'miss']) {
    const png = decode(await image(env, cardPath(slug, '012'.repeat(6))));
    assert.deepEqual([png.width, png.height], [CARD.width, CARD.height], `${slug} → pnpm og`);
    // 18ます並べても、右の余白に収まる
    assert.deepEqual(pixel(png, x + 18 * cell, y + cell), rule, slug);
    assert.ok(x + 18 * cell + line <= width - x);
  }
});

test('19〜23問の答案は、最後のますも印も左右の余白に収まる', async () => {
  const env = makeEnv();
  for (let n = 19; n <= 23; n++) {
    const png = decode(await image(env, cardPath('earth', '1'.repeat(n))));
    const end = x + n * 44;
    assert.deepEqual(pixel(png, end, y + cell / 2), rule);
    assert.ok(end + line <= width - x);
    assert.ok(Array.from({ length: 40 }, (_, dx) => pixel(png, end - 42 + dx, y + cell / 2)).some((rgb) => rgb[0] === red[0]));
  }
});

test('読めない符号の画像は作らない', async () => {
  const env = makeEnv();
  const token = packShare('takkyu', '10210011');
  const edited = token.slice(0, 9) + (token[9] === 'A' ? 'B' : 'A');
  for (const path of [`/card/${edited}.png`, `/card/${token}.jpg`, `/card/${token}`, `/card/${token}.png/x`, `/card/${token}x.png`, '/card/takkyu.png', '/card/default.png',
    '/card/.png', '/card/takkyu/10210011.png', '/r/takkyu/10210011']) {
    assert.equal((await call(env, path)).status, 404, path);
  }
});

test('答えの並びが付いたリンクは、その並びの画像を指す', async () => {
  const env = makeEnv();
  const token = packShare('takkyu', '10210011');
  const shared = await (await call(env, `/r/${token}`)).text();
  const photo = new URL(shared.match(/<meta property="og:image" content="([^"]+)">/)[1]);
  assert.equal(photo.origin + photo.pathname, `https://bukatsu.example/card/${token}.png`);
  assert.ok(shared.includes(`<meta property="og:url" content="https://bukatsu.example/r/${token}">`));
  assert.match(shared, /卓球部と当てられました/);
  // リンクにも見出しのタグにも、部活の id と答えの並びをそのまま書かない
  assert.ok(!/takkyu|10210011/.test(token));
  const lost = packShare('miss', '10210');
  const lostPage = await (await call(env, `/r/${lost}`)).text();
  assert.ok(lostPage.includes(`/card/${lost}.png`));
  assert.match(lostPage, /当てられませんでした/);
  assert.equal((await call(env, '/r/takkyu')).status, 404);
  // 書きかえた符号は、ふつうの見出しで返す (だれの結果でもない)
  const edited = token.slice(0, 9) + (token[9] === 'A' ? 'B' : 'A');
  const plain = await (await call(env, `/r/${edited}`)).text();
  assert.match(plain, /og\/default\.png/);
  assert.ok(!plain.includes('/card/') && !plain.includes('当てられました'));
});
