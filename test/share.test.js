// 共有リンクの符号 (public/share.js)。
import test from 'node:test';
import assert from 'node:assert/strict';
import * as data from '../public/data.js';
import { mulberry32, LIMITS } from '../public/engine.js';
import { MARKS, TOKEN, packShare, unpackShare, readShare, slugCode } from '../public/share.js';

const SLUGS = [...data.CLUBS.map((c) => c.id), 'miss'];
const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const rng = mulberry32(7);
const pick = (chars, length) => Array.from({ length }, () => chars[Math.floor(rng() * chars.length)]).join('');

test('出回ったリンクが読めなくならないよう、符号の形を変えない', () => {
  // ここが落ちたら、share.js の定数か並べ方を変えている。もとに戻す (部活の id を変えたときも落ちる)
  for (const [slug, marks, token] of [
    ['takkyu', '10210011', 'Gy9o2G9YFU'],
    ['takkyu', '10210010', '2dS3A4jc6l'],
    ['takkyu', '00000', 'VJ53RAPMAF'],
    ['yakyu', '00000', 'D6nisVgcsu'],
    ['miss', '111111111111111111', '3cR20NyYjj'],
  ]) {
    assert.equal(packShare(slug, marks), token);
    assert.deepEqual(unpackShare(token, SLUGS), { slug, marks });
  }
});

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

test('形の合わない並びは、符号にしない', () => {
  for (const marks of ['', '1021', '1'.repeat(19), '10213', '1021a', ' 10210']) {
    assert.ok(!MARKS.test(marks));
    assert.equal(packShare('takkyu', marks), '', marks);
  }
});

test('並びなしのリンク (部活の id) も読める。id が符号として読まれることはない', () => {
  assert.deepEqual(readShare('takkyu', SLUGS), { slug: 'takkyu', marks: '' });
  assert.deepEqual(readShare('miss', SLUGS), { slug: 'miss', marks: '' });
  assert.deepEqual(readShare('Gy9o2G9YFU', SLUGS), { slug: 'takkyu', marks: '10210011' });
  assert.equal(readShare('unknown', SLUGS), null);
  assert.equal(readShare('', SLUGS), null);
  for (const slug of SLUGS) assert.equal(unpackShare(slug, SLUGS), null, slug);
});
