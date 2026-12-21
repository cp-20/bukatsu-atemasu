// 仮想の回答者に遊ばせて、的中率と質問数を測る。テストと scripts/simulate.mjs が使う。
import { Game, YES, NO, UNK, mulberry32 } from '../../public/engine.js';

/** 標準正規乱数 (Box-Muller)。 */
export function gauss(rng) {
  let u = 0;
  while (u === 0) u = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
}

const logit = (v) => Math.log(v / (1 - v));
const sigmoid = (x) => 1 / (1 + Math.exp(-x));

/**
 * 1人ぶん遊ぶ。
 * noise: 表の割合を、その人の学校ごとの事情でずらす幅 (ロジットの標準偏差)。0 なら表どおりに答える。
 * unk: 「わからない」と答える割合。
 */
export function playOnce(model, data, truth, rng, { noise = 0, unk = 0, recent = [] } = {}) {
  const game = new Game(model, rng, recent);
  const shifted = new Map();
  const truthP = (q) => {
    const base = data.QUESTIONS[q].p[truth];
    if (!noise) return base;
    if (!shifted.has(q)) shifted.set(q, sigmoid(logit(base) + noise * gauss(rng)));
    return shifted.get(q);
  };
  for (;;) {
    if (game.state === 'ask') {
      const q = game.question;
      game.answer(rng() < unk ? UNK : rng() < truthP(q) ? YES : NO);
    } else if (game.state === 'guess') {
      game.confirm(game.guess === truth);
    } else break;
  }
  return game;
}

/** 部活ごとに n 人ずつ遊ばせた集計。全体の値は事前確率で重みづけする。 */
export function simulate(model, data, rng, { n = 300, noise = 0, unk = 0 } = {}) {
  const rows = data.CLUBS.map((club, truth) => {
    let hit1 = 0;
    let hit2 = 0;
    let inTop8 = 0;
    let asked = 0;
    let asked1 = 0;
    const missedAs = new Map();
    for (let i = 0; i < n; i++) {
      const g = playOnce(model, data, truth, rng, { noise, unk });
      if (g.hit === 1) hit1++;
      else if (g.hit === 2) hit2++;
      else if (g.candidates().slice(0, 8).includes(truth)) inTop8++;
      if (g.guesses[0] !== truth) missedAs.set(g.guesses[0], (missedAs.get(g.guesses[0]) ?? 0) + 1);
      asked += g.answers.length;
      asked1 += g.hit === 1 ? g.answers.length : 0;
    }
    const worst = [...missedAs.entries()].sort((a, b) => b[1] - a[1])[0];
    return {
      id: club.id,
      name: club.name,
      hit1: hit1 / n,
      hit12: (hit1 + hit2) / n,
      misses: n - hit1 - hit2,
      inTop8,
      asked: asked / n,
      asked1: hit1 ? asked1 / hit1 : 0,
      confusedWith: worst ? `${data.CLUBS[worst[0]].name} ${Math.round((worst[1] / n) * 100)}%` : '',
    };
  });
  const w = model.prior;
  const avg = (key) => rows.reduce((a, r, i) => a + r[key] * w[i], 0);
  // 2回外れた人だけを分母にする。部ごとの率を平均すると、外れが少ない部の影響が大きくなる。
  const misses = avg('misses');
  const top8 = misses ? avg('inTop8') / misses : null;
  return { rows, hit1: avg('hit1'), hit12: avg('hit12'), asked: avg('asked'), asked1: avg('asked1'), top8 };
}

/** 回答者を人数比に合わせて選び、1回目の判定までの並びを比べる。 */
export function orderStats(model, n = 3000, seed = 12345) {
  const rng = mulberry32(seed);
  // 追試や「もう一度」の計測を足しても、記憶なしの比較には同じ乱数列を使う。
  const replay = mulberry32(seed + 1);
  const retry = mulberry32(seed + 2);
  function pickTruth() {
    let t = rng();
    for (let i = 0; i < model.C; i++) {
      t -= model.prior[i];
      if (t <= 0) return i;
    }
    return model.C - 1;
  }
  function play(truth, random, recent) {
    const game = new Game(model, () => random(), recent);
    const ask = () => {
      while (game.state === 'ask') game.answer(random() < model.questions[game.question].p[truth] ? YES : NO);
    };
    ask();
    const order = game.answers.map((a) => a.q);
    const hit1 = game.guess === truth;
    random = retry;
    game.confirm(hit1);
    if (!hit1) {
      ask();
      game.confirm(game.guess === truth);
    }
    return { order, hit1, hit12: !!game.hit, all: game.answers.map((a) => a.q), answers: game.answers };
  }

  const count = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);
  const positions = Array.from({ length: 5 }, () => new Map());
  const sequences = new Map();
  const yes = [];
  const follows = [[0, 0], [0, 0]];
  let direct = 0;
  let longNo = 0;
  let total = 0;
  for (let i = 0; i < n; i++) {
    const { order, answers } = play(pickTruth(), rng);
    total += order.length;
    let consecutive = 0;
    let longest = 0;
    count(sequences, order.slice(0, 3).map((q) => model.questions[q].id).join(' > '));
    order.forEach((q, k) => {
      const question = model.questions[q];
      if (k < 5) count(positions[k], question.k);
      if (k < 3 && question.direct) direct++;
      if (k > 0) {
        const follow = follows[answers[k - 1].a];
        follow[1]++;
        if (question.topic === model.questions[order[k - 1]].topic) follow[0]++;
      }
      consecutive = answers[k].a === NO ? consecutive + 1 : 0;
      longest = Math.max(longest, consecutive);
      yes[k] ??= [0, 0];
      if (answers[k].a === YES) yes[k][0]++;
      yes[k][1]++;
    });
    if (longest >= 5) longNo++;
  }

  const pairs = Math.round(n / 2);
  const first = { hit1: 0, hit12: 0, asked: 0, asked1: 0 };
  const fresh = { ...first, sameFirst: 0, prefix: 0, overlap5: 0, jaccard: 0 };
  const again = { ...fresh };
  function record(row, game) {
    row.hit1 += Number(game.hit1);
    row.hit12 += Number(game.hit12);
    row.asked += game.all.length;
    row.asked1 += game.order.length;
  }
  function compare(row, a, b) {
    record(row, b);
    const common = b.order.filter((q) => a.order.includes(q)).length;
    row.jaccard += common / (a.order.length + b.order.length - common);
    row.overlap5 += b.order.slice(0, 5).filter((q) => a.order.slice(0, 5).includes(q)).length / 5;
    if (a.order[0] === b.order[0]) row.sameFirst++;
    for (let k = 0; k < Math.min(a.order.length, b.order.length) && a.order[k] === b.order[k]; k++) row.prefix++;
  }
  for (let i = 0; i < pairs; i++) {
    const truth = pickTruth();
    const a = play(truth, rng);
    record(first, a);
    compare(fresh, a, play(truth, rng));
    compare(again, a, play(truth, replay, a.all));
  }
  const avg = (row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, value / pairs]));
  const top = (map) => [...map].sort((a, b) => b[1] - a[1]).map(([label, count]) => ({ label, rate: count / n }));
  return {
    n, pairs, direct: direct / (3 * n), asked: total / n, positions: positions.map(top), sequences: top(sequences),
    seen5: new Set(positions.flatMap((m) => [...m.keys()])).size, yes: yes.map(([y, total]) => y / total),
    sameTopic: follows.map(([same, total]) => total ? same / total : 0), longNo: longNo / n,
    first: avg(first), fresh: avg(fresh), again: avg(again),
  };
}
