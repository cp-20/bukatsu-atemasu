import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as data from '../public/data.js';
import { buildModel, LIMITS, YES, NO, UNK } from '../public/engine.js';
import { parseProfiles, simulateProfiles, profileTally } from '../scripts/lib/profiles.mjs';

test('仮想回答は部活ごとの割合から補完せず、質問の並びが変わっても同じ答えを返す', () => {
  const input = 'tennis|軟式の前衛|racket outdoor|gut';
  const reversed = { CLUBS: data.CLUBS.toReversed(), QUESTIONS: data.QUESTIONS.toReversed().map(({ id }) => ({ id })) };
  for (const source of [data, reversed]) {
    const [profile] = parseProfiles(input, source);
    assert.equal(profile.club, 'tennis');
    assert.equal(profile.answer('racket'), YES);
    assert.equal(profile.answer('gut'), UNK);
    assert.equal(profile.answer('gym'), NO);
  }
  const profiles = parseProfiles(input + '\nsoccer|キーパー|keeper shoot|', data);
  const model = buildModel(data);
  const run = () => simulateProfiles(model, profiles, { repeats: 4 });
  assert.deepEqual(run(), run());
  assert.equal(run().games, 8);
});

test('仮想回答の書きまちがい、二重回答、両立しない回答を止める', () => {
  for (const row of [
    'tenis|前衛|gut|', 'tennis|前衛|gut', 'tennis|前衛|gutt|', 'tennis|前衛|gut|gut',
    'tennis|前衛|outdoor gym|', 'tennis|前衛|joshi danshi|', 'tennis||gut|',
  ]) assert.throws(() => parseProfiles(row, data), /1行目/, row);
});

test('学習の再現には調整用の人が1回遊んで実際に聞かれた答えだけを使う', () => {
  const training = parseProfiles('tennis|前衛|gut racket|outdoor\nsoccer|守備|outdoor shoot|', data);
  const tally = profileTally(data, training);
  assert.equal(tally.n, training.length);
  assert.deepEqual(Object.keys(tally.clubs), ['tennis', 'soccer']);
  const asked = Object.values(tally.responses).reduce((n, [ok, unk]) => n + ok + unk, 0);
  assert.ok(asked >= LIMITS.minQ * training.length && asked <= (LIMITS.maxQ + LIMITS.extraQ) * training.length);
  const before = structuredClone(tally);
  const panel = parseProfiles('kitaku|まっすぐ帰る|massugu|', data);
  simulateProfiles(buildModel(data, tally), panel, { repeats: 2 });
  assert.deepEqual(tally, before, '評価中の答えを次の評価に使わない');
});

const load = (name) => parseProfiles(readFileSync(new URL(`../scripts/fixtures/${name}.txt`, import.meta.url), 'utf8'), data);

test('正解の札が表示された割合は、追試も外した回だけで数える', () => {
  const model = buildModel(data);
  // 全問△なら、予想も正解の札も人数比の順になる。
  const order = [...model.prior.keys()].sort((a, b) => model.prior[b] - model.prior[a] || a - b);
  const people = [order[0], order[1], order[2], order.at(-1)].map((i) => ({
    club: model.clubs[i].id, role: model.clubs[i].name, answer: () => UNK,
  }));
  const play = (list) => simulateProfiles(model, list, { repeats: 2 });
  const result = play(people);
  assert.equal(result.hit1, 0.25);
  assert.equal(result.hit12, 0.5);
  assert.equal(result.offered, 0.5);
  assert.equal(play(people.slice(0, 2)).offered, null);
});

test('調整用のリストで明らかな前提や、ラケット競技でサーブを打った人の道具の記載が抜けない', () => {
  for (const p of load('development')) {
    for (const q of data.QUESTIONS) {
      if (q.implies && p.answer(q.id) === YES) assert.notEqual(p.answer(q.implies), NO, `${p.role} / ${q.implies}`);
    }
    if (['tennis', 'badminton', 'takkyu'].includes(p.club) && p.answer('serve') === YES) {
      assert.equal(p.answer('racket'), YES, p.role);
    }
  }
});

for (const [group, label] of [['evaluation', '○と△を列挙'], ['explicit', '全問に回答']]) {
  test(`${label}した別の人で、質問の追加と正解の学習の両方が的中率を上げる`, () => {
    const people = load(group);
    const play = (model) => simulateProfiles(model, people, { repeats: 4 });
    const limited = play(buildModel({ CLUBS: data.CLUBS, QUESTIONS: data.QUESTIONS.slice(0, 241) }));
    const before = play(buildModel(data));
    assert.ok(before.hit1 >= 0.5, `初回 ${before.hit1}`);
    assert.ok(before.hit12 >= 0.69, `追試まで ${before.hit12}`);
    assert.ok(before.asked <= 18.5, `平均 ${before.asked}問`);
    const after = play(buildModel(data, profileTally(data, load('development'))));
    for (const [phase, a, b] of [['質問の追加', limited, before], ['正解の学習', before, after]]) {
      assert.ok(b.hit1 > a.hit1 && b.hit12 > a.hit12,
        `${phase}で初回 ${a.hit1} → ${b.hit1}、追試まで ${a.hit12} → ${b.hit12}`);
    }
    assert.ok(after.asked <= before.asked, `平均 ${before.asked}問 → ${after.asked}問`);
  });
}

test('全問を1つずつ答えた人は、回答の欠落や質問の重複を×として扱わない', () => {
  const sample = { CLUBS: data.CLUBS, QUESTIONS: [{ id: 'gym' }, { id: 'gut' }, { id: 'racket' }] };
  const input = 'questions|racket gym gut\ntennis|前衛|102';
  const [p] = parseProfiles(input, sample);
  assert.deepEqual(sample.QUESTIONS.map(({ id }) => p.answer(id)), [NO, UNK, YES]);
  for (const bad of ['10', '1020', '103', '1 2']) {
    assert.throws(() => parseProfiles(input.replace('102', bad), sample), /2行目/);
  }
  for (const bad of ['racket gym', 'racket gym gym', 'racket gym kits']) {
    assert.throws(() => parseProfiles(input.replace('racket gym gut', bad), sample), /1行目/);
  }
  assert.throws(() => parseProfiles(input.replace('102', 'gym|'), sample), /2行目/);
});

test('各部に調整用3人と担当別3人、評価用6人と全問回答の評価用1人以上を用意し、調整と評価を分ける', () => {
  const dev = load('development');
  const roles = load('roles');
  const panel = load('evaluation');
  const explicit = load('explicit');
  const lists = [...dev, ...panel];
  const training = [...dev, ...roles];
  const people = [...lists, ...roles, ...explicit];
  assert.equal(new Set(people.map((p) => p.role)).size, people.length);
  const pattern = (p) => data.QUESTIONS.map((q) => p.answer(q.id)).join(',');
  const development = new Set(dev.map(pattern));
  assert.equal(development.size, dev.length);
  // 部活をしていない人は、放課後の過ごし方が違っても同じ回答になりやすい。
  for (const p of roles) {
    const answers = pattern(p);
    if (p.club !== 'kitaku') assert.ok(!development.has(answers), p.role);
    development.add(answers);
  }
  for (const p of [...panel, ...explicit]) assert.ok(!development.has(pattern(p)), p.role);
  const previous = new Set(panel.map(pattern));
  for (const p of explicit) assert.ok(!previous.has(pattern(p)), p.role);
  for (const { id, name } of data.CLUBS) {
    assert.ok(dev.filter((p) => p.club === id).length >= 3, name);
    assert.ok(roles.filter((p) => p.club === id).length >= 3, name);
    const group = panel.filter((p) => p.club === id);
    assert.ok(group.length >= 6, name);
    assert.ok(explicit.some((p) => p.club === id), name);
    // 同じ活動をした別の人が同じ回答になることはある。部ごとの経験の幅も確かめる。
    assert.ok(new Set(group.map(pattern)).size >= 5, name);
  }
  // 省略した項目は×になる。追加した質問の回答を書き忘れても見つけられるようにする。
  for (const { id } of data.QUESTIONS) {
    assert.ok(lists.some((p) => p.answer(id) === YES), `${id} に○の回答がない`);
    assert.ok(lists.some((p) => p.answer(id) === NO), `${id} に×の回答がない`);
    assert.ok(training.some((p) => p.answer(id) === YES), `${id} に調整用の○の回答がない`);
    assert.ok(training.some((p) => p.answer(id) === NO), `${id} に調整用の×の回答がない`);
  }
});
