// 打ちこまれた部活の名前を、収録している部活に結びつける。
// 学校ごとに呼び方がちがうので、書き方をそろえ、前後のことばを外し、それでも無ければ近い部活を候補にあげる。
// 部活の表は引数で受けとる (ここで data.js を読むと、ビルドで埋めこむ計算済みの表と二重になる)。

const OLD_KANJI = { 劍: '剣', 藝: '芸', 筝: '箏', 學: '学', 體: '体', 圍: '囲', 將: '将', 棊: '棋', 繪: '絵', 畫: '画', 寫: '写', 眞: '真', 樂: '楽', 鐵: '鉄', 會: '会', 聲: '声', 榮: '栄', 藏: '蔵', 彈: '弾' };
const SMALL_KANA = { ァ: 'ア', ィ: 'イ', ゥ: 'ウ', ェ: 'エ', ォ: 'オ', ッ: 'ツ', ャ: 'ヤ', ュ: 'ユ', ョ: 'ヨ', ヮ: 'ワ', ヵ: 'カ', ヶ: 'ケ' };
const V_SOUND = { ヴァ: 'バ', ヴィ: 'ビ', ヴェ: 'ベ', ヴォ: 'ボ', ヴ: 'ブ' };

/** 書き方のちがいをそろえる (全角と半角、ひらがなとカタカナ、長音、小さいかな、記号、旧字)。 */
export function fold(text) {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60))
    .replace(/ヴ[ァィェォ]?/g, (c) => V_SOUND[c] ?? 'ブ')
    .replace(/[ァィゥェォッャュョヮヵヶ]/g, (c) => SMALL_KANA[c])
    .replace(/[^0-9a-z\u30a1-\u30fa\u3005\u3400-\u9fff]/g, '')
    .replace(/./g, (c) => OLD_KANJI[c] ?? c);
}

// 前後に付くことば。fold() を通したあとの形で比べる
const AFFIX = (words) => words.split(' ').map(fold);
const PREFIXES = AFFIX('元 旧 男女 男子 女子 男 女 中学校 中学 中学の 中学では 中学時代は 硬式 軟式 準硬式 競技 少年 ジュニア');
const SUFFIXES = AFFIX('部 クラブ 同好会 愛好会 研究会 研究部 研究班 研究同好会 研究 サークル 班 団 隊 会 局 委員会 委員 係 部員 所属 出身 男子 女子 '
  + '短距離 長距離 でした です だった だよ に入ってた に入っていた に入ってました に入っていました にいた にいました をやってた をやっていた をしてた をしていた');
const SPLIT = /[()[\]{}<>「」『』【】/|,、。;:=→兼&+]/;

// 途中に出てきた短い名前で別の部活にまとめないように、照合には活動名全体を使う。
export function activityKey(input) {
  const text = input?.normalize('NFKC').trim();
  if (!text || !/^[\p{sc=Han}\p{sc=Katakana}\p{sc=Hiragana}ーa-zA-Z0-9]+$/u.test(text)) return '';
  return fold(text.replace(/(?:同好会|愛好会|クラブ|サークル|部)$/u, ''));
}

// 辞書にない部名の候補。人名だけに見える短い漢字列、団体名、連絡先や文は候補にしない。
export function proposalName(input) {
  const text = input.normalize('NFKC').trim();
  const base = text.replace(/(?:同好会|愛好会|クラブ|サークル|部)$/u, '');
  if (!/^[\p{sc=Han}\p{sc=Katakana}\p{sc=Hiragana}ー]{2,10}$/u.test(base)) return '';
  if (!/[^ー].*[^ー]/u.test(base) || /(..?)\1\1|部|学校|中学|高校|市立|県立|都立|私立|学園|先生|顧問|株式会社|住所|連絡|電話|名前|クン$|サン$|チヤン$|死ネ|シネシネ|殺ス|バカ|馬鹿|ウンコ|セツクス|チンコ|マンコ|エロ|イジメ|自殺|差別|宣伝|広告/.test(fold(base))) return '';
  if (/^\p{sc=Han}{2,4}$/u.test(base) && !/(研究|楽|球|道|術|科学|技|学|芸|操|劇|舞|走|泳|競技|棋|画|詩|工作|工房|制作|創作|文化|活動|観察|同好|演奏)$/.test(base)) return '';
  return base + '部';
}

/** その部活を指す名前の一覧 (名前・読み・別の呼び名)。 */
export function nameKeys(club) {
  const name = fold(club.name);
  return [...new Set([name, name.replace(/部$/, ''), ...(club.kana ? [fold(club.kana)] : []), ...(club.aliases ?? []).map(fold)])];
}

function tablesOf(clubs, nearRows) {
  const same = new Map();
  for (const [index, club] of clubs.entries()) for (const key of nameKeys(club)) same.set(key, [index]);
  const near = new Map();
  for (const [names, ids] of nearRows) {
    const list = ids.split(' ').map((id) => clubs.findIndex((c) => c.id === id));
    for (const name of names.split(' ')) near.set(fold(name), list);
  }
  // 文の中から探すときに使う名前。短いかなだけの名前や英字だけの名前は、ほかのことばの一部と区別がつかない。
  // 「部」まで含めた名前も除く (「囲碁将棋部」の中の「将棋部」を、近い部活の「囲碁将棋」より先に拾ってしまう)
  const full = new Set(clubs.map((club) => fold(club.name)).filter((name) => name.endsWith('部')));
  const findable = (key) => !/^[0-9a-z]+$/.test(key) && !full.has(key) && key.length >= (/^[\u30a1-\u30fa]+$/.test(key) ? 3 : 2);
  const inside = [...same, ...near].filter(([key]) => findable(key)).map(([key, list]) => ({ key, list, same: same.has(key) }));
  return { same, near, inside };
}

/** 前後のことばを外した形を、外した数の少ない順に並べる。 */
function variants(text) {
  const out = new Set([text]);
  for (const v of out) {
    for (const s of SUFFIXES) if (v.length > s.length && v.endsWith(s)) out.add(v.slice(0, -s.length));
    for (const p of PREFIXES) if (v.length > p.length && v.startsWith(p)) out.add(v.slice(p.length));
  }
  return [...out];
}

/**
 * 打ちこまれた名前から部活を探す関数を作る。clubs は部活の一覧、nearRows は近い部活の表 (data.js の CLUBS と NEAR)。
 * 返す関数は、名前を受けとって { ids, same } を返す。ids は clubs の添字。
 * same が true なら、その部活の名前か別の呼び名 (ids は1つ)。
 * false なら収録していない名前で、ids は近い部活の候補。どれにするかは、呼ぶ側が回答から決める。
 * exactOnly なら、文中の部分一致と近い部活は探さない。
 * @returns {(text: string, exactOnly?: boolean) => { ids: number[], same: boolean } | null}
 */
export function makeFinder(clubs, nearRows) {
  let tables;
  return (text, exactOnly = false) => {
    const { same, near, inside } = (tables ??= tablesOf(clubs, nearRows));
    const whole = fold(text);
    // かっこや区切りの外に書いた名前を先に読む
    const parts = [...new Set([whole, ...text.normalize('NFKC').split(SPLIT).map(fold)])].filter(Boolean);
    const forms = parts.flatMap(variants);
    const exact = (table) => table.get(forms.find((form) => table.has(form)));
    const union = (entries) => [...new Set(entries.flatMap(({ list }) => list))];

    // 1. 収録している名前そのもの
    const named = exact(same);
    if (named) return { ids: named, same: true };
    if (exactOnly) return null;
    // 2. 文の中に入っている名前。長い名前の中にある短い名前 (ハンドベルの「ハンド」) は数えない
    const hits = inside.filter(({ key }) => whole.includes(key));
    const alone = hits.filter(({ key }) => !hits.some((other) => other.key.length > key.length && other.key.includes(key)));
    const known = union(alone.filter((entry) => entry.same));
    if (known.length) return { ids: known, same: known.length === 1 };
    // 3. 近い部活のある名前
    const close = exact(near) ?? union(alone);
    return close.length ? { ids: close, same: false } : null;
  };
}
