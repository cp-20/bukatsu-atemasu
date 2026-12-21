import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { CLUBS, QUESTIONS, DATA_VERSION, plain } from '../public/data.js';

const priorSum = CLUBS.reduce((a, c) => a + c.prior, 0);
const prior = CLUBS.map((c) => c.prior / priorSum);

test('従来の記録を引き継ぎ、80種類以上の部活から選べる', () => {
  const ids = new Set(CLUBS.map((c) => c.id));
  for (const id of [
    'yakyu', 'softball', 'soccer', 'basket', 'volley', 'tennis', 'takkyu', 'badminton', 'rikujo', 'suiei',
    'kendo', 'judo', 'handball', 'suisogaku', 'bijutsu', 'gassho', 'kagaku', 'pc', 'kateika', 'engeki', 'sado', 'kitaku',
  ]) assert.ok(ids.has(id), `記録済みの部活がない ${id}`);
  assert.ok(ids.size >= 80);
  assert.ok(Math.abs(priorSum - 1) < 1e-9, 'prior の合計は1');
});

test('割合の表は、知らない部活、同じ部活の二重指定、既定値の抜けを読みこみ時に検出する', async () => {
  const source = readFileSync(new URL('../public/data.js', import.meta.url), 'utf8');
  // 実際に読みこむ表の先頭に、検査用の1行だけを足す。
  const load = (base, groups) => {
    const row = ['example', '例', '例', base, groups, { topic: 'example' }];
    const js = source.replace('const ROWS = [', `const ROWS = [\n${JSON.stringify(row)},`);
    return import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'));
  };
  await assert.rejects(load(4, [[80, 'tenis']]), /知らない部活 tenis/);
  await assert.rejects(load(4, [[80, 'tennis yakyu'], [90, 'tennis']]), /tennis の割合が重複/);
  await assert.rejects(load(4, [[80, 'yakyu yakyu']]), /yakyu の割合が重複/);
  await assert.rejects(load({ undo: 2, bunka: 3 }, []), /kitaku の割合が未指定/);
  await assert.rejects(load(null, [[95, 'yakyu']]), /割合が未指定/);
  const { QUESTIONS: [example] } = await load({ undo: 2, bunka: 3, other: 4 }, [[95, 'tennis pc']]);
  assert.deepEqual(example.p, CLUBS.map((c) => ['tennis', 'pc'].includes(c.id) ? 0.95 : c.kind === 'undo' ? 0.02 : c.kind === 'bunka' ? 0.03 : 0.04));
});

test('静的な共有画像はトップだけにする', () => {
  const images = readdirSync('public/og').filter((name) => /\.(png|top)$/.test(name));
  assert.deepEqual(images, ['default.png']);
});

test('部活の定義がそろっている', () => {
  assert.equal(new Set(CLUBS.map((c) => c.id)).size, CLUBS.length, 'id が重複している');
  for (const c of CLUBS) {
    assert.match(c.id, /^[a-z]+$/);
    assert.match(c.name, /部$/, `${c.id}: 名前は「部」で終わる`);
    assert.ok(c.name.length <= 7, `${c.id}: 名前は7字まで (判定の文字の大きさが決め打ちのため)`);
    assert.ok(c.prior > 0);
    assert.match(c.kana, /^[ぁ-ゖー]+$/, `${c.id}: 読みはひらがなで書く`);
    assert.ok(['undo', 'bunka', undefined].includes(c.kind), `${c.id}: kind は undo か bunka (どちらでもなければ付けない)`);
    assert.ok(Array.isArray(c.aliases ?? []), `${c.id}: aliases は配列`);
    assert.ok(c.memo && c.memo.length <= 22, `${c.id}: ひとことは22字まで`);
    assert.doesNotMatch(c.memo, /[。!！?？]$/, `${c.id}: ひとことの末尾に句点や感嘆符を付けない`);
  }
  assert.match(DATA_VERSION, /^\d{4}-\d{2}-\d{2}\.\d+$/);
});

test('読みが重ならず、分類のない部活は3つまで', () => {
  // 名前と別の呼び名の重なりは、打ちこまれた名前を読むときと同じ比べ方で確かめる (names.test.js)
  assert.equal(new Set(CLUBS.map((c) => c.kana)).size, CLUBS.length, '読みが重複している');
  assert.ok(CLUBS.filter((c) => !c.kind).length <= 3, 'kind の無い部活は3つまで');
});

test('質問の形式が正しい', () => {
  assert.ok(QUESTIONS.length >= 600);
  assert.equal(new Set(QUESTIONS.map((q) => q.id)).size, QUESTIONS.length, 'id が重複している');
  assert.equal(new Set(QUESTIONS.map((q) => plain(q.q))).size, QUESTIONS.length, '同じ質問が2つある');
  assert.equal(new Set(QUESTIONS.map((q) => q.k)).size, QUESTIONS.length, '決め手の言い方が重複している');
  for (const q of QUESTIONS) {
    assert.match(q.id, /^[a-z0-9]+$/);
    assert.match(q.topic, /^[a-z]+$/, `${q.id}: 話題が必要`);
    assert.equal(typeof q.direct, 'boolean', `${q.id}: 直接の質問かどうかを指定する`);
    assert.equal(q.p.length, CLUBS.length, `${q.id}: 割合の数が部活の数と合わない`);
    for (const v of q.p) assert.ok(v >= 0.02 && v <= 0.98, `${q.id}: 割合は2%から98%の範囲`);
    assert.ok(q.w >= 0.5 && q.w <= 1.4, `${q.id}: 優先度は0.5から1.4`);
    for (const seg of q.q.split('|')) assert.ok(seg.length >= 1 && seg.length <= 13, `${q.id}: 「${seg}」は1区切り13字を超えている`);
    assert.doesNotMatch(plain(q.q), /[。!！?？]/, `${q.id}: 質問文に句点・感嘆符・疑問符を入れない`);
    assert.ok(q.k.length <= 13, `${q.id}: 決め手の言い方は13字まで`);
    assert.doesNotMatch(q.k, /[。、!！?？|]/, `${q.id}: 決め手の言い方に句読点を入れない`);
  }
});

test('何を指すのかが決まらない言い方で聞かない', () => {
  // 「何かをとってきた」「使うものを並べた」のようにぼかすと、その部活でない人が「いいえ」と言いきれない。
  // 「もの」「何か」を使う質問は、文の中で何を指すかが決まっているものだけを、確かめたうえでここに並べる
  const reviewed = new Set(['sakuhin', 'taberu', 'oneglove', 'waitsignal', 'stagefloor', 'byline', 'carryhome',
    'trial', 'round', 'roof', 'behind', 'wet', 'ontrack', 'display']);
  const vague = QUESTIONS.filter((q) => /もの|何か|なにか|どこか|あれこれ/.test(plain(q.q)) && !reviewed.has(q.id));
  assert.deepEqual(vague.map((q) => `${q.id}: ${plain(q.q)}`), []);
  for (const id of reviewed) assert.ok(QUESTIONS.some((q) => q.id === id), `${id}: 無くなった質問が、確かめた一覧に残っている`);
});

test('「部活で自分はどうだったか」で答えられる経験を聞く', () => {
  // 「〜すると、〜になった」は、部活と関係なく成り立つ話になりやすい。
  // 自分の背と道具の長さの比較、競技ごとに違う反則の経験は答えが分かれる。
  const reviewed = new Set(['taller', 'kick']);
  const conditional = QUESTIONS.filter(({ q }) => /[るすくぐうつぶむぬ]と、|から見(ると|れば)|何度.*ても、/.test(plain(q)));
  assert.deepEqual(conditional.filter(({ id }) => !reviewed.has(id)).map(({ id, q }) => `${id}: ${plain(q)}`), []);
  for (const id of reviewed) assert.ok(conditional.some((q) => q.id === id), `${id}: 確認が不要になった質問`);
});

test('聞いただけで答えが透ける質問がない', () => {
  for (const q of QUESTIONS) {
    const yes = q.p.filter((v) => v >= 0.4).length;
    assert.ok(yes >= 2, `${q.id}: 「はい」になる部活が${yes}つしかない`);
    assert.ok(Math.max(...q.p) - Math.min(...q.p) >= 0.4, `${q.id}: 部活による差が小さすぎて絞れない`);
    // 1問の答えだけで、どれか1つの部活が8割を超えない
    for (const side of ['はい', 'いいえ']) {
      const mass = q.p.map((v, i) => prior[i] * (side === 'はい' ? v : 1 - v));
      const total = mass.reduce((a, b) => a + b, 0);
      const top = Math.max(...mass) / total;
      assert.ok(top <= 0.8, `${q.id}: 「${side}」だけで${CLUBS[mass.indexOf(Math.max(...mass))].name}が${Math.round(top * 100)}%になる`);
    }
  }
});

test('どの部活にも男女比を聞かずに他の部と区別できる質問が6組以上ある', () => {
  for (let a = 0; a < CLUBS.length; a++) {
    for (let b = a + 1; b < CLUBS.length; b++) {
      const distinct = QUESTIONS.filter((q) => q.x !== 'gender' && Math.round(Math.abs(q.p[a] - q.p[b]) * 100) >= 40);
      const groups = new Set(distinct.map((q) => q.x ?? q.id));
      assert.ok(groups.size >= 6, `${CLUBS[a].name} と ${CLUBS[b].name} を分ける質問が${groups.size}組しかない`);
    }
  }
});

test('具体的な経験の割合が、その前提となる経験の割合を超えない', () => {
  const byId = new Map(QUESTIONS.map((q) => [q.id, q]));
  for (const [id, prerequisite] of Object.entries({
    rightleft: 'racket', bank: 'shoot', rebound: 'shoot', knee: 'seiza', circlepart: 'gakufu', openbook: 'gakufu',
    doubles: 'kojin', inputcode: 'kikai', trialrun: 'kikai', gut: 'racket', heat: 'hi',
    headguard: 'bougu', tie: 'bougu', ringing: 'bougu',
  })) assert.equal(byId.get(id).implies, prerequisite, id);
  for (const detail of QUESTIONS.filter((q) => q.implies)) {
    const required = byId.get(detail.implies);
    assert.ok(required && required !== detail && !required.implies, detail.id);
    assert.ok(!detail.x || required.x !== detail.x, `${detail.id}: 同じ組にすると前提が○でも詳しく聞けない`);
    for (const [i, club] of CLUBS.entries()) {
      assert.ok(detail.p[i] <= required.p[i], `${club.name} で ${detail.id} が ${required.id} より多い`);
    }
  }
});

test('背番号と帽子の番号を区別し、特定の班や種目だけの活動を部員全員の経験とみなさない', () => {
  const rate = (club, question) => QUESTIONS.find((q) => q.id === question).p[CLUBS.findIndex((c) => c.id === club)];
  assert.ok(rate('waterpolo', 'cap') > 0.9 && rate('waterpolo', 'sebango') < 0.4);
  assert.ok(rate('naginata', 'bougu') < rate('naginata', 'suburi'));
  for (const [club, shared, specific] of [
    ['tetsudo', 'destinations', 'railphoto'], ['tetsudo', 'destinations', 'miniature'],
    ['seibutsu', 'guidebook', 'feed'], ['hoso', 'mic', 'sportsphoto'],
  ]) {
    assert.ok(rate(club, shared) - rate(club, specific) >= 0.2, `${club}: ${shared} と ${specific}`);
  }
});

test('両立しない答えの割合は、合わせて100%を超えない', () => {
  for (const [a, b] of [['joshi', 'danshi'], ['outdoor', 'gym']]) {
    const left = QUESTIONS.find((q) => q.id === a);
    const right = QUESTIONS.find((q) => q.id === b);
    assert.ok(left.x && left.x === right.x, `${a} と ${b} を同時に聞かない`);
    for (const [i, club] of CLUBS.entries()) assert.ok(left.p[i] + right.p[i] <= 1, `${club.name} の ${a} と ${b}`);
  }
});

test('同時に出さない組は、2問以上でできている', () => {
  const groups = Map.groupBy(QUESTIONS.filter((q) => q.x), (q) => q.x);
  for (const [x, qs] of groups) assert.ok(qs.length >= 2, `組 ${x} に質問が1つしかない`);
});
