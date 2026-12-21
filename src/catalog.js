// 投稿された文字列をそのまま配らない。部活名と一致したときだけ、こちらで用意した表記に引き直す。
// これは名前と、まだ回答のない質問で参考にする部活の表。正解を教わるまで予想には入れない。
import { CLUBS, NEAR, QUESTIONS, OTHER_MAX } from '../public/data.js';
import { fold, makeFinder, nameKeys } from '../public/names.js';

// NEAR 以外の活動名。知らない名前の記録も plays に残るので、ここに追加して再集計できる。
const activities = [
  ['馬術 馬場馬術 障害馬術', 'tozan rikujo kyudo'],
  ['自転車 自転車競技 サイクリング 競輪 一輪車', 'rikujo ski'],
  ['ボート カヌー ヨット カヤック 漕艇 サーフィン セーリング ダイビング 水上スキー フィンスイミング', 'suiei tozan'],
  ['釣り 魚釣り 磯釣り', 'tozan seibutsu'],
  ['クライミング ボルダリング ワンダーフォーゲル', 'tozan taiso'],
  ['チアリーディング 新舞踊 ジャグリング 大道芸', 'cheer dance taiso'],
  ['弓術 古武道 太極拳 カンフー 護身術', 'karate judo kendo'],
  ['アームレスリング 重量挙げ ウエイトリフティング 筋トレ トレーニング', 'judo sumo rikujo'],
  ['スケートボード ローラースケート ローラーホッケー', 'ski hockey'],
  ['ソフトホッケー フロアボール ユニホック ポロ クリケット', 'hockey yakyu'],
  ['フラッグフットボール タッチラグビー アルティメット フライングディスク', 'rugby soccer'],
  ['キックベース セパタクロー インディアカ バウンドテニス ボッチャ ペタンク ボウリング', 'volley softball tennis'],
  ['総合運動 スポーツ レクリエーション 体力づくり', 'rikujo basket volley'],
  ['数学 算数 パズル クイズ 数理 暗算 そろばん 珠算', 'shogi karuta pc'],
  ['歴史 地理 歴史研究 郷土研究 考古学 社会科 史学 民俗学 古典 漢字 国語 哲学', 'bungei shimbun tetsudo'],
  ['古生物 化石 海洋 水生生物 水産 アクアリウム 園芸科学 バイオ', 'seibutsu kagaku'],
  ['理数 理科学 工学 化学実験 天体観測 電気通信 工作 木工 木工芸 建築 ラジコン ドローン 航空 宇宙科学', 'kagaku gijutsu robot'],
  ['情報処理 パソコン研究 競技プログラミング マイコン研究 コンピュータ科学 人工知能 AI ゲーム開発', 'pc robot'],
  ['アニメ アニメーション イラスト 文芸創作 文学 小説 絵本 創作 漫画研究', 'manga bungei bijutsu'],
  ['絵画 油絵 水彩 水彩画 日本画 造形 美術工芸 切り絵 折り紙 切手収集 手品 マジック', 'bijutsu shugei'],
  ['漫才 コント 映画研究 ドラマ制作 ビデオ制作 映画制作 放送劇 声優 アナウンス', 'engeki hoso'],
  ['ピアノ 弦楽 弦楽合奏 バイオリン クラシックギター オカリナ ハーモニカ ハープ', 'kangen suisogaku'],
  ['打楽器 ドラム 琴曲 邦楽 民族音楽 郷土芸能 伝統芸能 神楽 能楽 雅楽', 'taiko koto'],
  ['合唱奏 コーラス研究 ゴスペル ボーカル 作曲 音楽制作 DTM', 'gassho keion pc'],
  ['調理 製菓 お菓子作り スイーツ研究 パン 料理研究 食物 紅茶 コーヒー', 'ryori kateika'],
  ['洋裁 和裁 裁縫 編み物 ハンドメイド 生活 生活研究', 'shugei kateika'],
  ['福祉 社会福祉 国際理解 国際協力 環境保全 防災 JRC ユニセフ', 'volunteer eigo'],
  ['生徒会 図書委員 放送委員 新聞委員 文化委員', 'shimbun hoso volunteer'],
];

const synonyms = new Map([
  ['乗馬', '馬術'], ['物理学', '物理'], ['飛込', '飛び込み'], ['シンクロ', 'アーティスティックスイミング'],
  ['スノボ', 'スノーボード'], ['アメリカンフットボール', 'アメフト'], ['ししゅう', '刺繍'],
  ['縄跳び', 'なわとび'], ['将棋囲碁', '囲碁将棋'], ['華茶道', '茶華道'], ['茶道華道', '茶華道'], ['華道茶道', '茶華道'],
  ['クイズ研究', 'クイズ'], ['ボーリング', 'ボウリング'],
]);

const known = new Set(CLUBS.flatMap(nameKeys));
const find = makeFinder(CLUBS, NEAR);

// 初期候補に移った部の旧ID。回答、共有リンク、あるあるで同じ対応を使う。
const promoted = [
  '地学 地質 地球科学 陶芸 映画 ハンドベル ギター フォークギター 少林寺拳法 少林寺 レスリング フェンシング 水球',
  'スケート スピードスケート フィギュアスケート ラクロス バトン バトントワリング バトントワラー 図書 ディベート 落語',
  '手話 ボート 漕艇 数学 クイズ 歴史 歴史研究 史学 映画研究 映画制作 クラシックギター',
];
const formerIds = new Map();
const renamed = new Map();
for (const name of promoted.join(' ').split(' ')) {
  const club = CLUBS[find(name, true).ids[0]];
  formerIds.set('club:' + name + '部', club.id);
  for (const key of nameKeys(club)) renamed.set(key, club.id);
}
const byName = new Map();
const additions = new Map();
for (const [names, near] of [...NEAR, ...activities]) {
  for (const word of names.split(' ')) {
    if (known.has(fold(word)) || synonyms.has(word)) continue;
    const name = /団$|会$|委員$/.test(word) ? word : word + '部';
    const id = 'club:' + name;
    const club = { id, name, near: near.split(' ') };
    additions.set(id, club);
    byName.set(fold(word), club);
  }
}
for (const [alias, word] of synonyms) {
  const club = byName.get(fold(word));
  if (club) byName.set(fold(alias), club);
}

// 端末の確率表の展開や部名の正規化を、Worker の起動時に繰り返さない。
// Node ではこの定義を直接使い、Wrangler はビルド時にこの値を書き出した JSON を読む。
export default {
  CLUBS: CLUBS.map(({ id, name, kana, aliases }) => ({ id, name, kana, aliases })),
  NEAR, OTHER_MAX, questionIds: QUESTIONS.map((q) => q.id),
  formerIds: [...formerIds], renamed: [...renamed], additions: [...additions.values()],
  byName: [...byName].map(([key, club]) => [key, club.id]),
};
