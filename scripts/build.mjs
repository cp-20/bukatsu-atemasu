// Wrangler が開発時も配信時も同じ手順で組み立てる。
import { mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { writeSite } from './lib/assets.mjs';

const out = 'dist/site';
// 複数の監視対象が同時に変わっても、別のビルドが書いている途中のディレクトリを消さない。
mkdirSync('dist', { recursive: true });
const staged = mkdtempSync('dist/.site-');
try {
  writeSite(staged);
  for (;;) {
    try {
      renameSync(staged, out);
      break;
    } catch (error) {
      if (!['ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error;
      const previous = staged + '-old';
      try {
        renameSync(out, previous);
        rmSync(previous, { recursive: true, force: true });
      } catch (old) {
        if (old.code !== 'ENOENT') throw old;
      }
    }
  }
} finally {
  rmSync(staged, { recursive: true, force: true });
}
