// あるあるは、当たった回に1件だけ投稿できる。部活名はクライアントから受け取らない。
import { clubById, matchingIds, promotedIds } from './learned.js';
import postStyles from '#post-styles';
import { composePostCard } from './card.js';
import { fold } from '../public/names.js';
import { CARD, contentPolicy, escapeHtml, pageTags, postHeading, preloadScript, privacyHtml, TITLE } from './metadata.js';

const respond = (body, status = 200) => Response.json(body, {
  status, headers: { 'cache-control': 'no-store', 'x-robots-tag': 'noindex' },
});
const error = (code, status = 400) => respond({ error: code }, status);
const identifier = (v) => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
const PAGE_SIZE = 12;
const postScript = '/aruaru/app.js';

function normalize(text) {
  if (typeof text !== 'string' || text.length > 300) return null;
  const body = text.normalize('NFKC').replace(/\s+/gu, ' ').trim();
  const length = [...body].length;
  if (length < 5 || length > 100 || !/[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]/u.test(body)) return null;
  if (/[<>@\p{Cc}\p{Cf}]|https?:|www\.|[a-z0-9-]+\.[a-z]{2,}|(?:\d[ .ー()-]*){7}|(.)\1{6}/iu.test(body)) return null;
  if (/学校名|中学校|高等学校|[都道府県市区町村私国]立.{1,12}中|住所|電話番号|連絡先|アカウント名|死ネ|殺ス|自殺シロ|セツクス|チンコ|マンコ|出会イ系|副業|稼ゲマス/.test(fold(body))) return null;
  return body;
}

async function actorFor(device) {
  // 端末で初めて投稿・反応するときに作る乱数。公開データにもアクセス解析にも含めない。
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(device));
  return btoa(String.fromCharCode(...new Uint8Array(hash)));
}

const columns = `a.id, a.body AS text, a.author = ?1 AS mine, a.likes,
  EXISTS (SELECT 1 FROM reactions WHERE post_id = a.id AND actor = ?1 AND kind = 'like') AS liked`;
const item = ({ id, text, mine, likes, liked }) => ({ id, text, mine: !!mine, likes, liked: !!liked });

async function list(db, play, actor, { offset = 0, limit = PAGE_SIZE }) {
  if (!Number.isSafeInteger(offset) || offset < 0) return error('invalid');
  if (!Number.isInteger(limit) || limit < 1 || limit > PAGE_SIZE) return error('invalid');
  const ids = matchingIds(play.truth, play.active);
  // 旧IDがあるときも、部活ごとの索引を順位順にマージする。IN では全件を並べ直してしまう。
  const ranked = ids.map((_, i) => `SELECT ${columns} FROM aruaru a WHERE a.club = ?${i + 2} AND a.hidden = 0`);
  const { results } = await db.prepare(`${ranked.join(' UNION ALL ')} ORDER BY likes DESC, id DESC LIMIT ? OFFSET ?`)
    .bind(actor, ...ids, limit + 1, offset).all();
  return respond({ items: results.slice(0, limit).map(item), more: results.length > limit, submitted: !!play.submitted });
}

async function submit(db, play, actor, text) {
  const body = normalize(text);
  if (!body) return error('text');
  const [saved, result] = await db.batch([
    db.prepare('INSERT OR IGNORE INTO aruaru (play_id, club, author, body) VALUES (?1, ?2, ?3, ?4)')
      .bind(play.id, play.truth, actor, body),
    db.prepare(`SELECT ${columns} FROM aruaru a WHERE play_id = ?2 AND hidden = 0`).bind(actor, play.id),
  ]);
  const own = result.results[0];
  if (!own || !own.mine || own.text !== body) return error('duplicate', 409);
  return respond({ item: item(own), created: !!saved.meta.changes });
}

async function reaction(db, { action, postId, liked }, actor) {
  if (!Number.isSafeInteger(postId) || postId < 1) return error('invalid');
  const read = () => db.prepare(`SELECT a.club, ${columns} FROM aruaru a WHERE id = ?2 AND hidden = 0`).bind(actor, postId);
  if (action === 'item') {
    const post = await read().first();
    if (!post || !await clubById(db, post.club)) return error('missing', 404);
    return respond({ item: item(post) });
  }
  const row = await db.prepare('SELECT author, club FROM aruaru WHERE id = ?1 AND hidden = 0').bind(postId).first();
  if (!row || !await clubById(db, row.club)) return error('missing', 404);
  if (action === 'delete') {
    if (row.author !== actor) return error('forbidden', 403);
    await db.prepare('DELETE FROM aruaru WHERE id = ?1 AND author = ?2').bind(postId, actor).run();
    return respond({ ok: true });
  }
  if (typeof liked !== 'boolean') return error('invalid');
  const sql = liked ? "INSERT OR IGNORE INTO reactions (post_id, actor, kind) VALUES (?1, ?2, 'like')"
    : "DELETE FROM reactions WHERE post_id = ?1 AND actor = ?2 AND kind = 'like'";
  const [, result] = await db.batch([db.prepare(sql).bind(postId, actor), read()]);
  if (!result.results.length) return error('missing', 404);
  return respond({ item: item(result.results[0]) });
}

export async function aruaru(request, env) {
  if (request.method !== 'POST') return error('method', 405);
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) return error('origin', 403);
  if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? '')) return error('content-type', 415);
  const raw = await request.text();
  if (raw.length > 1024) return error('too large', 413);
  let body;
  try { body = JSON.parse(raw); } catch { return error('json'); }
  const action = body?.action;
  if (!['list', 'post', 'item', 'like', 'delete'].includes(action)) return error('invalid');
  const read = action === 'list' || action === 'item';
  if (!read && !identifier(body.device)) return error('invalid');
  if (env.PLAYS_LIMIT) {
    const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
    const { success } = await env.PLAYS_LIMIT.limit({ key: `aruaru-${read ? 'read' : 'write'}-${ip}` });
    if (!success) return error('limit', 429);
  }
  const actor = identifier(body.device) ? await actorFor(body.device) : '';
  if (action === 'list' || action === 'post') {
    if (!identifier(body.pid)) return error('invalid');
    // 旧IDを持つ部活の一覧だけ、別名の照合に必要な公開中の部名を同じ往復で受け取る。
    const play = action === 'list'
      ? await env.DB.prepare(`SELECT id, truth, EXISTS (SELECT 1 FROM aruaru WHERE play_id = plays.id) AS submitted,
          CASE WHEN truth GLOB 'u[0-9]*' OR truth IN (SELECT value FROM json_each(?2))
            THEN (SELECT json_group_object('u' || id, name) FROM community_clubs WHERE enabled = 1) END AS active
          FROM plays WHERE pid = ?1 AND hit IN (1, 2)`).bind(body.pid, promotedIds).first()
      : await env.DB.prepare('SELECT id, truth FROM plays WHERE pid = ?1 AND hit IN (1, 2)').bind(body.pid).first();
    if (play?.active) play.active = JSON.parse(play.active);
    const club = play && await clubById(env.DB, play.truth, play.active);
    if (!club) return error('forbidden', 403);
    play.truth = club.id;
    return action === 'list' ? list(env.DB, play, actor, body) : submit(env.DB, play, actor, body.text);
  }
  return reaction(env.DB, body, actor);
}

/** 投稿と画像で同じ公開条件を確認する。削除・非公開をすぐ反映するため、どちらも保存しない。 */
export async function aruaruPage(env, url, { id, image, head }) {
  const row = await env.DB.prepare('SELECT club, body AS text FROM aruaru WHERE id = ?1 AND hidden = 0').bind(id).first();
  const club = row && await clubById(env.DB, row.club);
  const headers = { 'cache-control': 'no-store, no-transform', 'x-robots-tag': 'noindex', 'referrer-policy': 'strict-origin-when-cross-origin' };
  if (!club) return new Response('この投稿は公開されていません', { status: 404, headers });
  const heading = postHeading(club.name);
  if (image) {
    const png = head ? null : await composePostCard(env, url, heading, row.text, club.near ? null : club.id);
    return new Response(png, { headers: { ...headers, 'content-type': 'image/png', 'x-content-type-options': 'nosniff' } });
  }
  const permalink = url.origin + '/aruaru/' + id;
  const style = club.near ? postStyles.other : postStyles.initial;
  const tags = pageTags({
    title: heading + ' | ' + TITLE, description: row.text, url: permalink,
    image: permalink + '/og.png?v=' + CARD.version, alt: heading + '。' + row.text, canonical: null,
  });
  const html = `<!doctype html><html lang="ja"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
${tags}
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<style>${style.css}</style>
<script type="module" src="${postScript}"></script></head><body>
<main class="post-page">
  <a class="home" href="/">${TITLE}</a>
  <h1>${escapeHtml(heading)}</h1>
  <section id="thread" data-post="${id}"><p>${escapeHtml(row.text)}</p></section>
  <a class="btn btn-primary" href="/#play">部活を当ててもらう</a>
  ${privacyHtml}
</main></body></html>`;
  return new Response(html, { headers: {
    ...headers,
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': contentPolicy(style.hash),
    link: preloadScript(postScript),
  } });
}
