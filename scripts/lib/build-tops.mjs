// ビルド専用。各スレッドが担当の部活をまとめて描き、書体と描画器を使い回す。
import { workerData } from 'node:worker_threads';
import { readFileSync, writeFileSync } from 'node:fs';
import { renderPostTop, renderTop } from '../../src/card.js';
import { postHeading } from '../../src/metadata.js';

const { root, cards } = workerData;
const env = { ASSETS: { fetch: (req) => new Response(readFileSync(root + new URL(req.url).pathname)) } };
const url = 'https://build.local/';
for (const { id, name } of cards) {
  const base = `${root}.tops/${id}`;
  writeFileSync(base + '.bin', await renderTop(env, url, name, 6));
  if (name) writeFileSync(base + '-post.bin', await renderPostTop(env, url, postHeading(name), 6));
}
