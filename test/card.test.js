// 共有画像に、その人の ○ × △ の並びを書きこむ (src/card.js と Worker の /card/<符号>.png)。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker, { ogTags } from '../src/worker.js';
import { CARD, adler32, crc32 } from '../src/card.js';
import { packShare } from '../public/share.js';
import { decode } from '../scripts/lib/png.mjs';
import * as data from '../public/data.js';
import { makeEnv } from '../scripts/lib/app.mjs';

const ctx = { waitUntil() {} };
const call = (env, path, init) => worker.fetch(new Request(`https://bukatsu.example${path}`, init), env, ctx);
const cardPath = (slug, marks) => `/card/${packShare(slug, marks)}.png`;
const image = async (env, path) => new Uint8Array(await (await call(env, path)).arrayBuffer());
const { width, bandY, x, y, cell, line, paper, rule, red } = CARD;
const pixel = (png, px, py) => [...png.pixels.subarray((py * png.width + px) * 3, (py * png.width + px) * 3 + 3)];

test('検査値の計算が、決まった値と合う', () => {
  const text = new TextEncoder().encode('123456789');
  assert.equal(crc32(text), 0xcbf43926);
  assert.equal(adler32(text), 0x091e01de);
  // 途中までの値を渡して続きから計算しても、同じになる
  assert.equal(adler32(text.subarray(4), adler32(text.subarray(0, 4))), 0x091e01de);
  const long = new Uint8Array(70000).fill(255);
  assert.equal(adler32(long.subarray(30000), adler32(long.subarray(0, 30000))), adler32(long));
});

test('答えの並びを書きこんだ画像は、正しい PNG で、上の部分は作りおきの画像と同じになる', async () => {
  const env = makeEnv();
  const res = await call(env, cardPath('takkyu', '10210011'));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/png');
  assert.match(res.headers.get('cache-control'), /immutable/);
  // decode は、チャンクごとの検査値と、画素全体の検査値 (上の部分と帯をつないだ値) を確かめる
  const png = decode(new Uint8Array(await res.arrayBuffer()));
  assert.deepEqual([png.width, png.height], [CARD.width, CARD.height]);
  assert.deepEqual(png.chunks, ['IHDR', 'IDAT', 'IDAT', 'IEND']);

  const still = decode(readFileSync('public/og/takkyu.png'));
  const top = bandY * width * 3;
  assert.ok(Buffer.from(png.pixels.subarray(0, top)).equals(Buffer.from(still.pixels.subarray(0, top))), '上の部分が、答えの並びなしの画像とちがう');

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

test('どの部活でも、いちばん長い並びまで書きこめる', async () => {
  const env = makeEnv();
  for (const slug of [...data.CLUBS.map((c) => c.id), 'miss']) {
    const png = decode(await image(env, cardPath(slug, '012'.repeat(6))));
    assert.deepEqual([png.width, png.height], [CARD.width, CARD.height], `${slug} → pnpm og`);
    // 18ます並べても、右の余白に収まる
    assert.deepEqual(pixel(png, x + 18 * cell, y + cell), rule, slug);
    assert.ok(x + 18 * cell + line <= width - x);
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
  assert.ok(shared.includes(`<meta property="og:image" content="https://bukatsu.example/card/${token}.png">`));
  assert.ok(shared.includes(`<meta property="og:url" content="https://bukatsu.example/r/${token}">`));
  assert.match(shared, /卓球部と当てられました/);
  // リンクにも見出しのタグにも、部活の id と答えの並びをそのまま書かない
  assert.ok(!/takkyu|10210011/.test(token));
  const lost = packShare('miss', '10210');
  const lostPage = await (await call(env, `/r/${lost}`)).text();
  assert.ok(lostPage.includes(`/card/${lost}.png`));
  assert.match(lostPage, /当てられませんでした/);
  // 並びが無ければ、これまでどおり部活ごとの画像
  assert.ok(ogTags('https://x.example', 'takkyu').includes('/og/takkyu.png'));
  assert.match(await (await call(env, '/r/takkyu')).text(), /og\/takkyu\.png/);
  // 書きかえた符号は、ふつうの見出しで返す (だれの結果でもない)
  const edited = token.slice(0, 9) + (token[9] === 'A' ? 'B' : 'A');
  const plain = await (await call(env, `/r/${edited}`)).text();
  assert.match(plain, /og\/default\.png/);
  assert.ok(!plain.includes('/card/') && !plain.includes('当てられました'));
});
