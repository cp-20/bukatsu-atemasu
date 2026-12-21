// Wrangler が開発時も配信時も同じ手順で組み立てる。
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import { writeSite } from './lib/assets.mjs';
import catalog from '../src/catalog.js';
import postStyles from './lib/post-styles.mjs';

async function drawParts(root, cards) {
  const worker = new Worker(new URL('./lib/build-tops.mjs', import.meta.url), { workerData: { root, cards } });
  const [code] = await once(worker, 'exit');
  if (code !== 0) throw new Error(`OG画像の事前生成に失敗 (終了コード${code})`);
}

// 部名と判子をビルド時に圧縮しておけば、初回の共有でも書体や Wasm を読まずに済む。
async function writeTops(root) {
  const cards = [...catalog.CLUBS.map(({ id, name }) => ({ id, name })), { id: 'miss' }];
  const hash = createHash('sha256').update(JSON.stringify(cards));
  for (const path of ['scripts/build.mjs', 'scripts/lib/build-tops.mjs', 'src/card.js', 'src/png.js', 'src/metadata.js', 'src/stamps.json', 'pnpm-lock.yaml']) {
    hash.update(readFileSync(new URL('../' + path, import.meta.url)));
  }
  for (const face of ['print', 'clubs', 'hand']) hash.update(readFileSync(`${root}/og/${face}.ttf`));
  // 開発中に CSS や質問文だけを直したときは、完成済みの一式を使う。
  const cache = 'dist/.tops-' + hash.digest('hex');
  if (!existsSync(cache)) {
    const pending = root + '.tops';
    mkdirSync(pending);
    const count = Math.min(3, availableParallelism(), cards.length);
    const jobs = Array.from({ length: count }, (_, i) => drawParts(root, cards.filter((_, j) => j % count === i)));
    // 失敗したときも、ほかの書き込みが終わってから作業先を片付ける。
    const failed = (await Promise.allSettled(jobs)).find((job) => job.status === 'rejected');
    if (failed) throw failed.reason;
    try {
      renameSync(pending, cache);
    } catch (error) {
      // 同じ内容を別のビルドが先に書き終えた場合。
      if (!['ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error;
    }
  }
  cpSync(cache, root + '/og/top', { recursive: true });
}

const out = 'dist/site';
// 複数の監視対象が同時に変わっても、別のビルドが書いている途中のディレクトリを消さない。
mkdirSync('dist', { recursive: true });
const staged = mkdtempSync('dist/.site-');
try {
  writeSite(staged);
  await writeTops(staged);
  // Worker 専用のデータは静的ファイルの公開先に置かない。
  for (const [name, data] of [['catalog', catalog], ['post-styles', postStyles]]) {
    writeFileSync(staged + '.json', JSON.stringify(data));
    renameSync(staged + '.json', `dist/${name}.json`);
  }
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
  rmSync(staged + '.json', { force: true });
  rmSync(staged + '.tops', { recursive: true, force: true });
}
