// 使い方: node scripts/simulate.mjs [人数] [--all] / --order [人数] / --learn / --talk 部活id [回数] [--again] [--full]
// 学校・役割を決めた仮想回答の再生は --profiles [繰り返し回数] [--development | --roles | --explicit] [--questions=241] [--learn] [--all]
// 表どおりに答える人と、学校ごとの事情でずれた答えをする人の両方で、的中率と質問数を出す。
import { readFileSync } from 'node:fs';
import * as data from '../public/data.js';
import { buildModel, clinchers, mulberry32, LIMITS, YES, NO } from '../public/engine.js';
import { simulate, simulateLearning, playOnce, orderStats } from './lib/sim.mjs';
import { parseProfiles, profileTally, simulateProfiles } from './lib/profiles.mjs';

const args = process.argv.slice(2);
const n = Number(args.find((a) => /^\d+$/.test(a)) ?? 400);
const pct = (v) => `${(v * 100).toFixed(2).padStart(6)}%`;

if (args.includes('--profiles')) {
  const groups = { development: '調整', roles: '担当別の調整', explicit: '全問回答の評価', evaluation: '評価' };
  const selected = Object.keys(groups).filter((name) => args.includes('--' + name));
  if (selected.length > 1) throw new Error('仮想回答者のグループは1つだけ指定してください');
  const file = selected[0] ?? 'evaluation';
  const learn = args.includes('--learn');
  if (file === 'development' && learn) throw new Error('学習した人を評価に含めないよう、--development と --learn は別々に指定してください');
  const load = (name) => parseProfiles(readFileSync(new URL(`./fixtures/${name}.txt`, import.meta.url), 'utf8'), data);
  const people = load(file);
  // 質問の追加による違いだけを比べる。部活の候補、出題上限、回答と乱数の種は変えない。
  const size = Number(args.find((a) => a.startsWith('--questions='))?.slice('--questions='.length) ?? data.QUESTIONS.length);
  const min = LIMITS.maxQ + LIMITS.extraQ;
  if (!Number.isInteger(size) || size < min || size > data.QUESTIONS.length) {
    throw new Error(`使う質問数は${min}〜${data.QUESTIONS.length}問です`);
  }
  const input = { CLUBS: data.CLUBS, QUESTIONS: data.QUESTIONS.slice(0, size) };
  const repeats = Number(args.find((a) => /^\d+$/.test(a)) ?? 16);
  const patterns = new Set(people.map((p) => input.QUESTIONS.map(({ id }) => p.answer(id)).join(',')));
  const group = groups[file];
  console.log(`${group}用の仮想回答者${people.length}人 (先頭${size}問への回答は${patterns.size}通り)。出題順を変えて1人${repeats}回ずつ試し、各人を同じ重みで集計`);
  const report = (label, r) => {
    console.log(`${label} / 初回 ${pct(r.hit1)} / 追試まで ${pct(r.hit12)} / 平均${r.asked.toFixed(2)}問`);
    if (r.offered != null) console.log(`  2回外したうち正解を札から選べた割合 ${pct(r.offered)}`);
  };
  let r = simulateProfiles(buildModel(input), people, { repeats });
  report('学習前', r);
  if (learn) {
    const tally = profileTally(input, load('development'));
    r = simulateProfiles(buildModel(input, tally), people, { repeats });
    report(`別の${tally.n}人が1回ずつ教えた後`, r);
  }
  if (args.includes('--all')) {
    const names = new Map(data.CLUBS.map((c) => [c.id, c.name]));
    for (const row of r.rows) {
      console.log(`${names.get(row.club)} 初回 ${pct(row.hit1)} / 追試まで ${pct(row.hit12)} / 平均${row.asked.toFixed(1)}問 ${row.role}` +
        (row.confusedWith ? ` (取り違えが最多の部 ${row.confusedWith})` : ''));
    }
  }
  process.exit(0);
}

if (args.includes('--learn')) {
  const n = 4000;
  console.log(`学習に使わない仮想の回答者${n}人で比較 (約2割の質問に半数が△と答える設定)`);
  for (const row of simulateLearning(data, { n })) {
    console.log(`学習${row.trained}回 / 1回目の的中 ${pct(row.hit1)} / 追試まで ${pct(row.hit12)} / 平均${row.asked.toFixed(2)}問 (うち△${row.skipped.toFixed(2)}問)`);
  }
  process.exit(0);
}

const model = buildModel(data);
if (args.includes('--order')) {
  const r = orderStats(model, Number(args.find((a) => /^\d+$/.test(a)) ?? 3000));
  const top = (list, count) => list.slice(0, count).map((x) => `${x.label} ${pct(x.rate)}`).join(' / ');
  console.log(`${model.Q}問 / ${model.C}部 / ${r.n}人 / 1回目の判定まで平均${r.asked.toFixed(2)}問`);
  r.positions.forEach((list, i) => console.log(`${i + 1}問目 (${list.length}種類) ${top(list, i ? 4 : 6)}`));
  console.log(`最初の3問 (${r.sequences.length}通り) ${top(r.sequences, 5)}`);
  console.log(`序盤の直接の質問 ${pct(r.direct)} / 最初の5問に登場 ${r.seen5}種類`);
  console.log('○の割合', r.yes.slice(0, 12).map((v) => pct(v)).join(' / '));
  console.log(`同じ話題を続ける割合は○のあと ${pct(r.sameTopic[YES])} / ×のあと ${pct(r.sameTopic[NO])} / ×が5問続く回 ${pct(r.longNo)}`);
  for (const [label, row] of [['1回目', r.first], ['記憶なし', r.fresh], ['もう一度', r.again]]) {
    console.log(`${label} (${r.pairs}組) 1回目の的中 ${pct(row.hit1)} / 追試まで ${pct(row.hit12)} / 平均 ${row.asked1.toFixed(2)}問 (追試込み${row.asked.toFixed(2)}問)`);
    if (row !== r.first) console.log(`  1問目が同じ ${pct(row.sameFirst)} / 5問の重なり ${pct(row.overlap5)} / Jaccard ${pct(row.jaccard)} / 同じ並び ${row.prefix.toFixed(2)}問`);
  }
  process.exit(0);
}

const talk = args.indexOf('--talk');
if (talk >= 0) {
  const ids = args[talk + 1] === 'all' ? data.CLUBS.map((c) => c.id) : [args[talk + 1]];
  for (const id of ids) {
    const truth = data.CLUBS.findIndex((c) => c.id === id);
    if (truth < 0) throw new Error(`知らない部活 ${id}`);
    let recent = [];
    const times = Number(args.find((a) => /^\d+$/.test(a)) ?? 2);
    for (let s = 1; s <= times; s++) {
      const g = playOnce(model, data, truth, mulberry32(s * 7919 + truth), { recent });
      if (args.includes('--again')) recent = g.answers.map((a) => a.q);
      const marks = g.answers.map(({ q, a }) => {
        const question = data.QUESTIONS[q];
        return `${a === YES ? '○' : a === NO ? '×' : '△'}${args.includes('--full') ? data.plain(question.q) : question.k}`;
      });
      if (g.guesses.length === 2) marks.splice(g.phaseStart, 0, `判定「${data.CLUBS[g.guesses[0]].name}」×`);
      const verdict = g.guesses.map((c) => data.CLUBS[c].name).join(' → ');
      console.log(`[${data.CLUBS[truth].name}] ${marks.join(' / ')}  ⇒ ${verdict} (${g.hit ? '的中' : '外れ'})`);
      if (g.hit) {
        const reasons = clinchers(model, g.answers, g.guesses.at(-1), g.guesses.slice(0, -1));
        console.log(`   決め手: ${reasons.map((c) => `${c.a === YES ? '○' : '×'}${data.QUESTIONS[c.q].k}`).join(' / ')}`);
      }
    }
  }
  process.exit(0);
}

for (const [label, opt] of [
  ['表どおりに答える人', { noise: 0, unk: 0 }],
  ['ずれた答えをする人 (ロジットで標準偏差1.0、わからない8%)', { noise: 1.0, unk: 0.08 }],
  ['大きくずれた答えをする人 (標準偏差1.6、わからない12%)', { noise: 1.6, unk: 0.12 }],
]) {
  const r = simulate(model, data, mulberry32(20261221), { n, ...opt });
  console.log(`\n== ${label} / 部活ごとに${n}人`);
  console.log(`全体 (事前確率で重みづけ): 1回目の的中 ${pct(r.hit1)} / 追試までの的中 ${pct(r.hit12)} / 平均 ${r.asked.toFixed(2)}問 (1回目で的中した人は ${r.asked1.toFixed(2)}問)`);
  const min = (key) => r.rows.reduce((a, b) => a[key] <= b[key] ? a : b);
  console.log(`部活別の最低値: 1回目 ${min('hit1').name} ${pct(min('hit1').hit1)} / 追試まで ${min('hit12').name} ${pct(min('hit12').hit12)}`);
  console.log(`2回外れた人のうち正解が上位8つに入る割合: ${r.top8 === null ? '対象なし' : pct(r.top8)}`);
  if (opt.noise === 0 || args.includes('--all')) {
    for (const row of r.rows) {
      console.log(`  ${row.name.padEnd(8, '　')} 1回目 ${pct(row.hit1)}  追試まで ${pct(row.hit12)}  ${row.asked.toFixed(1)}問  ${row.confusedWith ? `まちがえた先: ${row.confusedWith}` : ''}`);
    }
  }
}
