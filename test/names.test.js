// 打ちこまれた部活の名前を、収録している部活に結びつける。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CLUBS, NEAR } from '../public/data.js';
import { fold, makeFinder, nameKeys } from '../public/names.js';

const findClubs = makeFinder(CLUBS, NEAR);

const ids = (text) => findClubs(text)?.ids.map((c) => CLUBS[c].id) ?? null;
const same = (text) => {
  const found = findClubs(text);
  return found?.same ? CLUBS[found.ids[0]].id : null;
};

test('これまで別の呼び名として表に書いていた名前は、表から外したあとも同じ部活として読める', () => {
  // 前後のことばを外せば読める名前 (男子バスケ・将棋同好会など) は、表に書かない。読めなくなっていないかを、もとの表で確かめる
  const rows = JSON.parse(readFileSync(new URL('./fixtures/names.json', import.meta.url), 'utf8'));
  assert.ok(rows.length >= 400);
  for (const [id, name] of rows) assert.equal(same(name), id, name);
});

test('書き方のちがい (全角・かな・長音・記号・旧字) を同じ名前として読む', () => {
  for (const [a, b] of [['ﾊﾞｽｹ', 'ばすけ'], ['サッカー', 'さっかー'], ['Ｅ．Ｓ．Ｓ', 'ess'], ['バレー', 'バレ-'],
    ['劍道', '剣道'], ['文藝', '文芸'], ['ヴァイオリン', 'バイオリン'], ['美術・工芸', '美術工芸'], [' 吹奏楽 ', '吹奏楽']]) {
    assert.equal(fold(a), fold(b), `${a} と ${b}`);
  }
  assert.notEqual(fold('バレー'), fold('バレエ'));
});

test('名前・読み・別の呼び名は、同じ部活として受けとる', () => {
  const cases = {
    野球部: 'yakyu', やきゅう: 'yakyu', ブラバン: 'suisogaku', ブラスバンド部: 'suisogaku', ばすけ: 'basket', ﾊﾞｽｹｯﾄﾎﾞｰﾙ: 'basket',
    PC部: 'pc', パソコン: 'pc', 'E.S.S': 'eigo', 帰宅部: 'kitaku', テーブルテニス: 'takkyu', サッカー: 'soccer',
    漕艇部: 'rowing', ボート部: 'rowing', 少林寺拳法部: 'shorinji', 水球部: 'waterpolo', 女子ラクロス部: 'lacrosse',
    レスリング部: 'wrestling', フェンシング部: 'fencing', バトントワーリング部: 'baton', スケート部: 'skate',
    数学部: 'math', クイズ研究会: 'quiz', 歴史研究部: 'history', 地学部: 'earth', 映画制作部: 'film',
    ディベート部: 'debate', クラシックギター部: 'guitar', ハンドベル部: 'bell', 陶芸部: 'pottery',
    手話部: 'sign', 図書部: 'library', 落語研究会: 'rakugo',
  };
  for (const [text, id] of Object.entries(cases)) assert.equal(same(text), id, text);
});

test('前後に付いたことば (男子・元・同好会・委員会・でした) を外して読む', () => {
  const cases = {
    男子バスケットボール部: 'basket', 女子バレー部: 'volley', 元サッカー部: 'soccer', 中学サッカー部: 'soccer', 将棋クラブ: 'shogi',
    天文研究会: 'tenmon', 放送委員会: 'hoso', 放送局: 'hoso', 卓球部でした: 'takkyu', 美術部に入ってました: 'bijutsu',
    吹奏楽部員: 'suisogaku', 写真サークル: 'shashin', 軟式野球部: 'yakyu', 陸上部長距離: 'rikujo',
  };
  for (const [text, id] of Object.entries(cases)) assert.equal(same(text), id, text);
});

test('かっこや区切りで分かれた名前は、読めるところから読む', () => {
  assert.equal(same('科学部 (物理班)'), 'kagaku');
  assert.equal(same('吹奏楽部/パーカッション'), 'suisogaku');
  assert.equal(same('物理部 (実質パソコン部)'), 'pc');
  assert.equal(same('バスケ部のキャプテン'), 'basket');
  assert.equal(same('中学ではハンドボールをやってた'), 'handball');
});

test('収録していない名前でも、近い部活があれば候補にあげる', () => {
  // 候補が1つでも、同じ部活とはみなさない (打ちこまれた名前のまま見せる)
  const cases = {
    物理部: ['kagaku', 'gijutsu', 'robot', 'pc'],
    '物理部 (電気部)': ['kagaku', 'gijutsu', 'robot', 'pc'],
    電気部: ['gijutsu', 'robot', 'pc', 'kagaku'],
    電子工作部: ['gijutsu', 'robot', 'pc', 'kagaku'],
    音楽部: ['gassho', 'suisogaku', 'kangen', 'keion'],
    囲碁将棋部: ['shogi', 'igo'],
    '囲碁・将棋部': ['shogi', 'igo'],
    茶華道部: ['sado', 'kado'],
    フットサル部: ['soccer'],
    リコーダー部: ['kangen', 'suisogaku'],
    マーチングバンド部: ['suisogaku'],
    合気道部: ['karate', 'judo'],
    科学技術部: ['kagaku', 'gijutsu'],
  };
  for (const [text, want] of Object.entries(cases)) {
    const found = findClubs(text);
    assert.ok(found, `${text} が読めない`);
    assert.equal(found.same, false, `${text} を同じ部活とみなしている`);
    assert.deepEqual([...ids(text)].sort(), [...want].sort(), text);
  }
});

test('近い部活のない名前は、知らない部活のままにする', () => {
  for (const text of ['馬術部', 'ヨット部', 'そろばん部', '防災部', '生徒会', 'あ', '部', '', 'pcr', 'xyz']) {
    assert.equal(findClubs(text), null, text);
  }
});

test('短い呼び名は、長い名前の一部として拾わない', () => {
  // 「ハンド」「ソフト」「バンド」「劇」「碁」が、別の名前の中にあっても反応しない
  assert.deepEqual(ids('ハンドベル'), ids('ハンドベル部'));
  assert.equal(same('ソフトテニス部'), 'tennis');
  assert.equal(same('新体操部女子'), 'shintaiso');
  assert.equal(findClubs('劇団四季が好き')?.same ?? false, false);
  assert.equal(findClubs('囲碁部')?.same, true);
});

test('呼び名の表に、食い違いがない', () => {
  // 同じ読み方になる名前が2つの部活にあると、どちらか決められない
  const owner = new Map();
  for (const [index, club] of CLUBS.entries()) {
    for (const key of nameKeys(club)) {
      assert.ok(key, `${club.id}: 空の名前がある`);
      assert.ok(!owner.has(key) || owner.get(key) === index, `「${key}」が ${CLUBS[owner.get(key)]?.id} と ${club.id} の両方にある`);
      owner.set(key, index);
    }
  }
  const clubIds = new Set(CLUBS.map((c) => c.id));
  const seen = new Set();
  for (const [names, clubs] of NEAR) {
    for (const id of clubs.split(' ')) assert.ok(clubIds.has(id), `近い部活の表に、知らない部活 ${id} がある`);
    assert.equal(new Set(clubs.split(' ')).size, clubs.split(' ').length, `${names}: 同じ部活を2度書いている`);
    for (const name of names.split(' ')) {
      const key = fold(name);
      assert.ok(key.length >= 2, `${name}: 短すぎる`);
      assert.ok(!owner.has(key), `「${name}」は ${CLUBS[owner.get(key)]?.id} の呼び名と重なる`);
      assert.ok(!seen.has(key), `「${name}」が近い部活の表に2度ある`);
      seen.add(key);
    }
  }
});
