// 画面の撮影・OGP 画像・通しの動作確認で使う、ブラウザと配信の起動。
// public/ を、その場かぎりのポートで配る (つねに動かしておくサーバーではない)。
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, readdirSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import { chromium } from 'playwright-core';

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml', '.json': 'application/json' };

/** 回線の制限が圧縮後の本文にかかるよう、Worker と静的ファイルを同じ方法で配る。 */
export function send(req, res, status, headers, body) {
  if (/^(text\/|application\/json|image\/svg)/.test(headers['content-type']) && body.length) {
    headers.vary = 'Accept-Encoding';
    const weights = new Map();
    for (const part of (req.headers['accept-encoding'] ?? '').toLowerCase().split(',')) {
      const [name, q = '1'] = part.trim().split(/\s*;\s*q=/);
      weights.set(name, Number(q));
    }
    const br = weights.get('br') ?? 0;
    const gzip = weights.get('gzip') ?? 0;
    if (br > 0 && br >= gzip) {
      body = brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } });
      headers['content-encoding'] = 'br';
    } else if (gzip > 0) {
      body = gzipSync(body);
      headers['content-encoding'] = 'gzip';
    }
  }
  res.writeHead(status, { ...headers, 'content-length': body.length });
  res.end(body);
}

/** handler(req, res) が true を返したら、そこで応答済みとして扱う (API の代役を差しこむため)。 */
export async function serve(root = 'public', handler = null) {
  const base = resolve(root);
  const server = createServer(async (req, res) => {
    try {
      if (handler && (await handler(req, res))) return;
      const url = new URL(req.url, 'http://x');
      let path = normalize(decodeURIComponent(url.pathname));
      if (path.startsWith('/r/')) path = '/index.html';
      if (path.endsWith('/')) path += 'index.html';
      const file = join(base, path);
      if (!file.startsWith(base + sep)) throw new Error('outside');
      const body = await readFile(file);
      send(req, res, 200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' }, body);
    } catch {
      res.writeHead(404).end('not found');
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { origin: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

function chromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const base = join(homedir(), '.cache/ms-playwright');
  if (!existsSync(base)) return undefined;
  const dirs = readdirSync(base).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
  for (const d of dirs) {
    for (const sub of ['chrome-linux64/chrome', 'chrome-linux/chrome']) {
      if (existsSync(join(base, d, sub))) return join(base, d, sub);
    }
  }
  return undefined;
}

export async function launch() {
  const path = chromePath();
  return chromium.launch(path ? { executablePath: path } : {});
}

export const PHONE = { viewport: { width: 390, height: 760 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, locale: 'ja-JP', timezoneId: 'Asia/Tokyo' };
