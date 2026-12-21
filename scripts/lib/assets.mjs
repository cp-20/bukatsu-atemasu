// 配信用・計測用・1ファイル版で共通の組み立て。public/ の原稿は書きかえない。
import { buildSync, transformSync } from 'esbuild';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLUBS, NEAR, QUESTIONS, DATA_VERSION, OTHER_MAX } from '../../public/data.js';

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
    return `url('${dataUri('fonts/' + name, 'font/woff2')}')`;
  });
  if (count !== (single ? 4 : 1)) throw new Error(`埋めこむ書体の指定が${count}か所ある`);
  return transformSync(css, { loader: 'css', minifyWhitespace: true, charset: 'utf8', legalComments: 'none' }).code;
}

export function buildPage({ single = false, embed = 0 } = {}) {
  // 部活の id と割合の検査、全質問の表の展開はここで済ませ、端末には計算済みの値を渡す。
  // 質問が242問あると、低速端末の計測では表の展開だけで約45msかかる。
  const data = JSON.stringify({ CLUBS, NEAR, QUESTIONS, DATA_VERSION, OTHER_MAX });
  const app = swap(read('app.js'), "import * as data from './data.js';", `const data = ${data};`);
  const bundle = buildSync({
    stdin: { contents: app, resolveDir: source, sourcefile: 'app.js' }, bundle: true, format: 'esm', minify: true,
    write: false, target: 'es2022', charset: 'utf8', legalComments: 'none',
  });
  const js = bundle.outputFiles[0].text;
  const css = styles(single, embed);
  let html = read('index.html').replace(/<link rel="preload" href="\/fonts\/[^"]+" as="font" type="font\/woff2" crossorigin>\n/g, '');
  html = swap(html, '<link rel="stylesheet" href="/style.css">', `<style>${css}</style>`);
  if (!single) return { html, js };

  html = swap(html, '<html lang="ja">', '<html lang="ja" data-api="off">');
  html = html.replace(/<!--og-->[\s\S]*?<!--\/og-->\n/, '');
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
  return html;
}
