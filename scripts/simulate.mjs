// 使い方: node scripts/simulate.mjs [人数] [--all] / --order [人数] / --talk 部活id [回数] [--again] [--full]
// 表どおりに答える人と、学校ごとの事情でずれた答えをする人の両方で、的中率と質問数を出す。
import * as data from '../public/data.js';
import { buildModel, mulberry32, YES, NO } from '../public/engine.js';
import { simulate, playOnce, orderStats } from './lib/sim.mjs';

const args = process.argv.slice(2);
const n = Number(args.find((a) => /^\d+$/.test(a)) ?? 400);
const model = buildModel(data);
const pct = (v) => `${(v * 100).toFixed(2).padStart(6)}%`;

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
      if (g.hit) console.log(`   決め手: ${g.clinchers().map((c) => `${c.a === YES ? '○' : '×'}${data.QUESTIONS[c.q].k}`).join(' / ')}`);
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
