// 学校や役割を決めて書いた回答を再生する。推論用の確率表も学習用の集計も参照しない。
import { buildModel, Game, YES, NO, UNK, mulberry32 } from '../../public/engine.js';
import { emptyTally } from '../../src/worker.js';
import { finishGame, recordGame } from './sim.mjs';

export function parseProfiles(text, { CLUBS, QUESTIONS }) {
  const clubs = new Set(CLUBS.map((c) => c.id));
  const questions = new Set(QUESTIONS.map((q) => q.id));
  const profiles = [];
  let order;
  for (const [i, row] of text.split(/\r?\n/).entries()) {
    if (!row || row.startsWith('#')) continue;
    const fail = (reason) => { throw new Error(`${i + 1}行目: ${reason}`); };
    const fields = row.split('|').map((s) => s.trim());
    const [club, role, yes, unknown] = fields;
    if (club === 'questions' && fields.length === 2 && !order && !profiles.length) {
      order = role.split(/\s+/);
      if (order.length !== questions.size || new Set(order).size !== questions.size || order.some((id) => !questions.has(id))) {
        fail('質問の一覧に抜け、重複、または知らない質問があります');
      }
      continue;
    }
    if (fields.length !== (order ? 3 : 4) || !clubs.has(club) || !role) fail(row);
    const answers = new Map();
    if (order) {
      // 全問回答は1桁ずつ検査する。途中の回答漏れを×で埋めると、以降の答えもずれる。
      const digits = fields[2];
      if (digits.length !== order.length || /[^012]/.test(digits)) fail(`全${order.length}問の答えを0, 1, 2で指定してください`);
      order.forEach((id, i) => answers.set(id, [NO, YES, UNK][digits[i]]));
    } else {
      for (const [list, value] of [[yes, YES], [unknown, UNK]]) {
        for (const id of list.split(/\s+/).filter(Boolean)) {
          if (!questions.has(id)) fail(`知らない質問 ${id}`);
          if (answers.has(id)) fail(`二重回答 ${id}`);
          answers.set(id, value);
        }
      }
    }
    const answer = (id) => answers.get(id) ?? NO;
    for (const [a, b] of [['outdoor', 'gym'], ['joshi', 'danshi']]) {
      if (answer(a) === YES && answer(b) === YES) fail(`${a} と ${b} が両方○`);
    }
    profiles.push({ club, role, answer });
  }
  if (!profiles.length) throw new Error('仮想回答者がいません');
  return profiles;
}

function player(model, { club, answer }) {
  const truth = model.clubs.findIndex((c) => c.id === club);
  if (truth === -1) throw new Error(`予想にない部活 ${club}`);
  const play = (seed) => finishGame(new Game(model, mulberry32(seed)), truth, (q) => answer(model.questions[q].id));
  return { truth, play };
}

// 調整用の人が1度ずつ遊んで正解を教えたときの集計。DBには書き込まない。
export function profileTally(data, training) {
  const model = buildModel(data);
  const tally = emptyTally();
  for (const [index, profile] of training.entries()) {
    const { truth, play } = player(model, profile);
    recordGame(tally, play(31 + index * 65537), truth);
  }
  return tally;
}

// 各人に同じ回数ずつ、出題順を変えて遊んでもらう。繰り返しは人数に数えない。
export function simulateProfiles(model, profiles, { repeats = 16, seed = 71 } = {}) {
  if (!Number.isInteger(repeats) || repeats < 1) throw new Error('繰り返しは1回以上');
  let missed = 0, offered = 0;
  const rows = profiles.map((profile, index) => {
    const { club, role } = profile;
    const { truth, play } = player(model, profile);
    let hit1 = 0, hit12 = 0, asked = 0;
    const misses = new Map();
    for (let i = 0; i < repeats; i++) {
      const g = play(seed + index * 65537 + i);
      if (g.hit === 1) hit1++;
      else {
        const guess = model.clubs[g.guesses[0]].name;
        misses.set(guess, (misses.get(guess) ?? 0) + 1);
      }
      if (g.hit) hit12++;
      else {
        missed++;
        if (g.shortlist().includes(truth)) offered++;
      }
      asked += g.answers.length;
    }
    const confusedWith = [...misses].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
    return { club, role, confusedWith, hit1: hit1 / repeats, hit12: hit12 / repeats, asked: asked / repeats };
  });
  const avg = (key) => rows.reduce((s, row) => s + row[key], 0) / rows.length;
  return {
    rows, games: rows.length * repeats, hit1: avg('hit1'), hit12: avg('hit12'), asked: avg('asked'),
    offered: missed ? offered / missed : null,
  };
}
