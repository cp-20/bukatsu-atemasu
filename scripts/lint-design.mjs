// 使い方: node scripts/lint-design.mjs
// 見た目と文言の決まりを機械で確かめる。目で見て直したことを、あとから崩さないためのもの。
//   色     … 色の値は :root の変数にだけ書く。文字と地の明るさの差は 4.5:1 以上。
//            印刷の ○ × △ は押す場所の目印なので、地との差を 3:1 以上にする
//   余白   … 大きさと余白は 4px の倍数 (1px・2px と、/* lint-ok: 理由 */ を付けた行は別)
//   文字   … 太さは 400 / 500 / 600
//   動き   … 動かすのは transform / opacity / 線の出かた / 色だけ (レイアウトを動かさない)。
//            緩急は var(--ease) と var(--ease-pen) の2本。all の指定と、くり返す動きは使わない
//   説明   … 使い方の説明を画面に書かない。説明用の部品 (.note など) を作らず、
//            「〜してください」のような指示の文を置かない。画面ごとに、置ける文字数に上限を設ける。
//            ボタンの名前は説明ではないので添える。○ × △ には答えの名前 (はい / いいえ / わからない) だけを添える
//   文言   … 感嘆符・絵文字・全角かっこ・全角数字・三点リーダーを使わない。数字と日本語の間を空けない。
//            ボタンや見出しなど短い文言の末尾に句点を付けない
import { readFileSync } from 'node:fs';
import { strip } from './lib/charset.mjs';

const errors = [];
const fail = (where, message) => errors.push(`${where}: ${message}`);

// ---- CSS ----

const rawCss = readFileSync('public/style.css', 'utf8');
const okLines = new Set(rawCss.split('\n').flatMap((line, i) => (line.includes('lint-ok') ? [i + 1] : [])));
const lineOf = (index) => rawCss.slice(0, index).split('\n').length;

const SIZED = /^(margin|padding|gap|row-gap|column-gap|top|right|bottom|left|inset|width|height|min-width|min-height|max-width|max-height|border-radius|flex-basis|line-height)(-|$)/;
// 動かしてよい性質。これ以外 (幅・高さ・余白・位置) を動かすと、レイアウトの計算が毎コマ走って引っかかる
const MOVABLE = new Set(['opacity', 'transform', 'translate', 'scale', 'background-color', 'color', 'border-color', 'stroke-dashoffset', 'clip-path']);
const EASINGS = ['--ease', '--ease-pen'];
// 説明を書くための部品。作ると、そこに説明を書きたくなる
const EXPLAINERS = /\.(note|lead|rules|hint|help|desc|caption|subtitle|guide|tips)\b/;
const tokens = {};
const rules = {};

for (const block of rawCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
  const selector = block[1].replace(/\/\*[\s\S]*?\*\//g, '').trim();
  const bodyStart = block.index + block[1].length + 1;
  for (const decl of block[2].matchAll(/([\w-]+)\s*:\s*([^;]+);/g)) {
    const [, prop, value] = decl;
    const line = lineOf(bodyStart + decl.index);
    const where = `style.css:${line} ${selector} { ${prop} }`;
    if (selector === ':root' && prop.startsWith('--')) tokens[prop] = value.trim();
    (rules[selector] ??= {})[prop] = value.trim();
    if (okLines.has(line)) continue;

    if (selector !== ':root' && /#[0-9a-f]{3,8}\b/i.test(value)) fail(where, '色の値は :root の変数に書く');
    if (SIZED.test(prop)) {
      for (const px of value.matchAll(/(-?\d*\.?\d+)px/g)) {
        const n = Math.abs(Number(px[1]));
        if (n > 2 && n % 4 !== 0) fail(where, `${px[0]} は 4px の倍数でない`);
      }
    }
    if (prop === 'font-weight' && !['400', '500', '600'].includes(value.trim())) fail(where, `太さ ${value.trim()} は使わない`);
    if (/^transition(-property)?$/.test(prop)) {
      const plain = value.replace('!important', '').trim();
      if (/\ball\b/.test(value)) fail(where, 'all の指定は使わない');
      if (plain !== 'none') {
        // かっこの中のコンマ (cubic-bezier など) では区切らない
        for (const part of plain.split(/,(?![^(]*\))/)) {
          const [name, ...timing] = part.trim().split(/\s+/);
          if (!MOVABLE.has(name)) fail(where, `${name} は動かさない (動かしてよいのは ${[...MOVABLE].join(' / ')})`);
          const instant = timing.includes('0s') && !timing.some((t) => t.startsWith('var('));
          if (prop === 'transition' && !instant && !EASINGS.some((e) => part.includes(`var(${e})`))) fail(where, `緩急は ${EASINGS.map((e) => `var(${e})`).join(' か ')} を使う`);
        }
      }
    }
    if (prop.startsWith('animation')) fail(where, 'animation は使っていない。くり返す動きを足さない');
    if (value.includes('cubic-bezier') && !EASINGS.includes(prop)) fail(where, `緩急は ${EASINGS.join(' と ')} だけ`);
  }
  if (EXPLAINERS.test(selector)) fail(`style.css:${lineOf(block.index)} ${selector}`, '説明を書くための部品を作らない');
}
if (/@keyframes/.test(rawCss)) fail('style.css', '@keyframes は使っていない。くり返す動きを足さない');
if (/<style|style="/.test(readFileSync('public/index.html', 'utf8'))) fail('index.html', '見た目は style.css に書く');
if (/iterations|Infinity/.test(readFileSync('public/app.js', 'utf8'))) fail('app.js', 'くり返す動きを足さない');

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrastOf(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
const contrast = (a, b) => contrastOf(tokens[a], tokens[b]);
/** 地 bg の上に、濃さ alpha で fg を重ねた色。 */
function mix(fg, bg, alpha) {
  const channel = (hex, i) => parseInt(hex.slice(i, i + 2), 16);
  return `#${[1, 3, 5].map((i) => Math.round(channel(fg, i) * alpha + channel(bg, i) * (1 - alpha)).toString(16).padStart(2, '0')).join('')}`;
}
const PAIRS = [
  ['--ink', '--paper'], ['--ink-2', '--paper'], ['--ink-3', '--paper'], ['--red', '--paper'],
  ['--ink', '--paper-up'], ['--ink-2', '--paper-up'], ['--ink-3', '--paper-up'], ['--red', '--paper-up'],
  ['--ink', '--paper-down'], ['--ink-2', '--paper-down'],
  ['--paper-up', '--ink'], ['--paper-up', '--ink-soft'],
];
for (const [fg, bg] of PAIRS) {
  if (!tokens[fg] || !tokens[bg]) fail('style.css', `${fg} か ${bg} が :root に無い`);
  else if (contrast(fg, bg) < 4.5) fail('style.css', `${fg} と ${bg} の差が ${contrast(fg, bg).toFixed(2)}:1 (4.5:1 以上にする)`);
}
// 押す前の (印刷の) 記号は、押す場所の目印。薄すぎると、どこを押すのかが見えない
const print = rules['.print'] ?? {};
if (print.stroke !== 'var(--ink)' || !(Number(print.opacity) > 0)) fail('style.css .print', '印刷の記号は、--ink を opacity で薄めて描く');
else if (tokens['--ink'] && tokens['--paper-up']) {
  const seen = contrastOf(mix(tokens['--ink'], tokens['--paper-up'], Number(print.opacity)), tokens['--paper-up']);
  if (seen < 3) fail('style.css .print', `印刷の記号と地の差が ${seen.toFixed(2)}:1 (3:1 以上にする)`);
}

// ---- 文言 ----

const JA = /[ぁ-んァ-ヶ一-龠]/;
function checkCopy(where, text, { short = false } = {}) {
  if (/[!！]/.test(text)) fail(where, `感嘆符を使わない「${text}」`);
  if (/\p{Extended_Pictographic}/u.test(text.replace(/[©®™]/g, ''))) fail(where, `絵文字を使わない「${text}」`);
  if (/[（）]/.test(text)) fail(where, `かっこは半角にする「${text}」`);
  if (/[０-９]/.test(text)) fail(where, `数字は半角にする「${text}」`);
  if (/…|\.\.\./.test(text)) fail(where, `三点リーダーを使わない「${text}」`);
  if (/\d [ぁ-んァ-ヶ一-龠]|[ぁ-んァ-ヶ一-龠] \d/.test(text)) fail(where, `数字と日本語の間を空けない「${text}」`);
  if (/[ぁ-んァ-ヶ一-龠]\(|\)[ぁ-んァ-ヶ一-龠]/.test(text)) fail(where, `半角かっこの外側に空白を入れる「${text}」`);
  if (short && /。$/.test(text.trim())) fail(where, `短い文言の末尾に句点を付けない「${text}」`);
}

for (const file of ['public/app.js', 'public/data.js', 'src/worker.js']) {
  const code = strip(readFileSync(file, 'utf8'));
  for (const m of code.matchAll(/'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g)) {
    const text = (m[1] ?? m[2]).replace(/\$\{[^}]*\}/g, 'X').replace(/\\n/g, ' ');
    // 共有の文は、遊んだ人が自分の言葉として投稿する文なので、句点で終えてよい
    if (JA.test(text)) checkCopy(file, text, { short: !/[、。].*[、。]|当てられた。|当てられなかった。/.test(text) });
  }
}

const html = strip(readFileSync('public/index.html', 'utf8'));

// ---- 説明を書かない ----

// 指示や案内の言い回し。画面に出る文 (app.js の文字列と、「遊び方」を除く index.html) で使わない
const INSTRUCTION = /ください|できます|しましょう|タップ|クリック|押して|選んで|入力して/;
const visible = (fragment) => fragment.replace(/<(svg|noscript)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const page = html.replace(/<dialog[\s\S]*?<\/dialog>/g, '');
if (INSTRUCTION.test(visible(page.slice(page.indexOf('<body'))))) fail('index.html', `指示の文を置かない「${visible(page.slice(page.indexOf('<body'))).match(INSTRUCTION)[0]}」`);
for (const m of strip(readFileSync('public/app.js', 'utf8')).matchAll(/'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g)) {
  const text = m[1] ?? m[2];
  if (INSTRUCTION.test(text)) fail('app.js', `指示の文を置かない「${text}」`);
}
if (EXPLAINERS.test(html.replace(/class="([^"]*)"/g, (_, names) => names.split(/\s+/).map((n) => `.${n}`).join(' ')))) fail('index.html', '説明を書くための部品を作らない');
// 画面ごとの、はじめから置いてある文字数の上限。足すなら、何かを削る
// 回答ボタン、正解の入力欄、結果の共有欄は同時には出ない。結果には端末共有とLINEの片方だけを表示する。
const BUDGET = { cover: 18, exam: 28 };
const countText = (fragment) => visible(fragment).replace(/\s/g, '').length;
/** 同じタグが入れ子になっていても、対になる終了タグまでを返す。 */
function block(tag, name) {
  const start = html.indexOf(`<${tag} class="${name}"`);
  if (start < 0) return '';
  let depth = 0;
  for (const match of html.slice(start).matchAll(new RegExp(`<(/?)${tag}\\b[^>]*>`, 'g'))) {
    depth += match[1] ? -1 : 1;
    if (depth === 0) return html.slice(start, start + match.index + match[0].length);
  }
  return '';
}
for (const [name, max] of Object.entries(BUDGET)) {
  const section = block('section', 'screen ' + name);
  if (!section) fail('index.html', `.screen.${name} が無い`);
  else {
    const count = Math.max(...['play', 'teach', 'native', 'line'].map((state) => {
      let variant = section;
      if (state !== 'teach') variant = variant.replace(block('div', 'teach'), '');
      if (state !== 'play') variant = variant.replace(block('div', 'controls'), '');
      if (state === 'play' || state === 'teach') {
        return countText(variant.replace(block('div', 'report'), '').replace(block('div', 'finish'), ''));
      }
      variant = variant.replace(new RegExp(`<(button|a) [^>]*id="${state}"[^>]*>.*?</\\1>`), '');
      // 「読み違い」は外れたとき、「結果を共有」の見出しは的中してあるあるが出たときだけ。
      return Math.max(
        countText(variant.replace(block('div', 'report'), '')),
        countText(variant.replace(block('h2', 'share-title'), '')),
      );
    }));
    if (count > max) fail('index.html', `.screen.${name} の文字が${count}字ある (上限${max}字)。説明を足さない`);
  }
}
// ○ × △ に添えるのは、答えの名前だけ。△ は名前がないと意味が決まらないので、消さない。説明は書きそえない
const ANSWER_NAME_MAX = 5;
for (const m of html.matchAll(/<button class="ans[^>]*>([\s\S]*?)<\/button>/g)) {
  const name = visible(m[1]);
  if (!name) fail('index.html', '○ × △ に、答えの名前を添える');
  else if (name.length > ANSWER_NAME_MAX) fail('index.html', `○ × △ に添えるのは答えの名前だけ (${ANSWER_NAME_MAX}字まで)「${name}」`);
  // 見えている名前が、そのまま読み上げ用の名前になる。別の名前を重ねると、見た目と読み上げがずれる
  if (/aria-label=/.test(m[0])) fail('index.html', '○ × △ に aria-label を重ねない (見えている名前を読み上げに使う)');
}

for (const m of html.matchAll(/<(button|h1|h2|h3|label|dt|li|time|small|p class="(?:crowd|stats|label|say-line|from|memo)[^"]*")[^>]*>([\s\S]*?)<\/(?:button|h1|h2|h3|label|dt|li|time|small|p)>/g)) {
  const text = m[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  // 2文をつなぐ句点は残してよい。末尾だけを見る
  if (text) checkCopy('index.html', text, { short: true });
}
for (const m of html.matchAll(/<(dd|title)[^>]*>([\s\S]*?)<\/(?:dd|title)>|content="([^"]*)"/g)) {
  const text = (m[2] ?? m[3] ?? '').replace(/<[^>]+>/g, '').trim();
  if (JA.test(text)) checkCopy('index.html', text);
}
for (const m of html.matchAll(/<button(?![^>]*\btype=)[^>]*>/g)) fail('index.html', `button に type を付ける ${m[0]}`);

if (errors.length) {
  console.error(errors.join('\n'));
  console.error(`\n見た目・文言の決まりに合わない箇所が${errors.length}件あります`);
  process.exit(1);
}
console.log('見た目・文言の決まり: 問題なし');
