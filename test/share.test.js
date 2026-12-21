// 共有リンクの符号とXの下書き。
import test from 'node:test';
import assert from 'node:assert/strict';
import * as data from '../public/data.js';
import { mulberry32, LIMITS } from '../public/engine.js';
import { MARKS, TOKEN, packShare, unpackShare, slugCode } from '../public/share.js';
import { xPostUrl } from '../public/sharing.js';

test('Xの下書きでは部活名の記号を保ち、リンクがない場合はタグで終わる', () => {
  const result = { hit: 0, guesses: ['吹奏楽部', '合唱部'], count: 13, answer: 'C++ & C#部' };
  const text = '吹奏楽部でも合唱部でもありません。\nC++ & C#部でした。\n\n#中学の部活当てます';
  const link = 'https://bukatsu.cp20.dev/r/example?via=x';
  for (const [url, expected] of [['', text], [link, text + '\n' + link]]) {
    const post = new URL(xPostUrl({ ...result, link: url }));
    assert.equal(post.hash, '');
    assert.deepEqual([...post.searchParams], [['text', expected]]);
  }
});

const SLUGS = [...data.CLUBS.map((c) => c.id), 'miss'];
const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const rng = mulberry32(7);
const pick = (chars, length) => Array.from({ length }, () => chars[Math.floor(rng() * chars.length)]).join('');

test('どの結果も、どの長さの並びも、符号にして元に戻せる', () => {
  assert.equal(new Set(SLUGS.map(slugCode)).size, SLUGS.length, '部活の番号が重なっている。id を変える');
  for (const slug of SLUGS) {
    for (let length = LIMITS.minQ; length <= LIMITS.maxQ + LIMITS.extraQ; length++) {
      for (const marks of ['0'.repeat(length), '2'.repeat(length), pick('012', length), pick('012', length)]) {
        const token = packShare(slug, marks);
        assert.match(token, TOKEN);
        assert.deepEqual(unpackShare(token, SLUGS), { slug, marks }, `${slug} ${marks}`);
      }
    }
  }
});

test('並びが1つちがうだけで、まったく別の符号になる', () => {
  const tokens = [];
  for (let i = 0; i < 300; i++) {
    const marks = pick('012', 12);
    const at = Math.floor(rng() * 12);
    const near = marks.slice(0, at) + ((Number(marks[at]) + 1) % 3) + marks.slice(at + 1);
    const [a, b] = [packShare('takkyu', marks), packShare('takkyu', near)];
    tokens.push([...a].filter((ch, k) => ch === b[k]).length);
  }
  // でたらめな2本なら、同じ位置の字が合うのは10字のうち平均0.16字
  assert.ok(tokens.reduce((sum, same) => sum + same, 0) / tokens.length < 0.5);
  assert.ok(Math.max(...tokens) <= 4);
});

test('書きかえた符号や、でたらめな符号は読まない', () => {
  const token = packShare('takkyu', '10210011');
  let read = 0;
  let tried = 0;
  for (let at = 0; at < token.length; at++) {
    for (const ch of ALPHABET) {
      if (ch === token[at]) continue;
      tried++;
      if (unpackShare(token.slice(0, at) + ch + token.slice(at + 1), SLUGS)) read++;
    }
  }
  assert.equal(tried, 610);
  assert.equal(read, 0, '1字だけ書きかえた符号が読めた');

  // 検査の値 (9ビット) と、使っている部活の番号 (65536のうち61) で、通るのは約50万本に1本
  let passed = 0;
  for (let i = 0; i < 200_000; i++) if (unpackShare(pick(ALPHABET, 10), SLUGS)) passed++;
  assert.ok(passed <= 3, `でたらめな符号が${passed}本読めた`);

  for (const bad of ['', 'takkyu', 'Gy9o2G9YF', 'Gy9o2G9YFUU', 'Gy9o2G9YF-', 'zzzzzzzzzz', 'Gy9o2G9YFU.png']) assert.equal(unpackShare(bad, SLUGS), null, bad);
  // 受けつける結果に無い部活の符号は読まない
  assert.equal(unpackShare(token, SLUGS.filter((slug) => slug !== 'takkyu')), null);
});

test('従来の共有リンクと長い答案を、後から加わった部活でも読み分ける', () => {
  for (const [token, slug, marks] of [
    ['K3xwWKE9wn', 'miss', '012012012012012012'], ['WkgRraGO5k', 'club:数学部', '02021'],
    ['u12Yiw7MWEn3e', 'u12', '10210'],
  ]) {
    assert.equal(packShare(slug, marks), token);
    assert.deepEqual(unpackShare(token, [slug]), { slug, marks });
  }
  for (const slug of ['u1', 'u1234567890', 'kitaku', 'club:物理部']) {
    for (const tail of ['0', '22', '0210', '00000', '22222']) {
      const marks = '012'.repeat(6) + tail;
      const token = packShare(slug, marks);
      assert.deepEqual(unpackShare(token, [slug]), { slug, marks });
      assert.equal(unpackShare(token, []), null);
    }
  }
});

test('形の合わない並びは、符号にしない', () => {
  for (const marks of ['', '1021', '1'.repeat(24), '10213', '1021a', ' 10210']) {
    assert.ok(!MARKS.test(marks));
    assert.equal(packShare('takkyu', marks), '', marks);
  }
});

test('部活のidだけでは結果を共有できない', () => {
  for (const slug of SLUGS) assert.equal(unpackShare(slug, SLUGS), null, slug);
});
