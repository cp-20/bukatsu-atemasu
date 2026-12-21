// 使い方: node scripts/build-single.mjs [出力先] [--embed 高さ]
// 画面・書体・プログラムを1つの HTML にまとめる。サーバーなしで開いて遊べる。
// この版は通信をしない (記録の送信も、みんなの回答の読みこみもしない)。
// --embed は、ほかのページの枠の中に置くための形。用紙の高さを固定し、ページの背景を付けない。
import { buildPage } from './lib/assets.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const args = process.argv.slice(2);
const embedAt = args.indexOf('--embed');
const embed = embedAt >= 0 ? Number(args[embedAt + 1]) : 0;
if (embedAt >= 0 && !(embed >= 480)) throw new Error('--embed には、用紙の高さ (480以上の数) を付ける');
const out = args.find((a, i) => !a.startsWith('--') && (embedAt < 0 || i !== embedAt + 1)) ?? 'dist/bukatsu-atemasu.html';

const { html } = buildPage({ single: true, embed });
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, html);
console.log(`${out} (${(Buffer.byteLength(html) / 1024).toFixed(0)}KB${embed ? `、枠用、高さ${embed}px` : ''})`);
