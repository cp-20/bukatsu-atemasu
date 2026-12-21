// JS を動かさず、検索エンジンや共有先が最初に受け取る HTML を確かめる。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LIMITS } from '../public/engine.js';
import { packShare } from '../public/share.js';
import worker from '../src/worker.js';
import { makeEnv, startApp } from '../scripts/lib/app.mjs';

const origin = 'https://' + readFileSync('wrangler.jsonc', 'utf8').match(/"pattern": "([^"]+)"/)[1];
const readPage = (env, path) => worker.fetch(new Request(origin + path), env, { waitUntil() {} });

test('画面・共有文・SNS画像に固定の収録数や見本という表示を戻さない', () => {
  for (const path of ['public/index.html', 'public/style.css', 'public/app.js', 'public/share.js', 'public/sharing.js',
    'public/aruaru/thread.js', 'src/metadata.js', 'src/community.js', 'scripts/og/template.html']) {
    assert.doesNotMatch(readFileSync(path, 'utf8'), /(?:\d+|\$\{[^}]+\})\s*(?:種類から|選)|見本|リンクを貼った人|sample-stamp/u, path);
  }
});

function metadata(html) {
  const head = html.split('</head>')[0];
  const tags = {};
  for (const [, key, value] of head.matchAll(/<meta (?:name|property)="([^"]+)" content="([^"]*)">/g)) {
    assert.ok(!(key in tags), `重複した meta タグ ${key}`);
    tags[key] = value;
  }
  const [title, ...extra] = [...head.matchAll(/<title>(.+?)<\/title>/g)];
  assert.equal(extra.length, 0);
  assert.ok(title?.[1]);
  assert.equal(tags['twitter:card'], 'summary_large_image');
  for (const key of ['title', 'description', 'image', 'image:alt']) {
    assert.ok(tags['og:' + key], key);
    assert.equal(tags['twitter:' + key], tags['og:' + key], key);
  }
  assert.equal(tags['og:image:type'], 'image/png');
  assert.equal(tags['og:image:width'], '1200');
  assert.equal(tags['og:image:height'], '630');
  assert.equal(tags['og:locale'], 'ja_JP');
  assert.equal(tags['og:site_name'], '中学の部活、当てます');
  return { ...tags, title: title[1], canonical: head.match(/<link rel="canonical" href="([^"]+)">/)?.[1] };
}

test('トップにゲームの内容があり、広告用のパラメーターは正規URLにも構造化データにも入らない', async () => {
  const env = makeEnv();
  const res = await readPage(env, '/?utm_source=test-source&seed=5');
  assert.equal(res.status, 200);
  const html = await res.text();
  const tags = metadata(html);
  assert.doesNotMatch(html, /test-source|<!--og-->/);
  assert.match(tags.title, /中学の部活、当てます.*部活診断/);
  assert.match(tags.description, /○×/);
  assert.doesNotMatch(html, /\d+種類から|見本|sample-stamp/);
  for (const fact of [`${LIMITS.minQ}〜${LIMITS.maxQ}問`, '帰宅部', 'あるある', 'いいね']) {
    assert.ok(tags.description.includes(fact), fact);
  }
  assert.match(html.split('<body>')[1], /遊び方[\s\S]*中学の部活[\s\S]*質問/);
  assert.equal(tags.canonical, origin + '/');
  assert.equal(tags['og:url'], tags.canonical);
  assert.equal(tags['og:image'], origin + '/og/default.png');
  assert.match(tags.robots, /max-image-preview:large/);
  assert.doesNotMatch(tags.robots, /noindex/);
  const site = JSON.parse(html.match(/<script type="application\/ld\+json">(.+?)<\/script>/)?.[1]);
  assert.equal(site['@type'], 'WebSite');
  assert.equal(site.name, tags['og:site_name']);
  assert.equal(site.url, tags.canonical);
  assert.equal(site.inLanguage, 'ja');
  assert.equal(site.mainEntity['@type'], 'VideoGame');
  assert.equal(site.mainEntity.isAccessibleForFree, true);
  assert.equal(site.mainEntity.image, tags['og:image']);
});

test('結果は検索対象から外し、カードには共有した部活、実際の回答数、固有の画像を出す', async () => {
  const env = makeEnv();
  for (const [slug, marks, result] of [['takkyu', '10210011', '卓球部'], ['miss', '012'.repeat(6), '当てられませんでした'], ['kitaku', '01021', '帰宅部'], ['club:物理部', '01021', '物理部']]) {
    const key = packShare(slug, marks);
    const res = await readPage(env, `/r/${key}/?utm_source=test-source`);
    assert.equal(res.status, 200);
    const html = await res.text();
    const tags = metadata(html);
    assert.match(tags.robots, /noindex/);
    assert.doesNotMatch(html, /見本|リンクを貼った人|sample-stamp/);
    assert.match(html, /そっちは？/);
    assert.ok(html.includes(`data-marks="${marks}"`));
    assert.doesNotMatch(html, /test-source|application\/ld\+json/);
    assert.ok(tags.title.includes(result));
    assert.ok(tags['og:title'].includes(result));
    assert.ok(tags['og:image:alt'].includes(result));
    assert.ok(tags['og:description'].includes(marks.length + '問'));
    assert.equal(tags['og:url'], origin + '/r/' + key);
    const image = new URL(tags['og:image']);
    assert.equal(image.origin + image.pathname, origin + `/card/${key}.png`);
    assert.match(image.search, /^\?v=\d+$/, '画像を更新するときにSNSとWorkerのキャッシュを同時に切り替える');
  }
  for (const id of ['takkyu', 'miss']) {
    const old = await readPage(env, '/r/' + id);
    assert.equal(old.status, 404);
    assert.doesNotMatch(await old.text(), /data-marks=|私のも当てて|\/card\//);
  }
  const lost = await readPage(env, '/r/unknown');
  assert.equal(lost.status, 404);
  const html = await lost.text();
  assert.match(metadata(html).robots, /noindex/);
  assert.match(html, /id="start"/, '壊れたリンクでも遊べる');
});

test('個人の結果画像と学習用の集計も検索対象から外す', async () => {
  const env = makeEnv();
  for (const path of ['/api/model', `/card/${packShare('takkyu', '10210011')}.png`]) {
    const res = await readPage(env, path);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-robots-tag'), 'noindex');
  }
});

test('robots.txt が指すサイトマップには公開する正規URLだけがある', async (t) => {
  const app = await startApp();
  t.after(app.close);
  const robots = await fetch(app.origin + '/robots.txt');
  assert.equal(robots.status, 200);
  assert.match(robots.headers.get('content-type'), /text\/plain/);
  const rules = await robots.text();
  assert.match(rules, /^User-agent: \*$/im);
  assert.doesNotMatch(rules, /^Disallow: \/(?:$|r|card|og)/im);
  assert.equal(rules.match(/^Sitemap: (.+)$/im)?.[1], origin + '/sitemap.xml');
  const sitemap = await fetch(app.origin + '/sitemap.xml');
  assert.equal(sitemap.status, 200);
  assert.match(sitemap.headers.get('content-type'), /xml/);
  const xml = await sitemap.text();
  assert.match(xml, /<urlset xmlns="http:\/\/www.sitemaps.org\/schemas\/sitemap\/0.9">/);
  assert.deepEqual([...xml.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1]), [origin + '/']);
  const key = await fetch(app.origin + '/indexnow.txt');
  assert.equal(key.status, 200);
  assert.match(key.headers.get('content-type'), /text\/plain/);
  assert.match((await key.text()).trim(), /^[a-f0-9]{32}$/);
});

test('あるあるの共有ページはOGとXで同じ個別画像と代替テキストを指定する', async (t) => {
  const app = await startApp();
  t.after(app.close);
  const home = await (await fetch(app.origin)).text();
  assert.doesNotMatch(home, /60選|href="\/aruaru\/"/);
  assert.equal((await fetch(app.origin + '/aruaru/')).status, 404);
  assert.equal((await fetch(app.origin + '/og/aruaru.png')).status, 404);
  const db = app.env.DB.raw;
  const text = '部室の "A&B" って書いた箱、誰も開けない。';
  const play = db.prepare("INSERT INTO plays(pid,v,answers,n,g1,truth,hit) VALUES ('test','1','[]',5,'takkyu','takkyu',1)").run();
  const post = db.prepare("INSERT INTO aruaru(play_id,club,author,body) VALUES (?,'takkyu','anon',?)").run(play.lastInsertRowid, text);
  const path = app.origin + '/aruaru/' + post.lastInsertRowid;
  const tags = metadata(await (await fetch(path + '/?via=copy')).text());
  assert.equal(tags['og:url'], path);
  assert.equal(new URL(tags['og:image']).pathname, '/aruaru/' + post.lastInsertRowid + '/og.png');
  assert.doesNotMatch(tags['og:image'], /via=|anon|%/);
  assert.equal(tags['og:image:alt'], '卓球部あるある。部室の &quot;A&amp;B&quot; って書いた箱、誰も開けない。');
  const png = Buffer.from(await (await fetch(tags['og:image'])).arrayBuffer());
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630]);
  const withQuery = await fetch(tags['og:image'] + '&text=override&club=tennis');
  assert.ok(png.equals(Buffer.from(await withQuery.arrayBuffer())), 'URLに書かれた別の本文は使わない');
  const head = await fetch(tags['og:image'], { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-type'), 'image/png');
  assert.equal((await head.arrayBuffer()).byteLength, 0);
});
