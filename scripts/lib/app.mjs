// 手元で動かすための代役。テストと画面の撮影が使う。
// D1 は本物と同じ SQLite にマイグレーションを流して作り、配信は Wrangler と同じ成果物と src/worker.js を使う。
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import worker from '../../src/worker.js';
import { send, serve } from './browser.mjs';
import { buildPage, writeSite } from './assets.mjs';

const ROOT = new URL('../../', import.meta.url);
const read = (path) => readFileSync(new URL(path, ROOT), 'utf8');

export function fakeD1() {
  const db = new DatabaseSync(':memory:');
  for (const file of readdirSync(new URL('migrations/', ROOT)).filter((file) => file.endsWith('.sql')).sort()) {
    db.exec(read('migrations/' + file));
  }
  const prepare = (sql) => {
    let args = [];
    const st = {
      bind: (...a) => ((args = a), st),
      run: async () => ({ success: true, meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
      all: async () => ({ results: db.prepare(sql).all(...args) }),
      raw: async () => {
        const query = db.prepare(sql);
        query.setReturnArrays(true);
        return query.all(...args);
      },
      first: async () => db.prepare(sql).get(...args) ?? null,
      execute() {
        const query = db.prepare(sql);
        if (query.columns().length) return { success: true, results: query.all(...args) };
        return { success: true, results: [], meta: { changes: Number(query.run(...args).changes) } };
      },
    };
    return st;
  };
  const batch = async (statements) => {
    db.exec('BEGIN');
    try {
      const results = statements.map((statement) => statement.execute());
      db.exec('COMMIT');
      return results;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };
  return { prepare, batch, raw: db };
}

let testPage;
export function makeEnv(extra = {}, html) {
  return {
    DB: fakeD1(),
    ASSETS: {
      async fetch(req) {
        const { pathname } = new URL(req.url);
        if (/^\/og\/(print|hand|clubs|emoji)\.ttf$/.test(pathname)) return new Response(readFileSync(new URL('public' + pathname, ROOT)));
        if (pathname !== '/') return new Response('not found', { status: 404 });
        // Worker 単体のテストでは、最初に表紙を開くときだけ組み立てる。
        const page = html ?? (testPage ??= buildPage().html);
        return new Response(page, { headers: { 'content-type': 'text/html' } });
      },
    },
    ...extra,
  };
}

export const plays = (env) => env.DB.raw.prepare('SELECT * FROM plays ORDER BY id').all();

/** 本番と同じ振り分けで配る。並行するテスト同士で出力先を共有しない。 */
export async function startApp() {
  const root = mkdtempSync(join(tmpdir(), 'bukatsu-site-'));
  const env = makeEnv({}, writeSite(root));
  const site = await serve(root, async (req, res) => {
    const { pathname } = new URL(req.url, 'http://x');
    if (!(pathname === '/' || /^\/aruaru\/\d+(?:\/|$)/.test(pathname) || pathname.startsWith('/r/') || pathname.startsWith('/card/') || pathname.startsWith('/api/'))) return false;
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const request = new Request(`http://${req.headers.host}${req.url}`, {
      method: req.method,
      headers: Object.fromEntries(Object.entries(req.headers).filter(([k]) => !['connection', 'content-length'].includes(k))),
      body: req.method === 'GET' || req.method === 'HEAD' ? undefined : Buffer.concat(chunks),
    });
    const response = await worker.fetch(request, env, { waitUntil() {} });
    send(req, res, response.status, Object.fromEntries(response.headers), Buffer.from(await response.arrayBuffer()));
    return true;
  });
  return {
    origin: site.origin,
    env,
    async close() {
      await site.close();
      env.DB.raw.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
