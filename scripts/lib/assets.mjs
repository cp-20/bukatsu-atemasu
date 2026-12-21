// 配信用・計測用・1ファイル版で共通の組み立て。public/ の原稿は書きかえない。
import { buildSync, transformSync } from 'esbuild';
import { libDirPath } from '@qwik.dev/partytown/utils';
import { createHash } from 'node:crypto';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLUBS, NEAR, QUESTIONS, DATA_VERSION, OTHER_MAX } from '../../public/data.js';
import { ORIGIN, ogTags, privacyHtml } from '../../src/metadata.js';
import { activityKeys } from '../../src/learned.js';

const source = fileURLToPath(new URL('../../public/', import.meta.url));
const read = (name) => readFileSync(join(source, name), 'utf8');
const dataUri = (name, type) => `data:${type};base64,${readFileSync(join(source, name)).toString('base64')}`;

/** 置きかえる場所が変わったら、黙って壊れずに止まる。 */
function swap(text, old, fresh) {
  const parts = text.split(old);
  if (parts.length !== 2) throw new Error(`置きかえる場所が${parts.length - 1}か所ある: ${old}`);
  return parts.join(fresh);
}

function styles(single, embed) {
  let css = read('style.css');
  // Web 版の表紙では共有リンクに限り、Worker が赤ペンの1行を部名ごと埋めこむ。
  if (!single) css = css.replace(/@font-face\s*\{[^}]*kurenaido-cover\.woff2[^}]*\}/, '');
  if (embed) {
    // 枠は中身に合わせて伸びるので、画面の高さを使う指定を取りのぞいて用紙の高さを固定する。
    css = css.replace(/^[ \t]*(?:min-|max-)?height:[^;\n]*\d[dsl]?vh\b[^;\n]*;\n/gm, '');
    if (/\d[dsl]?v(?:h|min|max|b)\b/.test(css)) throw new Error('画面の高さに合わせる指定が残っている');
    css += `
html, body { background: none; }
.desk { min-height: 0; padding: 0; }
.sheet { height: ${embed}px; min-height: 0; overflow: hidden auto; border-radius: var(--radius, 8px); }
`;
  }
  // 書体の base64 にも偶然「1vb」などが現れるので、単位の検査のあとで埋めこむ。
  let count = 0;
  css = css.replace(/url\('\/fonts\/([a-z-]+\.woff2)\?v=[0-9a-f]+'\)/g, (url, name) => {
    if (!single && !name.endsWith('-cover.woff2')) return url;
    count++;
    const path = single && name === 'kurenaido.woff2' ? '../src/kurenaido-single.woff2' : 'fonts/' + name;
    return `url('${dataUri(path, 'font/woff2')}')`;
  });
  if (count !== (single ? 4 : 1)) throw new Error(`埋めこむ書体の指定が${count}か所ある`);
  return transformSync(css, { loader: 'css', minifyWhitespace: true, charset: 'utf8', legalComments: 'none' }).code;
}

function bundle(script) {
  return buildSync({
    stdin: { contents: script, resolveDir: source, sourcefile: 'app.js' }, bundle: true, format: 'esm', minify: true,
    write: false, target: 'es2022', charset: 'utf8', legalComments: 'none', external: ['/aruaru/thread.js'],
  }).outputFiles[0].text;
}

// 部活名の照合や既定値の展開はビルド時に済ませる。
// 割合の約8割は2%。それ以外の位置と値だけを、同種のデータが続くように分けて圧縮する。
export function gameData(single) {
  const clubs = single ? CLUBS : CLUBS.map(({ memo, ...club }) => club);
  const column = (key) => {
    const values = QUESTIONS.map((q) => q[key]);
    if (values.some((v) => v?.includes('~'))) return JSON.stringify(values);
    return JSON.stringify(values.join('~')) + ".split('~')";
  };
  let gaps = '', rates = '', skip = 0;
  for (const { p } of QUESTIONS) {
    for (const value of p) {
      if (value === 0.02) { skip++; continue; }
      const percent = Math.round(value * 100);
      if (percent / 100 !== value || skip > 0xffff - 32) throw new Error('割合を整数で記録できない');
      // 空白 (32) から、割合は最大の98%からの差で記録する。
      gaps += String.fromCharCode(32 + skip);
      rates += String.fromCharCode(32 + 98 - percent);
      skip = 0;
    }
  }
  const data = JSON.stringify({ CLUBS: clubs, NEAR, DATA_VERSION, OTHER_MAX });
  return `const data = ${data};
    {
      const size = data.CLUBS.length;
      const text = ${column('q')}, keys = ${column('k')}, groups = ${column('x')}, topics = ${column('topic')};
      const implied = ${column('implies')};
      const weights = ${JSON.stringify(QUESTIONS.map((q) => q.w))};
      const direct = '${QUESTIONS.map((q) => Number(q.direct)).join('')}';
      data.QUESTIONS = ${column('id')}.map((id, i) => ({
        id, q: text[i], k: keys[i], p: Array(size).fill(0.02), w: weights[i],
        x: groups[i] || null, topic: topics[i], direct: direct[i] === '1', implies: implied[i] || null,
      }));
      const gaps = ${JSON.stringify(gaps)}, rates = ${JSON.stringify(rates)};
      let pos = 0;
      for (let i = 0; i < rates.length; i++) {
        pos += gaps.charCodeAt(i) - 32;
        data.QUESTIONS[Math.floor(pos / size)].p[pos % size] = (98 - (rates.charCodeAt(i) - 32)) / 100;
        pos++;
      }
    }`;
}

export function buildPage({ single = false, embed = 0 } = {}) {
  const app = swap(read('app.js'), "import * as data from './data.js';", gameData(single));
  const js = bundle(app);
  const css = styles(single, embed);
  let html = read('index.html').replace(/<link rel="preload" href="\/fonts\/[^"]+" as="font" type="font\/woff2" crossorigin>\n/g, '');
  // 置き換え用の目印を残し、表紙からソースの解説とインデントを除く。
  html = html.replace(/<!-- [\s\S]*?-->/g, '').replace(/^[ \t]+/gm, '')
    .replace(/<script>([\s\S]*?)<\/script>/, (_, first) =>
      '<script>' + transformSync(first, { minify: true, target: 'es2022' }).code + '</script>');
  html = swap(html, '<link rel="stylesheet" href="/style.css">', `<style>${css}</style>`);
  html = swap(html, '<!--privacy-->', single ? '' : privacyHtml);
  if (!single) {
    const version = createHash('sha256').update(js).digest('hex').slice(0, 12);
    html = html.replaceAll('"/app.js"', `"/app.js?v=${version}" fetchpriority="high"`);
    html = html.replace(/<!--og-->[\s\S]*?<!--\/og-->/, `<!--og-->\n${ogTags(ORIGIN)}\n<!--/og-->`);
    return { html, js };
  }

  html = swap(html, '<html lang="ja">', '<html lang="ja" data-api="off">');
  html = html.replace(/<!--\/?og-->\n/g, '');
  html = swap(html, '<link rel="icon" href="/favicon.svg" type="image/svg+xml">', `<link rel="icon" href="${dataUri('favicon.svg', 'image/svg+xml')}" type="image/svg+xml">`);
  html = swap(html, '<link rel="apple-touch-icon" href="/apple-touch-icon.png">\n', '');
  html = swap(html, '<link rel="modulepreload" href="/app.js">\n', '');
  html = swap(html, '<script type="module" src="/app.js"></script>', `<script type="module">\n${js.replaceAll('</script', '<\\/script')}</script>`);

  // このファイルの外を指すものが残っていたら、1つにまとまっていない。
  const outside = html.replace(/<style>[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/g, '').match(/(?:href|src|content)="\/[^"]*"/g) ?? [];
  const outsideCss = css.match(/url\((?!['"]?(?:data:|#|%23))[^)]*\)/g) ?? [];
  if (outside.length || outsideCss.length) throw new Error(`外のファイルを指している: ${[...outside, ...outsideCss].join(' ')}`);
  return { html, js };
}

export function writeSite(out) {
  const { html, js } = buildPage();
  cpSync(source, out, { recursive: true, filter: (path) => !/\.(?:html|js)$/.test(path) });
  writeFileSync(join(out, 'index.html'), html);
  writeFileSync(join(out, 'app.js'), js);
  writeFileSync(join(out, 'activities.json'), JSON.stringify(activityKeys()));
  const lib = join(out, '~partytown');
  cpSync(libDirPath(), lib, { recursive: true, filter: (path) => !path.endsWith('/debug') });
  cpSync(join(source, '../src/analytics-worker.js'), join(lib, 'analytics.js'));
  writeFileSync(join(out, 'aruaru/app.js'), bundle("import './aruaru/app.js'"));
  writeFileSync(join(out, 'aruaru/thread.js'), bundle("export { mount } from './aruaru/thread.js'"));
  writeFileSync(join(out, 'robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${ORIGIN}/sitemap.xml\n`);
  const pages = ['/'].map((path) => `  <url><loc>${ORIGIN}${path}</loc></url>`);
  writeFileSync(join(out, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${pages.join('\n')}
</urlset>
`);
  return html;
}
