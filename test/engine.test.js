import test from 'node:test';
import assert from 'node:assert/strict';
import * as data from '../public/data.js';
import { buildModel, posterior, rankQuestions, clinchers, surprises, argmax, mulberry32, Game, LIMITS, YES, NO, UNK } from '../public/engine.js';

const model = buildModel(data);
const club = (id) => data.CLUBS.findIndex((c) => c.id === id);
const ques = (id) => data.QUESTIONS.findIndex((q) => q.id === id);
const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test('事前確率と事後確率は合計1になる', () => {
  close(model.prior.reduce((a, b) => a + b, 0), 1);
  const post = posterior(model, [{ q: ques('racket'), a: YES }, { q: ques('outdoor'), a: NO }]);
  close(post.reduce((a, b) => a + b, 0), 1);
});

test('既定値をまとめて計算しても全ての部と質問で割合と対数が同じになる', () => {
  const cells = { window: { takkyu: [12, 7], yakyu: [0, 0] }, outdoor: { pc: [15, 2] } };
  for (const sample of [null, { cells }]) {
    // 記録のない組に明示的な0票を渡すと、既定値を含めて全セルを個別に計算できる。
    const full = Object.fromEntries(data.QUESTIONS.map(({ id }) => [id, Object.fromEntries(
      data.CLUBS.map((club) => [club.id, sample?.cells[id]?.[club.id] ?? [0, 0]]),
    )]));
    const expected = buildModel(data, { cells: full });
    const actual = buildModel(data, sample);
    for (const key of ['p', 'lyes', 'lno', 'differences']) assert.deepEqual(actual[key], expected[key], key);
  }
});

test('同じモデルを使う複数のゲームと順位の取得で、出題候補が混ざらない', () => {
  const game = (seed) => new Game(model, mulberry32(seed), [0, 1, 2]);
  const order = (g, distract = () => {}) => {
    while (g.state === 'ask') {
      distract();
      g.answer(g.number % 4 === 0 ? UNK : g.number % 2);
    }
    return [g.answers, g.guess];
  };
  const before = rankQuestions(model, posterior(model, []), []);
  const expected = order(game(7));
  const other = game(4);
  assert.deepEqual(order(game(7), () => {
    if (other.state === 'ask') other.answer(NO);
    rankQuestions(model, other.post(), other.answers);
  }), expected);
  assert.deepEqual(rankQuestions(model, posterior(model, []), []), before);
});

test('類似部活がないとき、未回答の珍しい経験を一律50%と予想しない', () => {
  const learned = { additions: [{ id: 'u1', name: 'コーフボール部', near: [] }], clubs: { u1: [3, 0] }, cells: {} };
  const next = buildModel(data, learned);
  const ix = ques('racket') * next.C + next.C - 1;
  const baseline = next.p[ix];
  assert.ok(baseline > 0 && baseline < 0.3);
  learned.cells.racket = { u1: [2, 0] };
  assert.ok(buildModel(data, learned).p[ix] > baseline);
});

test('新しい部活の未回答の質問には、似た部活で実際に集まった回答も生かす', () => {
  const tally = {
    additions: [{ id: 'u1', name: 'ラージボール部', near: ['takkyu'] }],
    clubs: { u1: [1, 0] }, cells: { window: { takkyu: [0, 120] } },
  };
  const next = buildModel(data, tally);
  const offset = ques('window') * next.C;
  const similar = next.p[offset + club('takkyu')];
  assert.ok(similar < 0.2);
  close(next.p[offset + next.C - 1], similar);
  tally.cells.window.u1 = [1, 0];
  close(buildModel(data, tally).p[offset + next.C - 1], (similar + 1) / 2);
});

test('答えに合う部活の確率が上がり、わからないは何も変えない', () => {
  const before = posterior(model, []);
  const after = posterior(model, [{ q: ques('racket'), a: YES }]);
  assert.ok(after[club('tennis')] > before[club('tennis')] * 2);
  assert.ok(after[club('yakyu')] < before[club('yakyu')] / 2);
  assert.deepEqual([...posterior(model, [{ q: ques('racket'), a: UNK }])], [...before]);
});

test('外れと分かった部活は候補から消える', () => {
  const post = posterior(model, [{ q: ques('racket'), a: YES }], [club('tennis')]);
  assert.equal(post[club('tennis')], 0);
  close(post.reduce((a, b) => a + b, 0), 1);
});

test('1つの答えだけでは、どの部活も消しきらない', () => {
  // 押しまちがいや学校ごとの差を見込む。逆の答えを1つ混ぜても、続く答えで戻れること。
  const answers = [
    { q: ques('racket'), a: NO }, // テニス部なのに「いいえ」を押した
    { q: ques('tonbo'), a: YES },
    { q: ques('kuuki'), a: YES },
    { q: ques('doubles'), a: YES },
    { q: ques('makeshinpan'), a: YES },
    { q: ques('zekken'), a: YES },
  ];
  assert.equal(argmax(posterior(model, answers)), club('tennis'));
});

test('聞いた質問と、同じ組の質問は候補から外れる', () => {
  const answers = [{ q: ques('joshi'), a: NO }, { q: ques('outdoor'), a: YES }];
  const ids = rankQuestions(model, posterior(model, answers), answers).map((r) => data.QUESTIONS[r.q].id);
  assert.ok(!ids.includes('joshi') && !ids.includes('outdoor'));
  assert.ok(!ids.includes('danshi'), '男女比はどちらか1問だけ');
  const unk = [{ q: ques('joshi'), a: UNK }];
  assert.ok(rankQuestions(model, posterior(model, unk), unk).some((r) => data.QUESTIONS[r.q].id === 'danshi'), 'わからないなら、もう一方は聞いてよい');
});

test('前の答えで決まったことは聞かず、まだ答えが分かれるときだけ掘り下げる', () => {
  const canAsk = (id, a, next) => {
    const answers = [{ q: ques(id), a }];
    return rankQuestions(model, posterior(model, answers), answers).some(({ q }) => q === ques(next));
  };
  const details = data.QUESTIONS.filter((q) => q.implies);
  assert.ok(details.length >= 15);
  for (const { implies: general, id: detail } of details) {
    assert.equal(canAsk(general, NO, detail), false, `${general}が×なら${detail}も×`);
    assert.equal(canAsk(detail, YES, general), false, `${detail}が○なら${general}も○`);
    assert.ok(canAsk(general, YES, detail) && canAsk(detail, NO, general), detail);
    assert.ok(canAsk(general, UNK, detail) && canAsk(detail, UNK, general), detail);
  }
});

test('質問の情報利得は、はい・いいえの事後分布から求めた値と一致する', () => {
  const learned = buildModel(data, { cells: { window: { takkyu: [12, 7] } } });
  const entropy = (p) => p.reduce((sum, x) => x > 0 ? sum - x * Math.log2(x) : sum, 0);
  const answers = [{ q: ques('racket'), a: YES }, { q: ques('outdoor'), a: NO }];
  const excluded = [club('tennis')];
  const post = posterior(learned, answers, excluded);
  const ranked = rankQuestions(learned, post, answers);
  for (const { q, gain, score } of ranked) {
    const py = post.reduce((sum, prob, i) => sum + prob * learned.p[q * learned.C + i], 0);
    const after = (a) => entropy(posterior(learned, [...answers, { q, a }], excluded));
    close(gain, entropy(post) - py * after(YES) - (1 - py) * after(NO));
    close(score, gain * data.QUESTIONS[q].w);
  }
});

test('同じ種なら同じ進行になる', () => {
  const run = (seed, recent = []) => {
    const g = new Game(model, mulberry32(seed), recent);
    const asked = [];
    while (g.state === 'ask') {
      asked.push(g.question);
      g.answer(data.QUESTIONS[g.question].p[club('takkyu')] >= 0.5 ? YES : NO);
    }
    return { asked, guess: g.guess };
  };
  assert.deepEqual(run(7), run(7));
  assert.equal(run(7).guess, club('takkyu'));
  const recent = Object.freeze(run(7).asked);
  assert.deepEqual(run(7, recent), run(7, recent), '前に聞いた質問を渡すときも同じ並びを再現できる');
});

test('ひとつ戻ると、同じ質問がもう一度出る', () => {
  const g = new Game(model, mulberry32(3));
  assert.equal(g.canBack, false);
  const first = g.question;
  g.answer(YES);
  assert.equal(g.number, 2);
  assert.ok(g.back());
  assert.equal(g.question, first);
  assert.equal(g.number, 1);
  assert.equal(g.back(), false);
});

test('外れたら追試をして、2回外れたら降参する', () => {
  const g = new Game(model, mulberry32(11));
  const truth = club('handball');
  const answer = () => g.answer(data.QUESTIONS[g.question].p[truth] >= 0.5 ? YES : NO);
  while (g.state === 'ask') answer();
  const first = g.guess;
  const asked = g.answers.length;
  assert.ok(asked >= LIMITS.minQ && asked <= LIMITS.maxQ);
  g.confirm(false);
  assert.equal(g.phase, 2);
  assert.equal(g.canBack, false, '追試に入ったら、1回目の答えには戻れない');
  while (g.state === 'ask') answer();
  assert.ok(g.answers.length - asked <= LIMITS.extraQ);
  assert.notEqual(g.guess, first, '外れた部活をもう一度言わない');
  g.confirm(false);
  assert.equal(g.state, 'giveup');
  assert.equal(g.hit, 0);
});

test('正解の候補は、まだ告げていない部活を、見込みの高い順に1回ずつ並べる', () => {
  const g = new Game(model, mulberry32(11));
  const truth = club('handball');
  const answer = () => g.answer(data.QUESTIONS[g.question].p[truth] >= 0.5 ? YES : NO);
  assert.deepEqual(g.candidates().slice(0, 3), [...model.prior.keys()].sort((a, b) => model.prior[b] - model.prior[a] || a - b).slice(0, 3), '答える前は、事前確率の順');
  while (g.state === 'ask') answer();
  g.confirm(false);
  while (g.state === 'ask') answer();
  g.confirm(false);
  const order = g.candidates();
  const post = g.post();
  assert.deepEqual(post, posterior(model, g.answers, g.guesses), '2回外したら、正解の札は元の人数比と回答で並べる');
  assert.equal(order.length, data.CLUBS.length - 2);
  assert.equal(new Set(order).size, order.length);
  for (const c of g.guesses) assert.ok(!order.includes(c), '外れた部活は並べない');
  for (let i = 1; i < order.length; i++) assert.ok(post[order[i - 1]] >= post[order[i]], '見込みの高い順');

  // 札にするのは、その先頭から近そうな部活だけ
  const mass = (list) => list.reduce((sum, c) => sum + post[c], 0) / order.reduce((sum, c) => sum + post[c], 0);
  const short = g.shortlist();
  assert.deepEqual(short, order.slice(0, short.length));
  assert.ok(short.length >= 4 && short.length <= 8);
  assert.ok(short.length === 8 || mass(short) >= 0.9);
  assert.equal(g.shortlist({ min: 1, max: model.C, cover: 0 }).length, 1, '届いたら止める');
  assert.equal(g.shortlist({ min: 1, max: 3, cover: 1 }).length, 3, '上限で止める');
  assert.deepEqual(g.shortlist({ min: model.C, max: model.C }), order, '候補より多くは出さない');
});

test('開発用のシミュレーションで予想に寄与した回答を調べられる', () => {
  const g = new Game(model, mulberry32(5));
  const truth = club('takkyu');
  while (g.state === 'ask') g.answer(data.QUESTIONS[g.question].p[truth] >= 0.5 ? YES : NO);
  assert.equal(g.guess, truth);
  g.confirm(true);
  assert.equal(g.hit, 1);
  const list = clinchers(model, g.answers, truth);
  assert.ok(list.length >= 1 && list.length <= 3);
  for (const c of list) {
    assert.ok(c.delta > 0);
    assert.ok(g.answers.some((x) => x.q === c.q && x.a === c.a));
  }
});

test('決め手は最後の2部の区別に加え、ほかの部にない特徴も重く見る', () => {
  const sample = buildModel({
    CLUBS: Array.from({ length: 4 }, () => ({ prior: 0.25 })),
    QUESTIONS: [
      [0.90, 0.10, 0.90, 0.90], // 2番手との区別には最も効くが、ほかの2部もよく経験する。
      [0.90, 0.24, 0.02, 0.02], // 2番手との区別にも役立ち、4部のうち1番手だけに多い。
      [0.92, 0.92, 0.02, 0.02],
      [0.95, 0.95, 0.02, 0.02],
    ].map((p) => ({ p })),
  });
  const answers = sample.questions.map((_, q) => ({ q, a: YES }));
  const reasons = clinchers(sample, answers, 0);
  assert.equal(reasons[0].q, 1);
  assert.equal(reasons[1].q, 0);
  assert.ok(reasons[0].delta < reasons[1].delta, '最後に聞いたときの効き方だけで順位が決まらない');
});

test('決め手が否定だけになるときは、同じくらい判定に効いた「はい」も添える', () => {
  const sample = buildModel({
    CLUBS: [{ prior: 0.5 }, { prior: 0.5 }],
    QUESTIONS: [[0.05, 0.95], [0.1, 0.9], [0.15, 0.85], [0.8, 0.2], [0.55, 0.45]].map((p) => ({ p })),
  });
  const threeNo = [0, 1, 2].map((q) => ({ q, a: NO }));
  const reasons = (q) => clinchers(sample, [...threeNo, { q, a: YES }], 0).map((r) => r.q);
  assert.deepEqual(reasons(3), [0, 1, 3], 'いちばん強い根拠は動かさず、3番目に「はい」が入る');
  assert.deepEqual(reasons(4), [0, 1, 2], 'ほとんど効いていない「はい」は出さない');
});

test('読み違いは、その部活にしては意外と見ていた回答だけを、意外な順に出す', () => {
  const answers = [
    { q: ques('racket'), a: NO }, // テニス部なら、まず「はい」
    { q: ques('outdoor'), a: YES }, // テニス部らしい答え
    { q: ques('gakufu'), a: YES }, // テニス部なら、まず「いいえ」
    { q: ques('hiyake'), a: UNK }, // わからないは数えない
  ];
  const list = surprises(model, answers, club('tennis'), 5);
  assert.deepEqual(list.map((x) => data.QUESTIONS[x.q].id).sort(), ['gakufu', 'racket']);
  assert.ok(list[0].chance <= list[1].chance, '意外な順');
  for (const x of list) assert.ok(x.chance < 0.25);
  assert.equal(surprises(model, answers, club('tennis'), 1).length, 1);
  assert.deepEqual(surprises(model, [{ q: ques('outdoor'), a: YES }], club('tennis')), []);
});

test('読み違いは、降参したあとにだけ出す', () => {
  const g = new Game(model, mulberry32(3));
  assert.deepEqual(g.misreads(club('tennis')), []);
  const t = club('yakyu');
  const play = () => {
    while (g.state === 'ask') g.answer(model.p[g.question * model.C + t] >= 0.5 ? YES : NO);
  };
  play();
  g.confirm(false);
  play();
  g.confirm(false);
  assert.equal(g.state, 'giveup');
  // 野球部として答えたので、吹奏楽部にしては意外な回答がある
  const list = g.misreads(club('suisogaku'));
  assert.ok(list.length >= 1 && list.length <= 2);
  for (const x of list) assert.ok(x.chance < 0.25);
});

test('どんな答え方でも、決めた問数の中で終わる', () => {
  const rng = mulberry32(99);
  for (let i = 0; i < 300; i++) {
    const g = new Game(model, rng);
    let steps = 0;
    while (g.state === 'ask' || g.state === 'guess') {
      if (g.state === 'ask') g.answer([YES, NO, UNK][Math.floor(rng() * 3)]);
      else g.confirm(false);
      assert.ok(++steps < 60);
    }
    assert.ok(g.answers.length <= LIMITS.maxQ + LIMITS.extraQ);
    assert.ok(g.answers.slice(0, 3).every(({ q }) => !data.QUESTIONS[q].direct), '序盤は場所や道具を直接聞かない');
    assert.equal(new Set(g.answers.map((x) => x.q)).size, g.answers.length, '同じ質問を2度出さない');
    assert.equal(new Set(g.guesses).size, 2);
    const groups = g.answers.filter(({ a }) => a !== UNK).map(({ q }) => data.QUESTIONS[q].x).filter(Boolean);
    assert.equal(new Set(groups).size, groups.length, '答えの出た組をもう一度聞かない');
    const topics = g.answers.map(({ q }) => data.QUESTIONS[q].topic);
    for (let j = 2; j < topics.length; j++) {
      const twoNo = g.answers[j - 2].a === NO && g.answers[j - 1].a === NO;
      if (twoNo || topics[j - 1] === topics[j - 2]) assert.notEqual(topics[j], topics[j - 1], '話題を変える');
    }
  }
});

test('集まった回答が多いほど、手で置いた割合より実測に寄る', () => {
  const q = data.QUESTIONS[ques('window')];
  const base = buildModel(data);
  const few = buildModel(data, { cells: { window: { takkyu: [0, 6] } } });
  const many = buildModel(data, { cells: { window: { takkyu: [0, 600] } }, clubs: { takkyu: [600, 500] } });
  const at = (m) => m.p[ques('window') * m.C + club('takkyu')];
  assert.ok(q.p[club('takkyu')] > 0.9);
  assert.ok(at(base) > at(few) && at(few) > 0.6, '数件では大きく動かない');
  assert.ok(at(many) < 0.1, '数百件あれば実測が勝つ');
  assert.ok(many.prior[club('takkyu')] > base.prior[club('takkyu')] * 3);
  close(many.prior.reduce((a, b) => a + b, 0), 1);
});

test('十分に集まった○×は、学校ごとのばらつきをもう一度加えず実測に近づける', () => {
  const learned = buildModel(data, { cells: { window: { takkyu: [8000, 2000], tennis: [0, 10000] } } });
  const offset = ques('window') * learned.C;
  close(learned.p[offset + club('takkyu')], 0.8, 0.001);
  assert.ok(learned.p[offset + club('tennis')] >= 0.02, '少数派の答えを消しきらない');
});

test('△が多い質問ほど出しにくくする。△はその人の部活の手がかりにはしない', () => {
  const q = ques('window');
  const score = (m) => rankQuestions(m, posterior(m, []), []).find((item) => item.q === q).score;
  const few = buildModel(data, { responses: { window: [0, 1] } });
  const many = buildModel(data, { responses: { window: [20, 180] } });
  assert.ok(score(few) < score(model) && score(few) > score(model) * 0.9);
  assert.ok(score(many) < score(model) * 0.25);
  assert.deepEqual(many.p, model.p);
  assert.deepEqual(posterior(many, [{ q, a: UNK }]), posterior(model, []));
  const allUnknown = Object.fromEntries(data.QUESTIONS.map(({ id }) => [id, [0, 100000]]));
  const game = new Game(buildModel(data, { responses: allUnknown }), mulberry32(1));
  while (game.state === 'ask') {
    assert.ok(game.question >= 0);
    game.answer(UNK);
  }
  assert.ok(game.answers.length >= LIMITS.minQ);
});

test('予想を何度も訂正されたら、その2部を見分ける質問を優先する。判定自体に過去の外れを足さない', () => {
  const sample = {
    CLUBS: [{ id: 'a', prior: 0.6 }, { id: 'b', prior: 0.2 }, { id: 'c', prior: 0.2 }],
    QUESTIONS: [
      { id: 'seec', p: [0.9, 0.9, 0.1], w: 1 },
      { id: 'seeb', p: [0.9, 0.1, 0.9], w: 1 },
    ],
  };
  const before = buildModel(sample);
  const after = buildModel(sample, { mistakes: { a: { b: 50 } } });
  const post = posterior(before, []);
  const [first, second] = rankQuestions(before, post, []);
  close(first.score, second.score);
  const [best, next] = rankQuestions(after, post, []);
  assert.equal(best.q, 1);
  assert.ok(best.score > next.score + 0.01);
  assert.deepEqual(posterior(after, [{ q: 1, a: YES }]), posterior(before, [{ q: 1, a: YES }]));
  const excluded = posterior(before, [], [1]);
  assert.deepEqual(rankQuestions(after, excluded, []), rankQuestions(before, excluded, []));
});

test('担当によって答えが分かれる体験は控えめに見積もり、集まった実測値はそのまま混ぜる', () => {
  const fixture = {
    CLUBS: [{ id: 'a', prior: 1 }, { id: 'b', prior: 1 }, { id: 'c', prior: 1 }],
    QUESTIONS: [{ id: 'q', p: [0.02, 0.5, 0.98], w: 1 }],
  };
  const base = buildModel(fixture);
  close(base.p[0], 0.02);
  assert.ok(base.p[1] < 0.4 && base.p[1] > 0.3);
  assert.ok(base.p[2] > 0.95 && base.p[2] < 0.98);
  const learned = buildModel(fixture, { cells: { q: { b: [18, 6] } } });
  close(learned.p[1], (base.p[1] + 0.75) / 2);
  close(learned.p[0], base.p[0]);
  close(learned.p[2], base.p[2]);
});

test('壊れた集計を渡されても、手で置いた値で動く', () => {
  const m = buildModel(data, {
    cells: { window: { takkyu: ['x', -5], nope: [1, 1] }, nope: {} }, clubs: { takkyu: [NaN], zzz: [9, 9] },
    responses: { window: ['x', -10] }, mistakes: { takkyu: { nope: 200, tennis: -1, takkyu: 30 } },
  });
  for (const v of m.p) assert.ok(v > 0 && v < 1);
  close(m.prior.reduce((a, b) => a + b, 0), 1);
  assert.deepEqual(m.answerRate, model.answerRate);
  assert.deepEqual(m.mistakes, model.mistakes);
});
