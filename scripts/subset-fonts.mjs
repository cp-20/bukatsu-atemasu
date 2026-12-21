// 使い方: node scripts/subset-fonts.mjs
// 画面に出る文字だけを Klee One と Zen Kurenaido から切り出し、public/fonts/ に woff2 で置く。
// 文言を変えたら走らせ直す (test/fonts.test.js が、切り出し忘れを検査する)。
// 元のフォントは .cache/fonts/ に置く。無ければ google/fonts から取得する。
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, statSync } from 'node:fs';
import { fontVersion, KLEE_GUIDES, usedChars } from './lib/charset.mjs';
import { CLUBS } from '../public/data.js';

const FONTS = [
  { src: 'KleeOne-SemiBold.ttf', dir: 'kleeone', name: 'klee', license: 'KleeOne-OFL.txt' },
  { src: 'ZenKurenaido-Regular.ttf', dir: 'zenkurenaido', name: 'kurenaido', license: 'ZenKurenaido-OFL.txt' },
  { src: 'NotoEmoji[wght].ttf', dir: 'notoemoji', license: 'NotoEmoji-OFL.txt' },
];
const CACHE = '.cache/fonts';
const OUT = 'public/fonts';
mkdirSync(CACHE, { recursive: true });
mkdirSync(OUT, { recursive: true });

async function fetchTo(url, path) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  writeFileSync(path, Buffer.from(await res.arrayBuffer()));
}

const chars = usedChars();
const single = usedChars('.', true).kurenaido;
let css = readFileSync('public/style.css', 'utf8');
let html = readFileSync('public/index.html', 'utf8');

for (const font of FONTS) {
  const src = `${CACHE}/${font.src}`;
  const license = `${CACHE}/${font.license}`;
  if (!existsSync(src)) await fetchTo(`https://raw.githubusercontent.com/google/fonts/main/ofl/${font.dir}/${encodeURIComponent(font.src)}`, src);
  if (!existsSync(license)) await fetchTo(`https://raw.githubusercontent.com/google/fonts/main/ofl/${font.dir}/OFL.txt`, license);

  copyFileSync(license, `${OUT}/${font.license}`);
  if (!font.name) continue; // 共有画像専用。画面用のwoff2は作らない。
  if (font.name === 'kurenaido') {
    execFileSync('python3', ['-I', 'scripts/lib/subset.py', src, 'src/kurenaido-single.woff2', single], { input: '[]' });
  }
  for (const name of [font.name, font.name + '-cover']) {
    const path = `${OUT}/${name}.woff2`;
    const text = chars[name];
    execFileSync('python3', ['-I', 'scripts/lib/subset.py', src, path, text], {
      input: name === 'kurenaido-cover' ? JSON.stringify(CLUBS.map((c) => c.name)) : '[]',
      stdio: ['pipe', 'inherit', 'inherit'],
    });

    const url = `/fonts/${name}.woff2?v=${fontVersion(path)}`;
    const stamp = new RegExp(`/fonts/${name}\\.woff2(?:\\?v=[0-9a-f]+)?`, 'g');
    html = html.replace(stamp, url);
    css = css.replace(stamp, url);
    if (name.endsWith('-cover')) {
      const range = [...text].map((c) => 'U+' + c.codePointAt(0).toString(16)).join(',');
      css = css.replace(/@font-face\s*\{[^}]*\}/g, (rule) => rule.includes(url) ? rule.replace(/unicode-range: [^;]+/, `unicode-range: ${range}`) : rule);
    }
    console.log(`${name}.woff2: ${text.length}字 / ${(statSync(path).size / 1024).toFixed(1)}KB`);
  }
}

// 投稿単体では部名と「あるある」の見出しにしか本文用の書体を使わない。
const heading = CLUBS.map((c) => c.name).join('') + 'ある' + KLEE_GUIDES;
const postFont = `${OUT}/klee-post.woff2`;
execFileSync('python3', ['-I', 'scripts/lib/subset.py', `${OUT}/klee.woff2`, postFont, heading], { input: '[]' });
console.log(`klee-post.woff2: ${new Set(heading).size}字 / ${(statSync(postFont).size / 1024).toFixed(1)}KB`);
writeFileSync(`${OUT}/charset.txt`, JSON.stringify({ ...chars, single }, null, 2) + '\n');
writeFileSync('public/style.css', css);
writeFileSync('public/index.html', html);
