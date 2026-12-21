// 初期候補に移した部活、辞書にある別名と、投稿から採用した部活の照合。
import catalog from '#catalog';
import { activityKey, makeFinder, proposalName } from '../public/names.js';

const initial = new Map(catalog.CLUBS.map((club) => [club.id, club]));
const find = makeFinder(catalog.CLUBS, catalog.NEAR);
export const formerIds = new Map(catalog.formerIds);
const renamed = new Map(catalog.renamed);
export const additions = new Map(catalog.additions.map((club) => [club.id, club]));
const byName = new Map(catalog.byName.map(([key, id]) => [key, additions.get(id)]));
const aliases = new Map();
for (const [old, id] of formerIds) {
  if (!aliases.has(id)) aliases.set(id, [id]);
  aliases.get(id).push(old);
}
export const currentId = (id) => formerIds.get(id) ?? id;
export const promotedId = (input) => renamed.get(activityKey(input));

// 先に投稿から採用された別名も、初期候補に移ったら同じ部の一覧に出す。
export const promotedIds = JSON.stringify([...aliases.keys(), ...formerIds.keys()]);
export function matchingIds(id, active) {
  const former = aliases.get(id);
  if (!former) return [id];
  const ids = [...former];
  for (const [key, name] of Object.entries(active)) {
    if (promotedId(name) === id) ids.push(key);
  }
  return ids;
}

export function candidateFor(input) {
  return byName.get(activityKey(input));
}

export const activityKeys = () => [...byName.keys()];

export function suggestedName(input) {
  const name = proposalName(input);
  if (!name || candidateFor(name) || find(name, true)) return null;
  return name;
}

export const communityId = (id) => typeof id === 'string' && /^u[1-9]\d{0,9}$/.test(id);
const definition = ({ id, name }) => initial.get(promotedId(name)) ?? { id: 'u' + id, name, near: [] };

export async function clubById(db, id, active) {
  if (!communityId(id)) return additions.get(id) ?? initial.get(currentId(id));
  if (active) return active[id] && definition({ id: id.slice(1), name: active[id] });
  const row = await db.prepare('SELECT id, name FROM community_clubs WHERE id = ?1 AND enabled = 1')
    .bind(Number(id.slice(1))).first();
  return row && definition(row);
}

/** 未採用の提案はスナップショットにもAPIにも出さない。停止した名前を自動で復活させない。 */
export async function aggregationInputs(db, before) {
  // 集計位置と公開中の一覧を同じトランザクションで取得する。D1 への往復は1回。
  const [snapshot, , clubs] = await db.batch([
    // 追加分がないときに必要なのは、再集計の要否を判定する2項目だけ。
    db.prepare(`SELECT last_play_id, last_correction_id, pending, corrections, CASE
        WHEN last_play_id = 0 THEN NULL
        WHEN pending OR corrections THEN body
        WHEN json_valid(body) THEN json_object(
          'version', json_extract(body, '$.version'), 'registry', json_extract(body, '$.registry'))
        END AS body
      FROM (SELECT last_play_id, last_correction_id, body,
        EXISTS (SELECT 1 FROM plays WHERE id > snapshot.last_play_id AND created_at < ?1) AS pending,
        EXISTS (SELECT 1 FROM plays WHERE correction_id > snapshot.last_correction_id) AS corrections
        FROM snapshot WHERE id = 1)`).bind(before),
    db.prepare(`INSERT OR IGNORE INTO community_clubs (name)
      SELECT suggested_name FROM plays WHERE suggested_name IS NOT NULL AND created_at < ?1
        AND EXISTS (SELECT 1 FROM snapshot WHERE id = 1)
      GROUP BY suggested_name HAVING COUNT(DISTINCT answers) >= 3`).bind(before),
    db.prepare('SELECT id, name FROM community_clubs WHERE enabled = 1 ORDER BY id'),
  ]);
  const approved = new Map();
  for (const row of clubs.results) {
    const club = definition(row);
    approved.set('u' + row.id, club);
    approved.set(row.name, club);
  }
  return { snap: snapshot.results[0], community: approved };
}
