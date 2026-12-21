// 記録と共有ページ。画面・質問・推論は public/ にあり、ブラウザだけで動く。
//
//   POST /api/plays   遊びの結果を記録する
//   GET  /api/model   みんなの回答の集計を返す (ブラウザが推論に混ぜる)
//   GET  /  /r/<符号>  画面の HTML に、共有用の見出しと画像の指定を入れて返す (符号は public/share.js。/r/<部活> も読む)
//   GET  /card/<符号>.png  その人の ○ × △ の並びを書きこんだ共有画像
//   10分ごと           plays を数え上げて snapshot に書く

import { CLUBS, QUESTIONS, OTHER_MAX } from '../public/data.js';
import { LIMITS } from '../public/engine.js';
import { readShare, unpackShare } from '../public/share.js';
import cardSprites from './card-sprites.json' with { type: 'json' };
import { composeCard, loadSprites } from './card.js';
import clubFonts from './club-fonts.json' with { type: 'json' };

const CLUB_IDS = new Set(CLUBS.map((c) => c.id));
const SHARE_SLUGS = [...CLUB_IDS, 'miss']; // 共有リンクが指せる結果
const QUESTION_IDS = new Set(QUESTIONS.map((q) => q.id));
const MAX_BODY = 4096;
const MAX_ANSWERS = LIMITS.maxQ + LIMITS.extraQ;
const SETTLE_MS = 120_000; // 外れたあとに正解が届くのを待つ時間。これより新しい記録は、次の回に数える
const BATCH = 2000;
const MAX_BATCHES = 10;
const TITLE = '中学の部活、当てます';
const DESCRIPTION = '質問に ○ × で答えるだけで、中学のときの部活を言い当てます';

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });

// ---- 記録 ----

/** 受け取った内容を検査し、保存する形にして返す。おかしければ null。 */
export function parsePlay(b) {
  if (!b || typeof b !== 'object') return null;
  if (typeof b.pid !== 'string' || !/^[0-9a-f]{32}$/.test(b.pid)) return null;
  if (typeof b.v !== 'string' || !/^[\w.-]{1,20}$/.test(b.v)) return null;

  if (!Array.isArray(b.answers) || b.answers.length < LIMITS.minQ || b.answers.length > MAX_ANSWERS) return null;
  const seen = new Set();
  for (const item of b.answers) {
    if (!Array.isArray(item) || item.length !== 2) return null;
    const [qid, a] = item;
    if (!QUESTION_IDS.has(qid) || seen.has(qid)) return null;
    if (a !== 1 && a !== 0 && a !== -1) return null;
    seen.add(qid);
  }

  if (!Array.isArray(b.guesses) || b.guesses.length < 1 || b.guesses.length > 2) return null;
  if (!b.guesses.every((g) => CLUB_IDS.has(g)) || new Set(b.guesses).size !== b.guesses.length) return null;
  const [g1, g2 = null] = b.guesses;

  const truth = b.truth ?? null;
  let other = null;
  if (b.hit === 1) {
    if (g2 !== null || truth !== g1) return null;
  } else if (b.hit === 2) {
    if (g2 === null || truth !== g2) return null;
  } else if (b.hit === 0) {
    if (g2 === null) return null;
    // 打ちこまれた名前。制御文字を除き、入力欄と同じ字数に切る
    const typed = typeof b.other === 'string' ? [...b.other.replace(/[\u0000-\u001f\u007f]/g, '').trim()].slice(0, OTHER_MAX).join('') : '';
    if (truth === 'other') {
      if (!typed) return null;
      other = typed;
    } else if (truth !== null) {
      if (!CLUB_IDS.has(truth) || truth === g1 || truth === g2) return null;
      // 収録していない名前を、近い部活として受けとったとき (物理部 → 科学部)。もとの名前も残す
      other = typed || null;
    }
  } else {
    return null;
  }

  return { pid: b.pid, v: b.v, answers: JSON.stringify(b.answers), n: b.answers.length, g1, g2, truth, other, hit: b.hit };
}

async function postPlay(request, env) {
  if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? '')) return json({ error: 'content-type' }, 415);
  const text = await request.text();
  if (text.length > MAX_BODY) return json({ error: 'too large' }, 413);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return json({ error: 'json' }, 400);
  }
  const play = parsePlay(body);
  if (!play) return json({ error: 'invalid' }, 400);

  // 同じ送り元からの連投を抑える。送り元のアドレスは、この判定にだけ使い、保存しない
  if (env.PLAYS_LIMIT) {
    const { success } = await env.PLAYS_LIMIT.limit({ key: request.headers.get('cf-connecting-ip') ?? 'unknown' });
    if (!success) return json({ error: 'slow down' }, 429);
  }

  // 同じ pid の2通目は、外れた記録に正解を足すときだけ受けつける
  await env.DB.prepare(
    `INSERT INTO plays (pid, v, answers, n, g1, g2, truth, truth_other, hit)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
     ON CONFLICT (pid) DO UPDATE SET truth = excluded.truth, truth_other = excluded.truth_other
     WHERE plays.hit = 0 AND plays.truth IS NULL AND excluded.hit = 0 AND excluded.truth IS NOT NULL`,
  )
    .bind(play.pid, play.v, play.answers, play.n, play.g1, play.g2, play.truth, play.other, play.hit)
    .run();
  return json({ ok: true });
}

// ---- 集計 ----

/**
 * n: 数えた遊びの数。hit1 / hit2 / miss: 1回目で的中、追試で的中、外れ。
 * clubs: { [部活id]: [正解がその部活だった回数, うち的中した回数] }
 * cells: { [質問id]: { [部活id]: [はい, いいえ] } }  正解が分かった遊びだけを数える
 */
export const emptyTally = () => ({ n: 0, hit1: 0, hit2: 0, miss: 0, clubs: {}, cells: {} });

export function addToTally(tally, row) {
  tally.n++;
  if (row.hit === 1) tally.hit1++;
  else if (row.hit === 2) tally.hit2++;
  else tally.miss++;
  if (!CLUB_IDS.has(row.truth)) return;
  const club = (tally.clubs[row.truth] ??= [0, 0]);
  club[0]++;
  if (row.hit > 0) club[1]++;
  let answers;
  try {
    answers = JSON.parse(row.answers);
  } catch {
    return;
  }
  for (const [qid, a] of answers) {
    if (a !== 1 && a !== 0) continue; // 「わからない」は数えない
    if (!QUESTION_IDS.has(qid)) continue; // 消した質問の記録は捨てる
    const cell = ((tally.cells[qid] ??= {})[row.truth] ??= [0, 0]);
    cell[a === 1 ? 0 : 1]++;
  }
}

/** まだ数えていない plays を snapshot に足す。数えた件数を返す。 */
export async function aggregate(env, now = Date.now()) {
  const snap = await env.DB.prepare('SELECT last_play_id, body FROM snapshot WHERE id = 1').first();
  if (!snap) return 0;
  let tally = emptyTally();
  try {
    if (snap.body) tally = { ...tally, ...JSON.parse(snap.body) };
  } catch {
    // 壊れていたら数え直す
    snap.last_play_id = 0;
  }
  const before = new Date(now - SETTLE_MS).toISOString();
  let last = snap.last_play_id;
  let added = 0;
  for (let i = 0; i < MAX_BATCHES; i++) {
    const { results } = await env.DB.prepare('SELECT id, answers, truth, hit FROM plays WHERE id > ?1 AND created_at < ?2 ORDER BY id LIMIT ?3')
      .bind(last, before, BATCH)
      .all();
    for (const row of results) addToTally(tally, row);
    added += results.length;
    if (results.length) last = results[results.length - 1].id;
    if (results.length < BATCH) break;
  }
  if (!added) return 0;
  tally.at = new Date(now).toISOString();
  // ほかの実行と重なっても二重に数えないよう、読んだときの位置のままなら書く
  await env.DB.prepare('UPDATE snapshot SET last_play_id = ?1, updated_at = ?2, body = ?3 WHERE id = 1 AND last_play_id = ?4')
    .bind(last, tally.at, JSON.stringify(tally), snap.last_play_id)
    .run();
  return added;
}

async function getModel(request, env, ctx) {
  const cache = globalThis.caches?.default;
  const key = new Request(new URL('/api/model', request.url).href);
  const cached = await cache?.match(key);
  if (cached) return cached;
  const row = await env.DB.prepare('SELECT body FROM snapshot WHERE id = 1').first();
  const res = new Response(row?.body || JSON.stringify(emptyTally()), {
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=300' },
  });
  if (cache) ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

// ---- 共有ページ ----

const esc = (s) => s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);

/** token は答えの並びまで入った符号 (あれば、その並びを書きこんだ画像を指す)。 */
export function ogTags(origin, slug, token = '') {
  const club = CLUBS.find((c) => c.id === slug);
  const miss = slug === 'miss';
  const title = club ? `${club.name}と当てられました | ${TITLE}` : miss ? `当てられませんでした | ${TITLE}` : TITLE;
  const image = token ? `${origin}/card/${token}.png` : `${origin}/og/${club ? club.id : miss ? 'miss' : 'default'}.png`;
  const url = club || miss ? `${origin}/r/${token || slug}` : `${origin}/`;
  return [
    '<meta property="og:type" content="website">',
    '<meta property="og:locale" content="ja_JP">',
    `<meta property="og:site_name" content="${esc(TITLE)}">`,
    `<meta property="og:title" content="${esc(title)}">`,
    `<meta property="og:description" content="${esc(DESCRIPTION)}">`,
    `<meta property="og:url" content="${esc(url)}">`,
    `<meta property="og:image" content="${esc(image)}">`,
    '<meta property="og:image:width" content="1200">',
    '<meta property="og:image:height" content="630">',
    '<meta name="twitter:card" content="summary_large_image">',
    `<link rel="canonical" href="${esc(origin)}/">`,
  ].join('\n');
}

// 和暦の初期化は端末で重いので、日本の今日を表紙に印刷しておく。
const calendar = new Intl.DateTimeFormat('ja-JP-u-ca-japanese', { dateStyle: 'long', timeZone: 'UTC' });

async function inlineHash(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return 'sha256-' + btoa(String.fromCharCode(...new Uint8Array(digest)));
}

let sprites;

/** 答えの並びを書きこんだ共有画像。上の部分は作りおきで、下の帯だけをここで描く (src/card.js)。 */
async function card(request, env, ctx, slug, marks) {
  const cache = globalThis.caches?.default;
  const key = new Request(new URL(request.url).href);
  const cached = await cache?.match(key);
  if (cached) return cached;
  const top = await env.ASSETS.fetch(new Request(new URL(`/og/${slug}.top`, request.url).href));
  if (!top.ok) return new Response('not found', { status: 404 });
  sprites ??= loadSprites(cardSprites);
  const png = await composeCard(new Uint8Array(await top.arrayBuffer()), marks, sprites);
  const res = new Response(png, {
    headers: {
      'content-type': 'image/png',
      // 同じ URL からは、いつも同じ画像ができる
      'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
    },
  });
  if (cache) ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

async function page(env, url, slug, token) {
  const res = await env.ASSETS.fetch(new Request(new URL('/', url).href));
  if (!res.ok) return res;
  // 共有リンクだけに赤ペンの1行を同梱する。URL の文字列は CSS に入れず、ハッシュも差しこみ後に作る。
  let template = await res.text();
  const club = CLUBS.find((c) => c.id === slug);
  if (club || slug === 'miss') {
    const font = club ? clubFonts.clubs[club.name] : clubFonts.miss;
    const chars = clubFonts.chars + (club?.name ?? '');
    const range = [...new Set(chars)].map((ch) => 'U+' + ch.codePointAt(0).toString(16)).join(',');
    const face = `@font-face{font-family:"Zen Kurenaido";font-weight:400;font-display:block;src:url(data:font/woff2;base64,${font});unicode-range:${range}}`;
    template = template.replace('</style>', face + '</style>');
  }
  const [style, script] = await Promise.all([
    inlineHash(template.match(/<style>([\s\S]*?)<\/style>/)[1]),
    inlineHash(template.match(/<script>([\s\S]*?)<\/script>/)[1]),
  ]);
  const japan = new Date(Date.now() + 9 * 60 * 60 * 1000);
  const day = japan.toISOString().slice(0, 10);
  const html = template
    .replace(/<!--og-->[\s\S]*?<!--\/og-->/, ogTags(url.origin, slug, token))
    .replace('id="date"></time>', `id="date" datetime="${day}">${calendar.format(japan)}</time>`);
  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      // no-transform: 配信の途中で HTML に解析用のタグを足されないようにする
      'cache-control': 'public, max-age=300, no-transform',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'strict-origin-when-cross-origin',
      'content-security-policy': `default-src 'self'; style-src 'self' '${style}'; script-src 'self' '${script}'; font-src 'self' data:; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
    },
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const { pathname } = url;
    const read = request.method === 'GET' || request.method === 'HEAD';
    if (pathname === '/api/plays') return request.method === 'POST' ? postPlay(request, env) : json({ error: 'method' }, 405, { allow: 'POST' });
    if (pathname === '/api/model') return read ? getModel(request, env, ctx) : json({ error: 'method' }, 405, { allow: 'GET' });
    if (pathname.startsWith('/api/')) return json({ error: 'not found' }, 404);
    if (read && pathname === '/') return page(env, url, '');
    const shared = read && pathname.match(/^\/r\/([0-9A-Za-z]+)\/?$/);
    if (shared) {
      // 読めない符号や知らない名前は、ふつうの見出しで返す
      const share = readShare(shared[1], SHARE_SLUGS);
      return page(env, url, share?.slug ?? '', share?.marks ? shared[1] : '');
    }
    const image = read && pathname.match(/^\/card\/([0-9A-Za-z]+)\.png$/);
    const drawn = image && unpackShare(image[1], SHARE_SLUGS);
    if (drawn) return card(request, env, ctx, drawn.slug, drawn.marks);
    if (pathname.startsWith('/card/')) return new Response('not found', { status: 404 });
    return env.ASSETS.fetch(request);
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(aggregate(env));
  },
};
