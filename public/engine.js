// 推論と遊びの進行。DOM に触らないので、ブラウザ・Node のテスト・シミュレーションで同じものを使う。
//
// 仕組み: 単純ベイズ。部活ごとの事前確率に、各回答の尤度 (その部活の人が「はい」と答える割合) を掛ける。
// 次の質問は、答えを聞くと候補を絞れるもの (期待情報利得が大きいもの) の中から、直前の話題と見込みをもとに選ぶ。

export const YES = 1;
export const NO = 0;
export const UNK = -1;

export const LIMITS = {
  minQ: 5, // これより少ない質問では判定しない
  maxQ: 20, // 1回目の判定までの上限
  focusAt: 0.18, // 1番手を有力候補とみて、ほかの部活との違いを確かめ始める
  stopAt: 0.925, // 1番手の確率がこれを超えたら判定する
  extraQ: 3, // 外れたあとの追試で足す質問の上限
  retryAt: 0.98, // 1度外した後は、残った1番手がほぼ確実になるまで追試を続ける
  minGain: 0.004, // これより絞れない質問しか残っていなければ打ち切る (ビット)
  sure: 0.98, // 1番手の確率がこれを超えたら、確かめの質問も省く
  decisive: 0.16, // これ以上絞れる質問が残っているうちは、確率が高くても判定しない (ビット)
};

// 押しまちがいなどで、どちらの答えも最低2%は残す。学校ごとの差は下の表で別に見込む。
const NOISE = 0.02;
// 人数比が70倍ある剣道となぎなたでも、少ない部を早々に消さずに違いを確かめる。
// 事前オッズは初回に0.4乗、残り3問の追試では0.5乗。正解を聞く札は元の人数比で並べる。
// 集計やシミュレーションでの人数比は変えない。
const priorPower = (misses) => [0.4, 0.5, 1][misses] ?? 1;
// 実測値と手で置いた割合を混ぜるときの、手で置いた割合の重み (回答の件数に換算)。
const CELL_WEIGHT = 24;
const PRIOR_WEIGHT = 400;

/** 種から決まる乱数。テストと画面確認で同じ進行を再現するために使う。 */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const count = (v) => (Number.isFinite(v) && v > 0 ? v : 0);

// 部ではやっていても、自分の担当からは外れることがある。初期値だけ、答えが割れるほど
// 「はい」を控えめに見積もる。割り引く比率は v(1-v) で、50%のときに最大の25%。
// すでに個人差を含む実測値は割り引かない。2%の下限も重ねて足さない。
function estimate(v) {
  return Math.max(NOISE, v - v * v * (1 - v));
}

// ほとんどの質問で、該当しない部に同じ2%を置いている。出題時はこの値との差だけ足す。
const common = estimate(0.02);
const commonEntropy = entropy(common);

/**
 * 定義と、集まった回答の集計 (あれば) から、推論に使う表を作る。
 * learned は Worker の集計。古い集計にない項目は回答がまだないものとして扱う。
 */
export function buildModel({ CLUBS: base, QUESTIONS }, learned = null) {
  // 教わった部活は、既存の添字を変えず末尾に足す。この回の表だけを作り替える。
  const extra = (learned?.additions ?? []).filter((c) => count(learned.clubs?.[c.id]?.[0]));
  const templates = extra.map((c) => base.flatMap((b, i) => c.near.includes(b.id) ? [i] : []));
  const CLUBS = extra.length ? base.concat(extra) : base;
  const C = CLUBS.length;
  const Q = QUESTIONS.length;

  // 具体的な経験に○なら前提も○、前提に×なら具体的な経験も×。逆は決めつけない。
  const implied = [new Map(), new Map()];
  QUESTIONS.forEach(({ implies }, q) => {
    if (!implies) return;
    const general = QUESTIONS.findIndex((other) => other.id === implies);
    if (general < 0) return; // 一部の質問だけで比較する場合
    implied[YES].set(q, [general]);
    if (!implied[NO].has(general)) implied[NO].set(general, []);
    implied[NO].get(general).push(q);
  });

  const seen = CLUBS.map((c) => count(learned?.clubs?.[c.id]?.[0]));
  const seenTotal = seen.reduce((a, b) => a + b, 0);
  const priorSum = base.reduce((a, c) => a + c.prior, 0);
  const prior = CLUBS.map((c, i) => (PRIOR_WEIGHT * ((c.prior ?? 0) / priorSum) + seen[i]) / (PRIOR_WEIGHT + seenTotal));

  // この部活と予想したうち、実際にはどの部活だったか。数件の取り違えには引きずられないようにする。
  const index = new Map(CLUBS.map((club, i) => [club.id, i]));
  const mistakes = CLUBS.map(({ id }) => {
    const wrong = Object.entries(learned?.mistakes?.[id] ?? {})
      .filter(([other, n]) => other !== id && index.has(other) && count(n));
    const total = CELL_WEIGHT + count(learned?.clubs?.[id]?.[1]) + wrong.reduce((sum, [, n]) => sum + n, 0);
    return wrong.map(([other, n]) => [index.get(other), n / total]);
  });

  const answerRate = new Float64Array(Q);
  // 約8割を占める2%のセルは先に埋める。学習済みのセルと新しい部活は下で上書きする。
  const p = new Float64Array(Q * C).fill(common);
  const differences = []; // 質問ごとに [部の番号, ○の割合の差, 答えのエントロピーの差] を並べる
  const lyes = new Float64Array(Q * C).fill(Math.log(common));
  const lno = new Float64Array(Q * C).fill(Math.log(1 - common));
  QUESTIONS.forEach((q, qi) => {
    const offset = qi * C;
    const diff = [];
    const cells = learned?.cells?.[q.id];
    const responses = learned?.responses?.[q.id];
    const answered = CELL_WEIGHT + count(responses?.[0]);
    answerRate[qi] = answered / (answered + count(responses?.[1]));
    let mean;
    for (let c = 0; c < C; c++) {
      const cell = cells?.[CLUBS[c].id];
      if (!cell && c < base.length && q.p[c] === 0.02) continue;
      const y = count(cell?.[0]);
      const n = count(cell?.[1]);
      // 先に初期の部活を計算しておき、新しい部活には似た部活の学習後の平均を1件分だけ借りる。
      const group = c >= base.length && templates[c - base.length];
      let initial;
      if (!group) initial = estimate(q.p[c]);
      else if (group.length) initial = group.reduce((sum, i) => sum + p[offset + i], 0) / group.length;
      else initial = mean ??= base.reduce((sum, _, i) => sum + p[offset + i], 0) / base.length;
      const weight = group ? 1 : CELL_WEIGHT;
      const observed = y + n ? (weight * initial + y) / (weight + y + n) : initial;
      const e = Math.max(NOISE, Math.min(1 - NOISE, observed));
      p[offset + c] = e;
      lyes[offset + c] = Math.log(e);
      lno[offset + c] = Math.log(1 - e);
      if (e !== common) diff.push(c, e - common, entropy(e) - commonEntropy);
    }
    differences.push(diff);
  });

  const groups = new Map();
  for (const [i, { x }] of QUESTIONS.entries()) {
    if (!x) continue;
    if (!groups.has(x)) groups.set(x, []);
    groups.get(x).push(i);
  }
  const siblings = QUESTIONS.map(({ x }) => groups.get(x));
  const logPrior = prior.map(Math.log);
  return { clubs: CLUBS, questions: QUESTIONS, C, Q, prior, logPrior, p, lyes, lno, differences, answerRate, mistakes, implied, siblings };
}

/** answers: [{ q: 質問の番号, a: YES | NO | UNK }]。excluded: 外れと分かった部活の番号。 */
export function posterior(model, answers, excluded = [], power = 1) {
  const { C, logPrior, lyes, lno } = model;
  const lp = new Float64Array(C);
  for (let c = 0; c < C; c++) lp[c] = logPrior[c] * power;
  for (const { q, a } of answers) {
    if (a === UNK) continue;
    const row = a === YES ? lyes : lno;
    const off = q * C;
    for (let c = 0; c < C; c++) lp[c] += row[off + c];
  }
  for (const c of excluded) lp[c] = -Infinity;
  let max = -Infinity;
  for (let c = 0; c < C; c++) if (lp[c] > max) max = lp[c];
  let sum = 0;
  for (let c = 0; c < C; c++) {
    lp[c] = Math.exp(lp[c] - max);
    sum += lp[c];
  }
  for (let c = 0; c < C; c++) lp[c] /= sum;
  return lp;
}

export function argmax(arr) {
  let best = 0;
  for (let i = 1; i < arr.length; i++) if (arr[i] > arr[best]) best = i;
  return best;
}

// NOISE を混ぜたあとの二択なので、v は必ず0より大きく1より小さい。
function entropy(v) {
  return -v * Math.log2(v) - (1 - v) * Math.log2(1 - v);
}

// 出題のときだけ、今の有力候補とよく取り違えた部活を重く見て、両者の違いを確かめる。
// 見込みに比例して最大2倍まで。すでに外れた候補は0のまま、判定用の確率も変えない。
function comparison(model, post) {
  const lead = argmax(post);
  const rivals = model.mistakes[lead];
  if (post[lead] < LIMITS.focusAt || !rivals.length) return post;
  const weights = post.slice();
  let total = 1;
  for (const [i, rate] of rivals) {
    const extra = Math.min(post[i] * rate, post[lead] - post[i]);
    weights[i] += extra;
    total += extra;
  }
  for (let i = 0; i < weights.length; i++) weights[i] /= total;
  return weights;
}

/** 質問ごとの期待情報利得を求める。出題時は、今は聞かない話題の計算を省く。 */
function eachChoice(model, post, answers, opening, skipTopic, visit) {
  const { Q, differences, questions, answerRate, siblings } = model;
  const weights = comparison(model, post);
  const skip = new Uint8Array(Q);
  for (const { q, a } of answers) {
    skip[q] = 1;
    if (a === UNK) continue;
    if (siblings[q]) for (const other of siblings[q]) skip[other] = 1;
    const implied = model.implied[a].get(q);
    if (implied) for (const other of implied) skip[other] = 1;
  }
  for (let qi = 0; qi < Q; qi++) {
    const question = questions[qi];
    if (skip[qi] || (opening && question.direct) || question.topic === skipTopic) continue;
    // 相互情報量は、部活と答えを入れ替えて計算しても同じ。
    // H(答え) - H(答え | 部活) なら、部活ごとの対数を毎回計算せずに済む。
    // weights の合計は1なので、共通分は一度だけでよい。学習で変わった値も差分に含む。
    let py = common;
    let conditional = commonEntropy;
    const diff = differences[qi];
    for (let i = 0; i < diff.length; i += 3) {
      const weight = weights[diff[i] | 0]; // 3つ組の先頭だけは配列の添字
      py += weight * diff[i + 1];
      conditional += weight * diff[i + 2];
    }
    // △のときは候補を絞れないので、○か×をもらえる割合を掛ける。
    const gain = Math.max(0, entropy(py) - conditional) * answerRate[qi];
    visit(qi, gain, py);
  }
}

/** 出題前の素点。テストや集計で、話題による調整とは別に比較できる。 */
export function rankQuestions(model, post, answers) {
  const out = [];
  eachChoice(model, post, answers, false, null, (q, gain, py) => {
    out.push({ q, gain, score: gain * model.questions[q].w, py });
  });
  return out.sort((a, b) => b.score - a.score);
}

/** まず思い出を聞き、見当がついたら「はい」になりそうなことを確かめる。 */
function pickQuestion({ model, answers, rng, recent }, post, scores, sharp = false) {
  const opening = answers.length < 3;
  const last = answers.at(-1);
  const prev = answers.at(-2);
  const topic = last && model.questions[last.q].topic;
  let no = 0;
  for (let i = answers.length - 1; i >= 0 && answers[i].a === NO; i--) no++;
  const change = no >= 2 || (prev && model.questions[prev.q].topic === topic);
  const lead = argmax(post);
  const minGain = answers.length < LIMITS.minQ ? 0 : LIMITS.minGain;
  let best = -1, bestScore = -1, bestGain = 0;
  // 1問ごとに全候補のオブジェクトを作らず、この回の得点だけを残す。
  if (!sharp) scores.fill(-1);
  eachChoice(model, post, answers, opening, change ? topic : null, (q, gain, py) => {
    if (gain < minGain) return;
    let score = gain;
    // 最後の確かめと追試は、残る候補の区別を優先する。
    if (!sharp) {
      score *= model.questions[q].w;
      if (topic && model.questions[q].topic === topic) score *= last.a === YES ? 1.2 : 0.85;
      // 見当がついたらその部らしいことを聞く。×が3つ続いたら一度その見立てを離れ、
      // 残る候補の多くに共通する経験を探す。×が続くほど「はい」になりやすさを重く見る。
      if (!opening && post[lead] >= LIMITS.focusAt && no < 3) score *= 1.3 + model.p[q * model.C + lead];
      else if (no >= 2) score *= (0.15 + py) ** Math.min(no + 1, 4);
      // 「もう一度」の出だしは変える。後半はその部の決め手をもう一度聞けるようにする。
      if (recent.has(q)) score *= opening ? 0.35 : 0.8;
      scores[q] = score;
    }
    if (score > bestScore) {
      best = q;
      bestScore = score;
      bestGain = gain;
    }
  });
  if (best < 0 || sharp) return { q: best, gain: bestGain };

  // 序盤は広く選び、見当がつくにつれて有力な質問に絞る。
  const cutoff = bestScore * (opening ? 0.6 : post[lead] < LIMITS.focusAt ? 0.88 : 0.92);
  let total = 0;
  for (let q = 0; q < scores.length; q++) {
    if (scores[q] >= cutoff) total += scores[q] ** 3;
  }
  let t = rng() * total;
  for (let q = 0; q < scores.length; q++) {
    if (scores[q] < cutoff) continue;
    t -= scores[q] ** 3;
    if (t <= 0) return { q };
  }
  return { q: best };
}

const logit = (v) => {
  const x = Math.min(Math.max(v, 1e-12), 1 - 1e-12);
  return Math.log(x / (1 - x));
};

/**
 * 決め手。その回答だけを聞いたときの上がり幅と、ほかの全てを聞いたあとでの上がり幅を
 * 同じ重みで見る (対数オッズの差)。その部らしさと、似た部との区別の両方を拾う。
 */
export function clinchers(model, answers, club, excluded = [], k = 3) {
  const power = priorPower(excluded.length);
  const logOdds = (subset) => logit(posterior(model, subset, excluded, power)[club]);
  const before = logOdds([]);
  const full = logOdds(answers);
  const out = [];
  answers.forEach((ans, i) => {
    if (ans.a === UNK) return;
    const without = answers.filter((_, j) => j !== i);
    const delta = full - logOdds(without);
    if (delta > 0.05) out.push({ q: ans.q, a: ans.a, delta, score: delta + (logOdds([ans]) - before) });
  });
  out.sort((a, b) => b.score - a.score);
  const picked = out.slice(0, k);
  if (picked.length > 1 && picked.every((r) => r.a === NO)) {
    const yes = out.find((r) => r.a === YES);
    // いちばん強い根拠は動かさず、最後の1つに比べて半分以上効いた実体験も添える。
    if (yes && yes.score >= picked.at(-1).score / 2) picked[picked.length - 1] = yes;
  }
  return picked.map(({ q, a, delta }) => ({ q, a, delta }));
}

/**
 * 読み違い。club の人の答えとしては見込みが低いと見ていた回答を、低い順に k 個。
 * 外れたあと、正解の部活について「どこで読み違えたか」を見せるのに使う。
 */
export function surprises(model, answers, club, k = 2, under = 0.25) {
  const out = [];
  for (const { q, a } of answers) {
    if (a === UNK) continue;
    const yes = model.p[q * model.C + club];
    const chance = a === YES ? yes : 1 - yes;
    if (chance < under) out.push({ q, a, chance });
  }
  out.sort((x, y) => x.chance - y.chance);
  return out.slice(0, k);
}

/**
 * 1回の遊びの進行。
 * state: 'ask' (question を出している) → 'guess' (guess を告げている) → 'done' (当たり) / 'giveup' (2回外れ)
 */
export class Game {
  #scores;

  constructor(model, rng = Math.random, recent = []) {
    this.model = model;
    this.rng = rng;
    this.recent = new Set(recent);
    this.answers = [];
    this.guesses = [];
    this.phase = 1; // 2 は追試
    this.phaseStart = 0; // この段階の最初の回答の位置 (これより前には戻れない)
    this.state = 'ask';
    this.#scores = new Float64Array(model.Q);
    this.question = pickQuestion(this, this.post(), this.#scores).q;
    this.guess = -1;
  }

  post() {
    return posterior(this.model, this.answers, this.guesses, priorPower(this.guesses.length));
  }

  /** まだ告げていない部活を、見込みの高い順に並べる。正解を聞くときの並びに使う。 */
  candidates() {
    const post = this.post();
    return [...post.keys()].filter((c) => !this.guesses.includes(c)).sort((a, b) => post[b] - post[a] || a - b);
  }

  /**
   * 正解を聞くときに、札として出す部活。見込みの高い順に、合わせて cover に届くまで (min から max の数) を選ぶ。
   * 残りの部活は名前を打ってもらうので、近そうなものだけに絞る。
   */
  shortlist({ min = 4, max = 8, cover = 0.9 } = {}) {
    const post = this.post();
    const order = this.candidates();
    const total = order.reduce((sum, c) => sum + post[c], 0);
    const list = [];
    let mass = 0;
    for (const c of order) {
      if (list.length >= max || (list.length >= min && mass >= cover * total)) break;
      list.push(c);
      mass += post[c];
    }
    return list;
  }

  /** いま何問目か (1始まり)。 */
  get number() {
    return this.answers.length + 1;
  }

  get canBack() {
    return this.state === 'ask' && this.answers.length > this.phaseStart;
  }

  answer(a) {
    if (this.state !== 'ask') throw new Error('not asking');
    this.answers.push({ q: this.question, a });
    this.#advance();
  }

  /** 直前の回答を取り消し、同じ質問をもう一度出す。 */
  back() {
    if (!this.canBack) return false;
    this.question = this.answers.pop().q;
    return true;
  }

  #advance() {
    const post = this.post();
    const top = post[argmax(post)];
    const n = this.answers.length;
    let next = -1;
    if (this.phase === 1) {
      if (n < LIMITS.maxQ && !(n >= LIMITS.minQ && top >= LIMITS.sure)) {
        const likely = top >= LIMITS.stopAt;
        const pick = pickQuestion(this, post, this.#scores, likely);
        // ほぼ決まっていても、少ない部活と区別できる質問が残っていれば、それを聞いてから判定する
        if (n < LIMITS.minQ || !likely || pick.gain >= LIMITS.decisive) next = pick.q;
      }
    } else if (top < LIMITS.retryAt && n - this.phaseStart < LIMITS.extraQ) {
      next = pickQuestion(this, post, this.#scores, true).q;
    }
    if (next < 0) {
      this.state = 'guess';
      this.guess = argmax(post);
      this.question = -1;
    } else {
      this.question = next;
    }
  }

  /** 告げた部活が当たりかどうかを受け取る。 */
  confirm(ok) {
    if (this.state !== 'guess') throw new Error('not guessing');
    this.guesses.push(this.guess);
    if (ok) {
      this.state = 'done';
      return;
    }
    if (this.guesses.length >= 2) {
      this.state = 'giveup';
      return;
    }
    this.phase = 2;
    this.phaseStart = this.answers.length;
    this.state = 'ask';
    this.guess = -1;
    this.#advance();
  }

  /** 的中: 1 (1回目) / 2 (追試)。外れ: 0。まだ決まっていなければ null。 */
  get hit() {
    if (this.state === 'done') return this.guesses.length;
    if (this.state === 'giveup') return 0;
    return null;
  }

  /** 降参のあとで正解 (club) を教えてもらったとき、その部活にしては意外と見ていた回答。 */
  misreads(club, k = 2) {
    if (this.state !== 'giveup') return [];
    return surprises(this.model, this.answers, club, k);
  }
}
