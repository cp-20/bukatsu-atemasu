// 共有リンクの符号。部活と答えの並びを、10字か12字の英数字にまとめる。
// 画面でリンクを作り、Worker で見出しと画像に戻す。
//
// ねらいは2つ。リンクを見ただけでは部活も答えも読めないことと、字を書きかえたり当てずっぽうに作ったりしたリンクが、
// まず通らないこと (検査の値が合わなければ読まない)。
// 作り方はこのファイルにあるので、読んだ人が別の結果のリンクを作ることまでは防げない。防ぐには、Worker だけが持つ鍵での署名が要る。

/** 答えの並び。1 がはい、0 がいいえ、2 がわからない。5問から、追試を入れた23問まで。 */
export const MARKS = /^[012]{5,23}$/;
/** 符号の形。 */
export const TOKEN = /^(?:[A-H][0-9A-Za-z])?[0-9A-Za-z]{10}$/;
// 投稿から採用した部活の番号は u で始まる。回答の追加分は必ず英大文字で始める。
export const communityFromToken = (token) => /^(u[1-9]\d{0,9})(?:[A-H][0-9A-Za-z])?[0-9A-Za-z]{10}$/.exec(token)?.[1];

/** 送り手のひとこと。 */
export function shareNote(name, count) {
  const result = name ? `${name}、${count}問でバレた` : `${count}問、逃げ切った`;
  return result + '。そっちは？';
}

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const HALF = 2 ** 29; // 符号は29ビットを2つ。62の5乗に収まる大きさ
const POW = 3 ** 18; // 従来の符号に入る18問ぶんの3進数
const LENGTHS = 14; // 5問から18問
const KEYS = [0x2c1b3c6d, 0x297a2d39, 0x64a51f5b, 0x1b873593];

/** 29ビットのかきまぜ。 */
function mix(value, key) {
  let h = Math.imul(value ^ key, 0x9e3779b1);
  h ^= h >>> 15;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  return h >>> 3;
}

/** 部活の id から作る16ビットの番号。部活の並び順が変わっても、同じ id なら同じ番号になる。 */
export function slugCode(slug) {
  let h = 0x811c9dc5;
  for (let i = 0; i < slug.length; i++) h = Math.imul(h ^ slug.charCodeAt(i), 0x01000193);
  return ((h >>> 16) ^ h) & 0xffff;
}

const check = (high, low, extra) => mix(high ^ mix(low, 0x7f4a7c15 ^ extra), 0x3243f6a8) & 0x1ff;

function toText(half) {
  let out = '';
  for (let i = 0; i < 5; i++) {
    out = ALPHABET[half % 62] + out;
    half = Math.floor(half / 62);
  }
  return out;
}

function toNumber(text) {
  let half = 0;
  for (const ch of text) half = half * 62 + ALPHABET.indexOf(ch);
  return half;
}

/** 部活 (か 'miss') と答えの並びを、符号にする。並びの形が合わなければ空文字。 */
export function packShare(slug, marks) {
  if (!MARKS.test(marks)) return '';
  // 19問目以降は、先頭の0も残せるように1を添えた3進数 (最大485) を2字で表す。
  // 18問以内なら検査の値も含め、以前のリンクと完全に同じになる。
  const extra = marks.length > 18 ? parseInt('1' + marks.slice(18), 3) : 0;
  const prefix = extra ? String.fromCharCode(65 + Math.floor(extra / 62)) + ALPHABET[extra % 62] : '';
  marks = marks.slice(0, 18);
  // (部活の番号, 長さ, 並び) を1つの数にする。2の49乗より小さい
  const whole = (slugCode(slug) * LENGTHS + (marks.length - 5)) * POW + parseInt(marks, 3);
  const high = Math.floor(whole / HALF);
  let left = (check(high, whole % HALF, extra) << 20) | high;
  let right = whole % HALF;
  // 左右を入れかえながら4回かきまぜる。1字ちがうだけの並びでも、まったく別の符号になる
  for (const key of KEYS) [left, right] = [right, left ^ mix(right, key)];
  return (/^u[1-9]\d*$/.test(slug) ? slug : '') + prefix + toText(left) + toText(right);
}

/** 符号を読む。slugs は、受けつける部活の id ('miss' を含む)。読めなければ null。 */
export function unpackShare(token, slugs) {
  const id = communityFromToken(token);
  if (id) return slugs.includes(id) ? unpackShare(token.slice(id.length), [id]) : null;
  if (!TOKEN.test(token)) return null;
  let extra = 0;
  if (token.length === 12) {
    extra = (token.charCodeAt(0) - 65) * 62 + ALPHABET.indexOf(token[1]);
    if (!/^1[012]{1,5}$/.test(extra.toString(3))) return null;
    token = token.slice(2);
  }
  let left = toNumber(token.slice(0, 5));
  let right = toNumber(token.slice(5));
  if (left >= HALF || right >= HALF) return null;
  for (const key of KEYS.toReversed()) [left, right] = [right ^ mix(left, key), left];
  const high = left & 0xfffff;
  if (left >>> 20 !== check(high, right, extra)) return null;
  const whole = high * HALF + right;
  const head = Math.floor(whole / POW);
  const length = (head % LENGTHS) + 5;
  const code = Math.floor(head / LENGTHS);
  const value = whole % POW;
  if (code > 0xffff || value >= 3 ** length || (extra && length !== 18)) return null;
  const slug = slugs.find((id) => slugCode(id) === code);
  return slug ? { slug, marks: value.toString(3).padStart(length, '0') + extra.toString(3).slice(1) } : null;
}
