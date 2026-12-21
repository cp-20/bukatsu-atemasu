import { packShare } from '../public/share.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from '../scripts/lib/app.mjs';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

test('監視中にビルドが重なっても、完成した一式を配る', async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'bukatsu-build-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const script = fileURLToPath(new URL('../scripts/build.mjs', import.meta.url));
  await Promise.all([1, 2, 3].map(() => promisify(execFile)(process.execPath, [script], { cwd })));
  for (const path of ['app.js', 'index.html', 'sitemap.xml', '~partytown/analytics.js']) {
    assert.ok(readFileSync(join(cwd, 'dist/site', path)).length > 0);
  }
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
  const { js } = buildPage();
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
