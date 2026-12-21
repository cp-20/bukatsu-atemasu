import test from 'node:test';
import assert from 'node:assert/strict';
import * as data from '../public/data.js';
import { buildModel, mulberry32, YES, NO } from '../public/engine.js';
import { simulate, simulateLearning, orderStats } from '../scripts/lib/sim.mjs';

// 仮想の回答者での値。実際の人での的中率ではない (それは記録した回答で測る)。
// ここで守るのは「質問を直したら当たらなくなった・質問数が伸びた」に気づくこと。
const model = buildModel(data);

test('質問ごとに答えやすさが違うとき、学習に使っていない人にも少ない質問で当てられる', () => {
  const [before, after] = simulateLearning(data, { n: 800, checkpoints: [0, 2000] });
  assert.ok(after.skipped < before.skipped, '△が減る');
  assert.ok(after.asked < before.asked, '判定までの質問が減る');
  assert.ok(after.hit1 > before.hit1 && after.hit12 >= before.hit12, '初回の的中率が上がり、追試込みでも下がらない');
});

test('雑談から入り、別の人にも「もう一度」にも同じ並びを出しすぎない', () => {
  const { positions, direct, first, fresh, again, sameTopic, longNo } = orderStats(model);
  assert.ok(positions[0].length >= 15, `1問目が${positions[0].length}種類`);
  for (const [i, list] of positions.slice(0, 3).entries()) {
    assert.ok(list[0].rate <= 0.15, `${i + 1}問目の最多 ${list[0].label} ${list[0].rate}`);
  }
  assert.ok(direct <= 0.05, `最初の3問での直接の質問 ${direct}`);
  assert.ok(sameTopic[YES] > sameTopic[NO], '「はい」のときのほうが、同じ話題を続けやすい');
  assert.ok(longNo <= 0.10, `×が5問以上続いた回の割合 ${longNo}`);
  assert.ok(fresh.sameFirst <= 0.10 && fresh.overlap5 <= 0.25, JSON.stringify(fresh));
  assert.ok(again.sameFirst <= 0.01 && again.overlap5 <= 0.20, JSON.stringify(again));
  for (const key of ['hit1', 'hit12']) assert.ok(first[key] - again[key] < 0.02, `${key} ${first[key]} → ${again[key]}`);
  for (const key of ['asked1', 'asked']) assert.ok(again[key] - first[key] < 1, `${key} ${first[key]} → ${again[key]}`);
});

test('表どおりなら、平均9問以内で1回目95%以上、追試まで99%以上当たる', () => {
  const r = simulate(model, data, mulberry32(1), { n: 400 });
  assert.ok(r.hit1 >= 0.95, `1回目の的中 ${r.hit1.toFixed(3)}`);
  assert.ok(r.hit12 >= 0.99, `追試までの的中 ${r.hit12.toFixed(3)}`);
  assert.ok(r.asked <= 9, `平均 ${r.asked.toFixed(2)}問`);
  for (const row of r.rows) {
    assert.ok(row.hit1 >= 0.6, `${row.name}: 1回目の的中 ${row.hit1.toFixed(3)}`);
    assert.ok(row.hit12 >= 0.9, `${row.name}: 追試までの的中 ${row.hit12.toFixed(3)}`);
  }
});

test('答えがずれても、平均10.5問以内で1回目90%以上、追試まで97%以上当たる', () => {
  const r = simulate(model, data, mulberry32(2), { n: 400, noise: 1, unk: 0.08 });
  assert.ok(r.hit1 >= 0.9, `1回目の的中 ${r.hit1.toFixed(3)}`);
  assert.ok(r.hit12 >= 0.97, `追試までの的中 ${r.hit12.toFixed(3)}`);
  assert.ok(r.asked <= 10.5, `平均 ${r.asked.toFixed(2)}問`);
  assert.ok(r.top8 === null || r.top8 >= 0.8, `2回外れた人の正解が上位8つに入る割合 ${r.top8}`);
  assert.equal(r.top8 === null, r.rows.every((row) => row.misses === 0));
});

test('答えが大きくずれても、1回目85%以上、追試まで95%以上当たる', () => {
  const r = simulate(model, data, mulberry32(3), { n: 400, noise: 1.6, unk: 0.12 });
  assert.ok(r.hit1 >= 0.85, `1回目の的中 ${r.hit1.toFixed(3)}`);
  assert.ok(r.hit12 >= 0.95, `追試までの的中 ${r.hit12.toFixed(3)}`);
});
