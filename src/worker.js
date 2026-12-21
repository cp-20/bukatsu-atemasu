// 記録と共有ページ。画面・質問・推論は public/ にあり、ブラウザだけで動く。
//
//   POST /api/plays   遊びの結果を記録する
//   GET  /api/model   みんなの回答の集計を返す (ブラウザが推論に混ぜる)
//   GET  /  /r/<符号>  画面の HTML に、共有用の見出しと画像の指定を入れて返す (符号は public/share.js)
//   GET  /card/<符号>.png  その人の ○ × △ の並びを書きこんだ共有画像
//   GET  /aruaru/<番号> と /aruaru/<番号>/og.png  公開中のあるあると共有画像
//   10分ごと           plays を数え上げて snapshot に書く

import catalog from '#catalog';
import { LIMITS } from '../public/engine.js';
import { communityFromToken, shareNote, unpackShare } from '../public/share.js';
import { composeCard } from './card.js';
import { cardUrl, contentPolicy, escapeHtml, ogTags, preloadScript } from './metadata.js';
import { additions, aggregationInputs, candidateFor, clubById, communityId, currentId, formerIds, promotedId, suggestedName } from './learned.js';
import { aruaru, aruaruPage } from './community.js';
import clubFonts from './club-fonts.json' with { type: 'json' };

const { CLUBS, OTHER_MAX } = catalog;
const CLUB_IDS = new Set([...CLUBS.map((c) => c.id), ...additions.keys()]);
const validId = (id) => CLUB_IDS.has(id) || communityId(id);
const SHARE_SLUGS = [...CLUB_IDS, ...formerIds.keys(), 'miss']; // 共有リンクが指せる結果
const QUESTION_IDS = new Set(catalog.questionIds);
const MAX_BODY = 4096;
const MAX_ANSWERS = LIMITS.maxQ + LIMITS.extraQ;
const SETTLE_MS = 120_000; // 外れたあとに正解が届くのを待つ時間。これより新しい記録は、次の回に数える
const BATCH = 2000;
const MAX_BATCHES = 10;
const TALLY_VERSION = 4; // 集計方法や名前の対応を変更したら上げ、保存済みの回答を読み直す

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
  const guesses = b.guesses.map(currentId);
  if (!guesses.every(validId) || new Set(guesses).size !== guesses.length) return null;
  const [g1, g2 = null] = guesses;

  const truth = currentId(b.truth) ?? null;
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
      if (!validId(truth) || truth === g1 || truth === g2) return null;
      // 収録していない名前を、近い部活として受けとったとき (物理部 → 科学部)。もとの名前も残す
      other = typed || null;
    }
  } else {
    return null;
  }

  const proposal = b.propose === true && truth === 'other' && [...b.other].length <= OTHER_MAX
    && b.answers.filter(([, a]) => a !== -1).length >= LIMITS.minQ ? suggestedName(b.other) : null;
  return { pid: b.pid, v: b.v, answers: JSON.stringify(b.answers), n: b.answers.length, g1, g2, truth, other, hit: b.hit, proposal };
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
  const ids = [...new Set([play.g1, play.g2, play.truth].filter(communityId))];
  if (ids.length) {
    // 的中したときは予想と正解に同じIDが入る。
    const active = await env.DB.prepare(`SELECT count(*) AS n FROM community_clubs
      WHERE enabled = 1 AND id IN (${ids.map(() => '?').join(',')})`)
      .bind(...ids.map((id) => Number(id.slice(1)))).first();
    if (active.n !== ids.length) return json({ error: 'invalid' }, 400);
  }

  // 正解を教わった外れだけが同じ pid の記録を更新できる。通常の記録では更新処理を準備しない。
  // 集計済みの回を訂正したときは、正解を保存するのと同時に訂正番号を割り当てる。
  const conflict = play.hit === 0 && play.truth !== null
    ? `UPDATE SET truth = excluded.truth, truth_other = excluded.truth_other, suggested_name = excluded.suggested_name,
         correction_id = CASE WHEN plays.id <= (SELECT last_play_id FROM snapshot WHERE id = 1)
           THEN (SELECT COALESCE(MAX(correction_id), 0) + 1 FROM plays WHERE correction_id IS NOT NULL) END
       WHERE plays.hit = 0 AND plays.truth IS NULL
         AND plays.g1 = excluded.g1 AND plays.g2 = excluded.g2 AND plays.answers = excluded.answers`
    : 'NOTHING';
  await env.DB.prepare(
    `INSERT INTO plays (pid, v, answers, n, g1, g2, truth, truth_other, hit, suggested_name)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
     ON CONFLICT (pid) DO ${conflict}`,
  )
    .bind(play.pid, play.v, play.answers, play.n, play.g1, play.g2, play.truth, play.other, play.hit, play.proposal)
    .run();
  return json({ ok: true });
}

// ---- 集計 ----

/**
 * n: 数えた遊びの数。hit1 / hit2 / miss: 1回目で的中、追試で的中、外れ。
 * clubs: { [部活id]: [正解がその部活だった回数, うち的中した回数] }
 * cells: { [質問id]: { [部活id]: [はい, いいえ] } }  正解が分かった遊びだけを数える
 * responses: { [質問id]: [○か×, △] }  正解が分からなかった回も含む
 * mistakes: { [予想した部活id]: { [正解の部活id]: 取り違えた回数 } }
 */
export const emptyTally = () => ({ n: 0, hit1: 0, hit2: 0, miss: 0, clubs: {}, cells: {}, responses: {}, mistakes: {} });

function recordedAnswers(row) {
  try {
    // 消した質問と、記録の壊れた回答は学習に混ぜない。
    return JSON.parse(row.answers).filter(([qid, a]) => QUESTION_IDS.has(qid) && (a === 1 || a === 0 || a === -1));
  } catch {
    return [];
  }
}

export function addToTally(tally, row, community = new Map()) {
  tally.n++;
  if (row.hit === 1) tally.hit1++;
  else if (row.hit === 2) tally.hit2++;
  else tally.miss++;
  const answers = recordedAnswers(row);
  for (const [qid, a] of answers) {
    const responses = (tally.responses[qid] ??= [0, 0]);
    responses[a === -1 ? 1 : 0]++;
  }
  if (row.truth) learnTruth(tally, row, community, answers);
}

// 正解だけが遅れて届いたときは、プレイ回数や質問の答えやすさを数え直さない。
function learnTruth(tally, row, community, answers) {
  // 古い記録には、入力された部活と近い部活が両方入っている。1回の遊びは片方にだけ数える。
  const approved = community.get(row.suggested_name) ?? community.get(row.truth);
  const added = approved ?? (row.truth_other ? candidateFor(row.truth_other) : null) ?? additions.get(row.truth);
  const id = added?.id ?? (row.truth_other ? promotedId(row.truth_other) : null) ?? currentId(row.truth);
  if (!CLUB_IDS.has(id) && !approved) return;
  if (added?.near && !tally.clubs[id]) (tally.additions ??= []).push(added);
  const club = (tally.clubs[id] ??= [0, 0]);
  club[0]++;
  if (row.hit > 0) club[1]++;
  for (const raw of [row.g1, row.g2]) {
    const guess = community.get(raw)?.id ?? currentId(raw);
    if (guess === id || (!CLUB_IDS.has(guess) && !community.has(guess))) continue;
    const wrong = (tally.mistakes[guess] ??= {});
    wrong[id] = (wrong[id] ?? 0) + 1;
  }
  for (const [qid, a] of answers) {
    if (a === -1) continue;
    const cell = ((tally.cells[qid] ??= {})[id] ??= [0, 0]);
    cell[a === 1 ? 0 : 1]++;
  }
}

function readSnapshot(body) {
  try {
    return body ? JSON.parse(body) : null;
  } catch {
    return null;
  }
}

/** 新しい遊びと、集計後に届いた訂正を snapshot に足す。処理した件数を返す。 */
export async function aggregate(env, now = Date.now()) {
  const before = new Date(now - SETTLE_MS).toISOString();
  const { snap, community } = await aggregationInputs(env.DB, before);
  if (!snap) return 0;
  const previous = snap.last_play_id && readSnapshot(snap.body);
  const registry = [...community.keys()].filter(communityId).join(',');
  const resume = previous?.version === TALLY_VERSION && previous.registry === registry;
  if (!snap.pending && !snap.corrections && (resume || !snap.last_play_id)) return 0;
  const tally = resume ? previous : { ...emptyTally(), version: TALLY_VERSION, registry };
  const start = resume ? snap.last_play_id : 0;
  let last = start;
  let corrected = snap.last_correction_id;
  let added = 0;
  let unanswered = 0;
  // 途中から続けるときだけ、すでに数えた範囲に届いた正解を別に読む。
  // 先頭から集計し直すときは、各回の最新の正解を読むので訂正分も処理済みになる。
  if (resume && snap.corrections) {
    const corrections = await env.DB.prepare(
      'SELECT correction_id, answers, g1, g2, truth, truth_other, suggested_name, hit FROM plays WHERE correction_id > ?1 ORDER BY correction_id LIMIT ?2',
    ).bind(corrected, BATCH).raw();
    for (const [id, answers, g1, g2, truth, truth_other, suggested_name, hit] of corrections) {
      const row = { answers, g1, g2, truth, truth_other, suggested_name, hit };
      learnTruth(tally, row, community, recordedAnswers(row));
      corrected = id;
    }
    added += corrections.length;
  }
  for (let i = 0; (!resume || snap.pending) && i < MAX_BATCHES; i++) {
    // D1に全行を列名つきのオブジェクトに変換させず、集計する行だけを順に取り出す。
    const rows = await env.DB.prepare('SELECT id, answers, g1, g2, truth, truth_other, suggested_name, hit FROM plays WHERE id > ?1 AND created_at < ?2 ORDER BY id LIMIT ?3')
      .bind(last, before, BATCH)
      .raw();
    for (const [id, answers, g1, g2, truth, truth_other, suggested_name, hit] of rows) {
      if (truth === null) unanswered++;
      addToTally(tally, { answers, g1, g2, truth, truth_other, suggested_name, hit }, community);
      last = id;
    }
    added += rows.length;
    if (rows.length < BATCH) break;
  }
  if (!added) return 0;
  tally.at = new Date(now).toISOString();
  // 位置が同じでも、今回読み取った外れに正解が届いていることがある。
  // 正解は未入力から確定にしか変わらない。保存と同時に今回の範囲だけ未入力数を照合し、
  // 途中で減っていたら、位置を進めず次の集計で読み直す。
  const saved = await env.DB.prepare(
    `UPDATE snapshot SET last_play_id = ?1, updated_at = ?2, body = ?3,
       last_correction_id = COALESCE(?8, (SELECT MAX(correction_id) FROM plays WHERE correction_id IS NOT NULL), 0)
     WHERE id = 1 AND last_play_id = ?4 AND last_correction_id = ?9 AND (?5 = 0 OR ?5 = (
       SELECT COUNT(*) FROM plays WHERE id > ?6 AND id <= ?1 AND truth IS NULL AND created_at < ?7
     ))`,
  )
    .bind(last, tally.at, JSON.stringify(tally), snap.last_play_id, unanswered, start, before,
      resume ? corrected : null, snap.last_correction_id)
    .run();
  return saved.meta.changes ? added : 0;
}

async function getModel(request, env, ctx) {
  const cache = globalThis.caches?.default;
  const key = new Request(new URL('/api/model?v=' + TALLY_VERSION, request.url).href);
  const cached = await cache?.match(key);
  if (cached) return cached;
  // 現行版の正常な JSON は、数万個の集計セルを Worker でもう一度展開せずそのまま返す。
  const row = await env.DB.prepare(`SELECT body, CASE WHEN json_valid(body) THEN json_extract(body, '$.version') END AS version
    FROM snapshot WHERE id = 1`).first();
  let body = row?.body;
  if (row?.version !== TALLY_VERSION) {
    const snapshot = readSnapshot(body);
    // 再集計前に新旧の候補が二重に出ないよう、旧版からは全体の成績だけ受け取る。
    if (!snapshot) body = JSON.stringify(emptyTally());
    else if (snapshot.version != null && snapshot.version !== TALLY_VERSION) {
      const { n, hit1, hit2, miss } = snapshot;
      body = JSON.stringify({ ...emptyTally(), n, hit1, hit2, miss });
    }
  }
  const res = new Response(body, {
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=300', 'x-robots-tag': 'noindex' },
  });
  if (cache) ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

// ---- 共有ページ ----

async function inlineHash(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return 'sha256-' + btoa(String.fromCharCode(...new Uint8Array(digest)));
}

const cardHeaders = {
  'content-type': 'image/png',
  'cache-control': 'public, max-age=31536000, immutable',
  'x-robots-tag': 'noindex',
  'x-content-type-options': 'nosniff',
};

async function card(url, env, ctx, { token, club, marks }, head) {
  if (head) return new Response(null, { headers: cardHeaders });
  const cache = globalThis.caches?.default;
  const key = new Request(cardUrl(url.origin, token));
  const cached = await cache?.match(key);
  if (cached) return cached;
  const preset = club?.near ? null : club?.id ?? 'miss';
  const png = await composeCard(env, url, club?.name, marks, preset);
  const res = new Response(png, { headers: cardHeaders });
  if (cache) ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

// 配信先ごとに共通の原稿だけを保つ。別リクエストのストリームや処理中のPromiseは共有しない。
const templates = new WeakMap();

async function page(env, url, share) {
  let base = templates.get(env.ASSETS);
  if (!base) {
    const res = await env.ASSETS.fetch(new Request(new URL('/', url).href));
    if (!res.ok) return res;
    const source = await res.text();
    const [head, tail] = source.split(/<!--og-->[\s\S]*?<!--\/og-->/);
    const css = tail.match(/<style>([\s\S]*?)<\/style>/)[1];
    const [style, script] = await Promise.all([inlineHash(css), inlineHash(tail.match(/<script>([\s\S]*?)<\/script>/)[1])]);
    const app = tail.match(/<script type="module" src="(\/app\.js\?v=[a-f0-9]+)"/)[1];
    base = { head, tail, css, script, link: preloadScript(app), policy: contentPolicy(style, script), faces: new Map() };
    templates.set(env.ASSETS, base);
  }
  let { tail, policy } = base;
  if (share) {
    const { club, marks } = share;
    // CSS と CSP は同じ書体なら共通。辞書外の名前・回答・URL は保存しない。
    const name = club && !club.near ? club.name : '';
    let face = base.faces.get(name);
    if (!face) {
      const font = clubFonts.clubs[name] ?? clubFonts.miss;
      const range = [...new Set(clubFonts.chars + name)].map((ch) => 'U+' + ch.codePointAt(0).toString(16)).join(',');
      const rule = `@font-face{font-family:"Zen Kurenaido";font-weight:400;font-display:block;src:url(data:font/woff2;base64,${font});unicode-range:${range}}`;
      face = { rule, policy: contentPolicy(await inlineHash(base.css + rule), base.script) };
      base.faces.set(name, face);
    }
    policy = face.policy;
    const note = shareNote(club?.name, marks.length).split(/(?<=[、。])/)
      .map((phrase) => `<span class="ph">${escapeHtml(phrase)}</span>`).join('');
    tail = tail.replace('</style>', face.rule + '</style>')
      .replace('id="from" hidden></p>', `id="from" data-marks="${marks}">${note}</p>`)
      .replace('>はじめる</button>', '>私のも当てて</button>');
  }
  let html;
  if (share === undefined) {
    // ホストごとに異なる絶対URLを混ぜない。直近の表紙1つだけをUTF-8で持つ。
    if (base.home?.origin !== url.origin) {
      base.home = { origin: url.origin, bytes: new TextEncoder().encode(base.head + ogTags(url.origin) + tail) };
    }
    html = base.home.bytes;
  } else {
    html = base.head + ogTags(url.origin, share) + tail;
  }
  return new Response(html, {
    status: share === null ? 404 : 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      // no-transform: 配信の途中で HTML に解析用のタグを足されないようにする
      'cache-control': 'public, max-age=300, no-transform',
      link: base.link,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'strict-origin-when-cross-origin',
      'content-security-policy': policy,
    },
  });
}

/** 共有ページと画像で同じ部活・回答を使う。公開を止めた部活はキャッシュも返さない。 */
async function readResult(token, env) {
  const id = communityFromToken(token);
  const decoded = unpackShare(token, id ? [id] : SHARE_SLUGS);
  if (!decoded) return null;
  const { slug, marks } = decoded;
  const club = await clubById(env.DB, slug);
  if (!club && slug !== 'miss') return null;
  return { token, marks, club };
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const { pathname } = url;
    const read = request.method === 'GET' || request.method === 'HEAD';
    if (pathname === '/api/plays') return request.method === 'POST' ? postPlay(request, env) : json({ error: 'method' }, 405, { allow: 'POST' });
    if (pathname === '/api/aruaru') return aruaru(request, env);
    const entry = read && pathname.match(/^\/aruaru\/([1-9]\d{0,12})(?:\/(og\.png)?)?$/);
    if (entry) return aruaruPage(env, url, {
      id: Number(entry[1]), image: Boolean(entry[2]), head: request.method === 'HEAD',
    });
    if (pathname === '/api/model') return read ? getModel(request, env, ctx) : json({ error: 'method' }, 405, { allow: 'GET' });
    if (pathname.startsWith('/api/')) return json({ error: 'not found' }, 404);
    if (read && pathname === '/') return page(env, url);
    const shared = read && pathname.match(/^\/r\/([0-9A-Za-z]+)\/?$/);
    if (shared) return page(env, url, await readResult(shared[1], env));
    const image = read && pathname.match(/^\/card\/([0-9A-Za-z]+)\.png$/);
    const drawn = image && await readResult(image[1], env);
    if (drawn) return card(url, env, ctx, drawn, request.method === 'HEAD');
    if (pathname.startsWith('/card/')) return new Response('not found', { status: 404 });
    return env.ASSETS.fetch(request);
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(aggregate(env));
  },
};
