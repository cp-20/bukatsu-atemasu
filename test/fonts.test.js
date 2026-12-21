import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { usedChars, fontVersion } from '../scripts/lib/charset.mjs';
import { buildPage } from '../scripts/lib/assets.mjs';
import { CLUBS, QUESTIONS, plain } from '../public/data.js';
import shared from '../src/club-fonts.json' with { type: 'json' };

// フォントは画面に出る文字だけを切り出してある。文言を変えたのに切り出し直していないと、
// その文字だけ端末の別の書体で出てしまう。

const faces = usedChars();
test('画面に出る文字が、書体ごとに切り出したフォントに入っている', () => {
  const have = JSON.parse(readFileSync('public/fonts/charset.txt', 'utf8'));
  const single = usedChars('.', true).kurenaido;
  assert.deepEqual(have, { ...faces, single }, '書体別の文字一覧が古い → pnpm fonts を走らせる');
  function covers(chars, text) {
    const missing = [...new Set(text)].filter((ch) => !chars.includes(ch));
    assert.deepEqual(missing, [], `フォントに無い文字: ${missing.join(' ')} → pnpm fonts を走らせる`);
  }
  const print = have.klee;
  const hand = have.kurenaido;
  covers(have['klee-cover'], '時他現道');
  covers(print, '現置想進面THEZOCQSLUox');
  for (const name of ['kurenaido', 'kurenaido-cover']) covers(have[name], '他来用道');
  covers(have['klee-cover'], '部活動調査票中学の部活、当てますはじめる');
  covers(have['kurenaido-cover'], '、0123456789問でバレた。そっちは？逃げ切った');
  covers(print, 'あなたは中学のとき、でしたねでは、でしょうか正解は的中不覚決定Xで共有もう一度遊び方はじめるはいいいえわからない');
  covers(hand, 'でしたか。覚えておきます知らない部活でした。次は当てます');
  covers(single, hand);
  assert.equal(shared.chars, have['kurenaido-cover']);
  assert.equal(shared.miss, readFileSync('public/fonts/kurenaido-cover.woff2').toString('base64'));
  assert.deepEqual(Object.keys(shared.clubs).sort(), CLUBS.map((c) => c.name).sort());
  for (const { q, k } of QUESTIONS) covers(print, plain(q) + k);
  for (const { name, memo } of CLUBS) {
    covers(print, name);
    covers(have.kurenaido, name);
    assert.equal(Buffer.from(shared.clubs[name], 'base64').subarray(0, 4).toString(), 'wOF2', name);
    covers(single, memo);
  }
});

test('部ごとのひとこと用の書体は、ひとことを表示する1ファイル版だけに入れる', () => {
  const font = readFileSync('src/kurenaido-single.woff2').toString('base64');
  assert.ok(buildPage({ single: true }).html.includes(font));
  assert.ok(!buildPage().html.includes(font));
});

test('フォントの URL の版数が、いまのファイルと合っている', () => {
  for (const family of Object.keys(faces)) {
    const name = family + '.woff2';
    const url = `/fonts/${name}?v=${fontVersion(`public/fonts/${name}`)}`;
    for (const file of ['public/style.css', 'public/index.html']) {
      assert.ok(readFileSync(file, 'utf8').includes(url), `${file} に ${url} が無い → pnpm fonts を走らせる`);
    }
  }
});

test('フォントは表紙が20KB以内、合わせて140KB以内', () => {
  const size = (names) => names.reduce((total, name) => total + statSync(`public/fonts/${name}.woff2`).size, 0);
  // 共有時は定型文と部名を1つのファイルにまとめる。最も大きな組み合わせでも上限を守る。
  const note = Math.max(...[shared.miss, ...Object.values(shared.clubs)].map((s) => Buffer.byteLength(s, 'base64')));
  const cover = size(Object.keys(faces).filter((name) => name.endsWith('-cover') && name !== 'kurenaido-cover')) + note;
  const total = size(Object.keys(faces).filter((name) => !name.endsWith('-cover'))) + cover;
  assert.ok(cover < 20 * 1024, `表紙${(cover / 1024).toFixed(1)}KB`);
  assert.ok(total < 140 * 1024, `合計${(total / 1024).toFixed(1)}KB`);
});
