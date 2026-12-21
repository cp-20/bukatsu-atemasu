// 画面に出る文字の一覧。フォントの切り出しと、切り出し忘れの検査で使う。
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { CLUBS, QUESTIONS, plain } from '../../public/data.js';
import { shareNote } from '../../public/share.js';

// 画素比1の画面で漢字の線を揃えるとき、本文と投稿の見出しが同じ基準になるよう残す字。
export const KLEE_GUIDES = '現置想進面';

/** コメントは画面に出ないので除く。 */
export function strip(text) {
  return text
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

export function usedChars(root = '.', single = false) {
  const html = strip(readFileSync(`${root}/public/index.html`, 'utf8'));
  const app = strip(readFileSync(`${root}/public/app.js`, 'utf8')).split('\n');
  const text = (pattern) => [...html.matchAll(pattern)].map((m) => m[1].replace(/<[^>]+>/g, '')).join('');
  // 画面に組み立てる文。識別子や記号など、コードの半角文字を除く。
  const lines = (pattern) => app.filter((line) => pattern.test(line)).join('').replace(/[\x00-\x7f]/g, '');
  const names = CLUBS.map((c) => c.name).join('');
  const questions = QUESTIONS.map((q) => plain(q.q) + q.k).join('');
  // オンラインでは、部ごとのひとことの代わりに「あるある」を別の書体で表示する。
  const memos = single ? CLUBS.map((c) => c.memo).join('') : '';
  const cover = text(/<span class="on-start">([^<]+)<\/span>/g)
    + text(/<h1[^>]*>(.*?)<\/h1>/g) + text(/id="start"[^>]*>(.*?)<\/button>/g) + '私のも当てて';
  const note = shareNote('部', 1234567890) + shareNote('', 1);
  const buttons = text(/<(?:button|a) class="btn[^"]*"[^>]*>([^<]+)</g) + text(/<span class="ans-name">([^<]+)<\/span>/g)
    + text(/<h2 class="about-title"[^>]*>(.*?)<\/h2>/g);
  const print = questions + names + buttons + lines(/(?:el\.sayPre|el\.sayPost)\.textContent|stampDown\(/);
  const hand = memos + lines(/setPhrases\(el\.memo/);
  // 小さい文字の線を画素にそろえる際、ブラウザは同じファイルにある字を基準にする。
  // 旧版と同じ上下の基準線になるよう、漢字と「X」の描画に必要な参照字を残す。
  const chars = (all) => [...new Set(all)].sort().join('');
  return {
    // 教科書体は「らす」など隣り合う字の間隔を調整する。本文は文ごと同じファイルで組む。
    klee: chars(print + KLEE_GUIDES + 'THEZOCQSLUox'),
    // 通常の表紙では赤ペンを使わない。判定とひとことは、このファイルだけで全て描けるようにする。
    kurenaido: chars(names + hand + '他来用道'),
    'klee-cover': chars(cover + '時他現道'),
    'kurenaido-cover': chars(note + '他来用道'),
  };
}

/** フォントの中身から作る短い版数。URL の ?v= に付ける。 */
export const fontVersion = (path) => createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 8);
