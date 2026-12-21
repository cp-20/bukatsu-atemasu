import { packShare } from '../public/share.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, startApp } from '../scripts/lib/app.mjs';
import { decode } from '../scripts/lib/png.mjs';
import worker from '../src/worker.js';
import { composePostCard } from '../src/card.js';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import catalog from '#catalog';

test('監視中にビルドが重なっても、完成した一式を配る', async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'bukatsu-build-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const script = fileURLToPath(new URL('../scripts/build.mjs', import.meta.url));
  await Promise.all([1, 2, 3].map(() => promisify(execFile)(process.execPath, [script], { cwd })));
  for (const path of ['app.js', 'index.html', 'sitemap.xml', '~partytown/analytics.js']) {
    assert.ok(readFileSync(join(cwd, 'dist/site', path)).length > 0);
  }
  assert.equal(readFileSync(join(cwd, 'dist/catalog.json'), 'utf8'), JSON.stringify(catalog));
  assert.throws(() => readFileSync(join(cwd, 'dist/site/catalog.json')), { code: 'ENOENT' });
  const { initial: { css: post } } = JSON.parse(readFileSync(join(cwd, 'dist/post-styles.json'), 'utf8'));
  assert.match(post, /klee-post\.woff2\?v=[a-f0-9]+/);
  assert.doesNotMatch(post, /klee\.woff2/);
  assert.ok(readFileSync(join(cwd, 'dist/site/fonts/klee-post.woff2')).length < 24 * 1024);
  const parts = ['miss.bin', ...catalog.CLUBS.flatMap(({ id }) => [id + '.bin', id + '-post.bin'])];
  assert.deepEqual(readdirSync(join(cwd, 'dist/site/og/top')).sort(), parts.sort());

  // 新しい Worker の1件目から、書体や描画器を読まずに実際の回答を書ける。
  const reads = [];
  const env = makeEnv({ ASSETS: {
    async fetch(req) {
      const { pathname } = new URL(req.url);
      reads.push(pathname);
      return new Response(readFileSync(join(cwd, 'dist/site', pathname)));
    },
  } });
  t.after(() => env.DB.raw.close());
  for (const [id, marks, expected] of [
    ['takkyu', '10210011', 'd09531cf782628060eb912c7dee1c46245be9fb52f1dfd70f6340dadeb277361'],
    ['miss', '01201', '8c273db0dc3dece5923209b318bbd6a15f060bfe25afc9df8c19cb6fe0f4803b'],
  ]) {
    const request = new Request(`https://bukatsu.example/card/${packShare(id, marks)}.png`);
    const image = await worker.fetch(request, env, { waitUntil() {} });
    assert.equal(createHash('sha256').update(decode(await image.bytes()).pixels).digest('hex'), expected);
  }
  assert.deepEqual(reads, ['/og/top/takkyu.bin', '/og/top/miss.bin']);
  const db = env.DB.raw;
  db.exec(`INSERT INTO plays(pid, v, answers, n, g1, truth, hit) VALUES ('seed', 'test', '[]', 5, 'takkyu', 'takkyu', 1);
    INSERT INTO aruaru(play_id, club, author, body) VALUES (1, 'takkyu', 'seed', '投稿の書き換え前');`);
  const path = 'https://bukatsu.example/aruaru/1/og.png';
  for (const text of ['球拾いが一番速い🏓😂', '放課後の体育館に入ると、'.repeat(9).slice(0, 100)]) {
    db.prepare('UPDATE aruaru SET body = ? WHERE id = 1').run(text);
    const posted = await worker.fetch(new Request(path), env);
    const whole = await composePostCard(env, path, '卓球部あるある', text);
    assert.deepEqual(decode(await posted.bytes()).pixels, decode(whole).pixels);
  }
  assert.equal(reads.filter((p) => p === '/og/top/takkyu-post.bin').length, 1);
  db.exec('UPDATE aruaru SET hidden = 1');
  assert.equal((await worker.fetch(new Request(path), env)).status, 404);
});

test('計測に使うサーバーは、HTML・CSS・JS を受け取れる方式で圧縮して配る', async (t) => {
  const site = await startApp();
  t.after(site.close);
  const get = (path, accept) => fetch(site.origin + path, { headers: { 'accept-encoding': accept } });
  for (const path of ['/', '/r/' + packShare('takkyu', '10210011'), '/style.css', '/app.js']) {
    const plain = await get(path, 'identity');
    assert.equal(plain.status, 200);
    assert.equal(plain.headers.get('content-encoding'), null);
    const body = await plain.bytes();
    for (const [accept, expected] of [['gzip, deflate, br, zstd', 'br'], ['gzip, br;q=0', 'gzip']]) {
      const compressed = await get(path, accept);
      assert.equal(compressed.headers.get('content-encoding'), expected, path);
      assert.match(compressed.headers.get('vary'), /accept-encoding/i);
      assert.ok(Number(compressed.headers.get('content-length')) < body.length);
      if (path === '/' && expected === 'br') {
        // 部名の字は共有時だけ埋めこむ。通常の表紙は22部のときの25,489バイトから3KB未満の増加に抑える。
        assert.ok(Number(compressed.headers.get('content-length')) < 25489 + 3 * 1024);
      }
      assert.deepEqual(await compressed.bytes(), body);
    }
  }
  for (const path of ['/fonts/klee.woff2', '/apple-touch-icon.png']) {
    const binary = await get(path, 'br, gzip');
    assert.equal(binary.status, 200);
    assert.equal(binary.headers.get('content-encoding'), null);
    await binary.bytes();
  }
});

test('配信する質問と割合が、もとの定義と全件一致する', async () => {
  const { gameData } = await import('../scripts/lib/assets.mjs');
  const { CLUBS, QUESTIONS } = await import('../public/data.js');
  for (const single of [false, true]) {
    const bundled = Function(gameData(single) + '\nreturn data;')();
    assert.deepEqual(bundled.CLUBS, single ? CLUBS : CLUBS.map(({ memo, ...club }) => club));
    assert.deepEqual(bundled.QUESTIONS, QUESTIONS);
  }
});

test('本体には計算済みの表だけを入れ、もとの定義 (data.js) を重ねて入れない', async () => {
  // 画面の部品が data.js を直接読むと、ビルドで埋めこむ表と二重になり、端末で表の展開もやり直す
  const { buildPage } = await import('../scripts/lib/assets.mjs');
  const { js, html } = buildPage();
  const app = '/app.js?v=' + createHash('sha256').update(js).digest('hex').slice(0, 12);
  assert.ok(html.includes(`rel="modulepreload" href="${app}"`));
  assert.ok(html.includes(`type="module" src="${app}"`));
  assert.doesNotMatch(js, /の割合が重複/, 'data.js の検査の文が本体に入っている');
  assert.ok(js.length < 160 * 1024, `本体が${(js.length / 1024).toFixed(0)}KBある`);
});

// 部活や質問が増えても、共有リンクから遊び終わるまでの転送量を抑える。
test('表紙から結果の書体までを含めて、圧縮後の本文が190KB以内に収まる', async (t) => {
  const site = await startApp();
  t.after(site.close);
  let bytes = 0;
  for (const path of ['/r/' + packShare('takkyu', '10210011'), '/app.js', '/fonts/klee.woff2', '/fonts/kurenaido.woff2', '/favicon.svg', '/api/model']) {
    const res = await fetch(site.origin + path, { headers: { 'accept-encoding': 'br' } });
    assert.equal(res.status, 200, path);
    const size = Number(res.headers.get('content-length'));
    assert.ok(size > 0, path);
    bytes += size;
    await res.bytes();
  }
  assert.ok(bytes <= 190 * 1024, `${(bytes / 1024).toFixed(1)}KB`);
});
