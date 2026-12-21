// 画面の進行。推論は engine.js、質問と部活の定義は data.js にある。
//
// 確認用の指定 (URL の ? 以降):
//   seed=数字  質問の出る順を固定する
//   still      動きを止める (画面の撮影とテスト用)

import * as data from './data.js';
import { buildModel, mulberry32, Game, YES, NO, UNK } from './engine.js';
import { makeFinder } from './names.js';
import { packShare, readShare } from './share.js';

const { CLUBS, QUESTIONS, DATA_VERSION } = data;
const findClubs = makeFinder(CLUBS, data.NEAR);
const SHARE_SLUGS = [...CLUBS.map((c) => c.id), 'miss']; // 共有リンクが指せる結果
const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
// 記録の送信と集計の読みこみをするか。1ファイル版 (data-api="off") と、ファイルを直接開いたときはしない
const online = document.documentElement.dataset.api !== 'off' && /^https?:$/.test(location.protocol);
const still = params.has('still') || matchMedia('(prefers-reduced-motion: reduce)').matches;
const rng = params.has('seed') ? mulberry32(Number(params.get('seed'))) : Math.random;
// 飾りに使う乱数。出題の乱数を進めないよう、別に持つ
const decoRng = params.has('seed') ? mulberry32(Number(params.get('seed')) + 101) : Math.random;

const MARK = { [YES]: 'yes', [NO]: 'no', [UNK]: 'unk' };
const MARK_CHAR = { [YES]: '○', [NO]: '×', [UNK]: '△' };
const MARK_LABEL = { [YES]: 'はい', [NO]: 'いいえ', [UNK]: 'わからない' };
// 共有リンクの符号にする、答えの並びの字 (share.js の MARKS)
const MARK_CODE = { [YES]: '1', [NO]: '0', [UNK]: '2' };
const CODE_MARK = { 1: 'yes', 0: 'no', 2: 'unk' };

// 集計を出すのに必要な件数。少ない件数の割合は、当てにならないので出さない。
const MIN_PLAYS_OVERALL = 50;
const MIN_PLAYS_CLUB = 30;

// 動きの緩急。出てくるものはすっと出て止まり、去るものは加速して消え、ペンは手の速さで動く。
const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';
const EXIT = 'cubic-bezier(0.4, 0, 1, 1)';
const PEN = 'cubic-bezier(0.65, 0, 0.35, 1)';
// 動きの長さ (ミリ秒)。答えてから次の質問に答えられるまでは seen + out + ready で、およそ0.3秒。
const T = {
  out: 110, // 去る
  in: 240, // 出る
  seen: 110, // 書いた印が目に入るまで
  ready: 90, // 出はじめてから、押せるようになるまで
};

const el = {
  sheet: $('sheet'),
  cover: document.querySelector('.cover'),
  exam: document.querySelector('.exam'),
  cells: $('cells'),
  q: $('q'),
  qno: $('qno'),
  qtext: $('qtext'),
  say: $('say'),
  wrong: $('wrong'),
  sayPre: $('say-pre'),
  sayPost: $('say-post'),
  guessline: $('guessline'),
  guess: $('guess'),
  guessText: $('guess-text'),
  stamp: $('stamp'),
  teach: $('teach'),
  chips: $('chips'),
  other: $('other'),
  otherInput: $('other-input'),
  skip: $('skip'),
  report: $('report'),
  clinchBox: $('clinch-box'),
  clinch: $('clinch'),
  clinchLabel: $('clinch-label'),
  memo: $('memo'),
  controls: $('controls'),
  back: $('back'),
  finish: $('finish'),
  stats: $('stats'),
  share: $('share'),
};

let learned = null; // みんなの回答の集計 (届いたら次の回から使う)
let model = buildModel(data);
let game = null;
let playId = '';
let busy = false;

// ---- 小さな道具 ----

const wait = (ms) => (still ? Promise.resolve() : new Promise((r) => setTimeout(r, ms)));
const reflow = (node) => void node.offsetWidth;
const number = (n) => n.toLocaleString('ja-JP');

/** 動きの途中は、押しても受けつけない。外 (テスト) からも、動きが終わったかを見られる。 */
function setBusy(v) {
  busy = v;
  document.documentElement.dataset.busy = v ? '1' : '0';
}

function setScreen(name) {
  el.sheet.dataset.screen = name;
}

function toTop() {
  const behavior = still ? 'instant' : 'smooth';
  el.sheet.scrollTo({ top: 0, behavior });
  scrollTo({ top: 0, behavior });
}

function newId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** 読点と句点のあとでだけ折り返すように、文をまとまりに分けて入れる。 */
function setPhrases(node, text) {
  node.replaceChildren(
    ...text.split(/(?<=[、。])/).map((part) => {
      const span = document.createElement('span');
      span.className = 'ph';
      span.textContent = part;
      return span;
    }),
  );
}

// ---- 動きの道具 ----
// 動かすのは transform (translate) と opacity と線の出かただけ。レイアウトは動かさない。

/** 動きを1つ付ける。動きを止めているときは何もしない。終わりを待てる。 */
function animate(node, frames, options) {
  if (still) return Promise.resolve();
  return node.animate(frames, options).finished.catch(() => {});
}

/** 下から少し上げながら出す。 */
function rise(node, { delay = 0, y = 10, ms = T.in } = {}) {
  node.hidden = false;
  return animate(node, [{ opacity: 0, translate: `0 ${y}px` }, { opacity: 1, translate: '0 0' }], { duration: ms, delay, easing: EASE, fill: 'backwards' });
}

/** 少し逃がしながら消して、隠す。 */
async function sink(node, { y = -6, ms = T.out } = {}) {
  if (node.hidden) return;
  if (!still) {
    const a = node.animate([{ opacity: 1, translate: '0 0' }, { opacity: 0, translate: `0 ${y}px` }], { duration: ms, easing: EXIT, fill: 'forwards' });
    await a.finished.catch(() => {});
    node.hidden = true;
    a.cancel();
    return;
  }
  node.hidden = true;
}

/** その場でうすくして、見えなくする (場所は空けたまま)。 */
async function fade(node, ms = T.out) {
  await animate(node, [{ opacity: 1 }, { opacity: 0 }], { duration: ms, easing: EXIT, fill: 'forwards' });
  node.classList.add('unseen');
  for (const a of node.getAnimations()) a.cancel();
}

/** ますが増えるときの、小さな弾み。 */
function pop(node) {
  return animate(node, [{ opacity: 0, scale: 0.6 }, { opacity: 1, scale: 1 }], { duration: 180, easing: EASE });
}

const writeMs = (node, perChar = 110) => Math.min(720, Math.max(300, node.textContent.length * perChar));

/** 左から右へ、ペンで書いていくように出す。 */
function write(node, { delay = 0, ms = writeMs(node) } = {}) {
  return animate(node, [{ clipPath: 'inset(-20% 100% -20% -4%)' }, { clipPath: 'inset(-20% -4% -20% -4%)' }], { duration: ms, delay, easing: PEN, fill: 'backwards' });
}

/** 赤ペンの印。drawn が false なら、あとで draw() を呼ぶと線を引く動きになる。 */
function penSvg(kind, drawn = true) {
  return `<svg class="pen${drawn ? ' on still' : ''}" viewBox="0 0 48 48" aria-hidden="true"><use href="#m-${kind}"/></svg>`;
}

function draw(svg, delay = 0) {
  if (!delay) {
    reflow(svg);
    svg.classList.add('on');
  } else setTimeout(() => svg.classList.add('on'), delay);
}

/** 中の文字が始まる場所と、文字の大きさ。fly() が、どこから移すかを知るのに使う。 */
function textBox(node) {
  const r = node.getBoundingClientRect();
  const cs = getComputedStyle(node);
  return {
    left: r.left,
    top: r.top,
    x: r.left + parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft),
    cy: r.top + r.height / 2,
    size: parseFloat(cs.fontSize),
  };
}

/** from にあった文字が、node の場所へ移っていくように見せる。node は、もう最後の場所に置いてあること。 */
function fly(node, from, ms = 340) {
  if (still || !from) return Promise.resolve();
  const to = textBox(node);
  const s = from.size / to.size;
  // 左上を基準に拡大縮小するので、文字の始まりと縦の中心が from に重なるようにずらす
  const dx = from.x - to.left - (to.x - to.left) * s;
  const dy = from.cy - to.top - (to.cy - to.top) * s;
  return animate(
    node,
    [
      { transformOrigin: 'left top', transform: `translate(${dx}px, ${dy}px) scale(${s})` },
      { transformOrigin: 'left top', transform: 'none' },
    ],
    { duration: ms, easing: EASE },
  );
}

const coarse = matchMedia('(pointer: coarse)').matches;

/**
 * 指先への小さな手ごたえ。Android は振動。iPhone は振動の API が無いので、
 * スイッチ部品を切りかえたときの手ごたえを借りる (iOS 17.4 以降。古い端末では何も起きない)。
 */
function tick(ms = 6) {
  if (still) return;
  try {
    if (navigator.vibrate) return void navigator.vibrate(ms);
    if (!coarse) return;
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.setAttribute('switch', '');
    label.append(input);
    document.head.append(label);
    label.click();
    label.remove();
  } catch {
    // 手ごたえが無くても遊びは止めない
  }
}

// ---- 質問 ----

async function startGame() {
  // 結果のひとことにだけ必要な文字は、質問に答えている間に読む。
  if (!game) document.fonts.load('20px "Zen Kurenaido"', '。').catch(() => {});
  game = new Game(model, rng, game?.answers.map((a) => a.q));
  playId = newId();
  await sink(el.cover.hidden ? el.exam : el.cover);

  el.cells.replaceChildren();
  el.wrong.replaceChildren();
  for (const node of [el.say, el.teach, el.report, el.finish, el.stamp]) node.hidden = true;
  unchoose();
  el.controls.classList.remove('two');
  renderQuestion();
  setScreen('play');
  el.exam.hidden = false;
  toTop();
  rise(el.cells, { y: 6 });
  rise(el.q, { delay: 40 });
  rise(el.controls, { delay: 80 });
  el.exam.focus({ preventScroll: true });
  await wait(80 + T.ready);
}

/** 質問文と番号を入れかえ、解答欄に空きますを足す。 */
function renderQuestion() {
  const q = QUESTIONS[game.question];
  el.qno.replaceChildren();
  if (game.phase === 2) {
    const tag = document.createElement('b');
    tag.textContent = '追試';
    el.qno.append(tag);
  }
  el.qno.append(`第${game.number}問`);
  el.qtext.replaceChildren(
    ...q.q.split('|').map((seg) => {
      const span = document.createElement('span');
      span.className = 'ph';
      span.textContent = seg;
      return span;
    }),
  );
  el.back.disabled = !game.canBack;
  if (el.cells.children.length <= game.answers.length) {
    const blank = document.createElement('li');
    el.cells.append(blank);
    pop(blank);
  }
}

/** 押した答えに赤ペンで印を書き、ほかを引っこめる。 */
function choose(button) {
  button.classList.add('is-on');
  el.controls.classList.add('has-on');
}

function unchoose() {
  for (const b of el.controls.querySelectorAll('.is-on')) b.classList.remove('is-on');
  el.controls.classList.remove('has-on');
}

/** dir が 1 なら次の質問へ、-1 ならひとつ前へ。 */
async function swapQuestion(dir) {
  await sink(el.q, { y: -6 * dir });
  renderQuestion();
  unchoose();
  rise(el.q, { y: 10 * dir });
  await wait(T.ready);
}

async function answer(button, a) {
  setBusy(true);
  choose(button);
  // 解答欄の空きますにも、同じ印を書きこむ
  const cell = el.cells.lastElementChild;
  cell.innerHTML = penSvg(MARK[a], false);
  cell.setAttribute('aria-label', MARK_LABEL[a]);
  draw(cell.firstElementChild);
  tick();
  game.answer(a);
  await wait(T.seen);
  if (game.state === 'ask') await swapQuestion(1);
  else await showVerdict();
  setBusy(false);
}

async function onBack() {
  if (busy || !game?.canBack) return;
  setBusy(true);
  game.back();
  // 空きますを消し、ひとつ前のますの印も消す (そこが次の空きますになる)
  el.cells.lastElementChild.remove();
  const cell = el.cells.lastElementChild;
  cell.firstElementChild?.classList.remove('on');
  cell.removeAttribute('aria-label');
  await swapQuestion(-1);
  cell.replaceChildren();
  setBusy(false);
}

// ---- 判定 ----

function renderWrong() {
  el.wrong.replaceChildren();
  for (const c of game.guesses) {
    const li = document.createElement('li');
    li.textContent = CLUBS[c].name;
    li.insertAdjacentHTML(
      'beforeend',
      '<svg class="pen on still" viewBox="0 0 200 20" preserveAspectRatio="none" aria-hidden="true"><path pathLength="1" d="M3 7C60 4 130 9 197 5M4 14C70 11 128 16 196 12"/></svg>',
    );
    el.wrong.append(li);
  }
}

function setGuess(text, classes = '') {
  el.guessText.textContent = text;
  el.guess.className = `guess ${classes}`.trim();
  el.guess.dataset.len = classes.includes('typed') ? '' : String(Math.min(text.length, 7));
  for (const svg of el.guess.querySelectorAll('.pen')) svg.classList.remove('on');
  el.guessline.hidden = false;
}

/** 二重線で消した名前を、小さくして上の列へ移す。 */
async function demoteGuess() {
  const from = textBox(el.guess);
  await Promise.all([fade(el.sayPre), fade(el.sayPost)]);
  renderWrong();
  el.guess.classList.add('unseen');
  fly(el.wrong.lastElementChild, from);
}

/**
 * 判定を告げる。質問のあと (fromGuess が false) と、外れた直後にもう一度告げるとき (true) がある。
 * 言いだし → 間 → 名前を書く → 下線と結び → ○ × の順に出す。
 */
async function showVerdict(fromGuess = false) {
  const club = CLUBS[game.guess];
  const retry = game.guesses.length > 0;
  if (fromGuess) {
    sink(el.controls);
    await demoteGuess();
  } else {
    await wait(90); // 最後の印を書き終えるのを見せる
    await Promise.all([sink(el.q), sink(el.controls)]);
    renderWrong();
  }
  unchoose();
  for (const node of [el.stamp, el.teach, el.report, el.finish]) node.hidden = true;
  el.controls.classList.add('two');
  el.sayPre.textContent = retry ? 'では、' : 'あなたは中学のとき、';
  el.sayPost.textContent = retry ? 'でしょうか' : 'でしたね';
  setGuess(club.name);
  el.guessline.classList.remove('blank');
  el.guess.classList.add('unseen');
  el.sayPost.classList.add('unseen');
  el.sayPre.classList.remove('unseen');
  setScreen('verdict');
  toTop();
  if (fromGuess) rise(el.sayPre, { y: 6 });
  else rise(el.say, { y: 8 });

  await wait(retry ? 320 : 560); // 間
  el.guess.classList.remove('unseen');
  await write(el.guessText);
  draw(el.guess.querySelector('.underline'));
  el.sayPost.classList.remove('unseen');
  rise(el.sayPost, { y: 4, ms: 200 });
  await wait(120);
  rise(el.controls);
  await wait(T.ready);
}

async function confirm(button, ok) {
  setBusy(true);
  choose(button);
  tick();
  game.confirm(ok);
  if (ok) {
    await finishHit();
  } else {
    await wait(T.seen);
    el.guess.classList.add('struck');
    draw(el.guess.querySelector('.strike'));
    await wait(400);
    if (game.state === 'ask') await resumeQuestions();
    else if (game.state === 'guess') await showVerdict(true);
    else await showTeach();
  }
  setBusy(false);
}

/** 追試。判定を引っこめて、質問にもどる。 */
async function resumeQuestions() {
  await Promise.all([sink(el.say), sink(el.controls)]);
  unchoose();
  el.controls.classList.remove('two');
  renderQuestion();
  setScreen('play');
  rise(el.q);
  rise(el.controls, { delay: 40 });
  await wait(40 + T.ready);
}

/**
 * 判子を打ちおろす。上から振りおろし、当たって少しつぶれ、はね返って落ちつく。
 * 当たった瞬間に、指先への手ごたえと、用紙の小さな沈みこみを付ける。
 */
async function stampDown(a, b) {
  $('stamp-a').textContent = a;
  $('stamp-b').textContent = b;
  $('stamp-label').textContent = a + b;
  // 人が押すので、傾きは毎回すこしちがう
  const tilt = still ? -9 : -12 + Math.random() * 6;
  el.stamp.style.setProperty('--tilt', `${tilt.toFixed(1)}deg`);
  el.stamp.hidden = false;
  if (still) return;
  const fall = press(el.stamp, tilt);
  await wait(PRESS.ms * PRESS.hit);
  tick(18);
  animate(el.exam, [{ translate: '0 0' }, { translate: '0 3px', offset: 0.35 }, { translate: '0 0' }], { duration: 180, easing: 'ease-out' });
  await fall.finished.catch(() => {});
}

// 判子が落ちてくる長さと、紙に当たるまでの割合
const PRESS = { ms: 320, hit: 0.4 };

/** 判子を押す動き。上から落ちてきて、紙に当たって少しはずむ。tilt は押したあとの傾き (度)。 */
function press(node, tilt) {
  const rest = `rotate(${tilt.toFixed(1)}deg)`;
  return node.animate(
    [
      { opacity: 0, transform: `translate(8px, -24px) rotate(${(tilt - 10).toFixed(1)}deg) scale(1.55)`, easing: 'cubic-bezier(0.6, 0, 1, 0.5)' },
      { opacity: 1, transform: `${rest} scale(0.94)`, offset: PRESS.hit, easing: 'cubic-bezier(0.2, 0.8, 0.3, 1)' },
      { opacity: 1, transform: `${rest} scale(1.025)`, offset: 0.72, easing: 'cubic-bezier(0.4, 0, 0.6, 1)' },
      { opacity: 1, transform: `${rest} scale(1)` },
    ],
    { duration: PRESS.ms },
  );
}

// ---- 結果 ----

function statsLine(club) {
  const own = club && learned?.clubs?.[club.id];
  const decided = learned ? learned.hit1 + learned.hit2 + learned.miss : 0;
  if (own && own[0] >= MIN_PLAYS_CLUB) return `${club.name}の的中率${Math.round((own[1] / own[0]) * 100)}% (${number(own[0])}人)`;
  if (decided >= MIN_PLAYS_OVERALL) return `みんなの的中率${Math.round(((learned.hit1 + learned.hit2) / decided) * 100)}% (${number(decided)}人)`;
  return '';
}

function shareLink(text, slug) {
  const url = new URL('https://x.com/intent/post');
  url.searchParams.set('text', text);
  // リンクは、結果と答えの並びをまとめた符号にする。共有画像と、開いた人の表紙に、その並びが出る
  const marks = game.answers.map(({ a }) => MARK_CODE[a]).join('');
  if (online) url.searchParams.set('url', `${location.origin}/r/${packShare(slug, marks) || slug}`);
  url.searchParams.set('hashtags', '中学の部活当てます');
  return url.href;
}

/** 結果の下に出す、回答の一覧 (決め手、または読み違い)。印は showReport() が順に書く。 */
function renderReasons(label, list) {
  el.clinchLabel.textContent = label;
  el.clinch.replaceChildren(
    ...list.map(({ q, a }) => {
      const li = document.createElement('li');
      li.innerHTML = penSvg(MARK[a], still);
      li.append(QUESTIONS[q].k);
      li.setAttribute('aria-label', `${QUESTIONS[q].k}、${MARK_LABEL[a]}`);
      return li;
    }),
  );
  el.clinchBox.hidden = list.length === 0;
}

/** 回答の一覧を1行ずつ出し、ひとことを書き、最後に共有ともう一度を出す。 */
async function showReport(club) {
  const line = statsLine(club);
  el.stats.textContent = line;
  el.stats.hidden = !line;
  el.report.hidden = false;

  let at = 0;
  if (!el.clinchBox.hidden) {
    rise(el.clinchLabel, { y: 6, ms: 200 });
    [...el.clinch.children].forEach((li, i) => {
      rise(li, { delay: 50 + i * 60, y: 6, ms: 220 });
      if (!still) draw(li.querySelector('.pen'), 110 + i * 60);
    });
    at = 110 + el.clinch.children.length * 60;
  }
  for (const phrase of el.memo.children) {
    const ms = writeMs(phrase, 60);
    write(phrase, { delay: at, ms });
    at += ms;
  }
  el.finish.hidden = false;
  rise(el.finish, { delay: 160 });
  await wait(160 + T.ready);
}

async function finishHit() {
  const club = CLUBS[game.guesses.at(-1)];
  const n = game.answers.length;
  const list = game.clinchers();
  renderReasons('決め手', list);
  setPhrases(el.memo, club.memo);
  const head = game.hit === 2 ? '中学の部活、追試で当てられた。' : `中学の部活、${n}問で当てられた。`;
  const why = list.length ? `\n決め手は「${QUESTIONS[list[0].q].k}」に${MARK_CHAR[list[0].a]}` : '';
  el.share.href = shareLink(`${head}\n\n${club.name}${why}\n`, club.id);
  send({ truth: club.id });

  await wait(150); // ○ を書くのを見せる
  sink(el.controls);
  await stampDown('的', '中');
  await showReport(club);
}

/** 2回外れた。外れた予想を並べ、不覚の判子を押して、正解を選んでもらう。 */
async function showTeach() {
  sink(el.controls);
  await demoteGuess();
  unchoose();
  el.sayPre.textContent = '正解は';
  el.sayPost.textContent = '';
  el.guessline.classList.add('blank');
  el.sayPre.classList.remove('unseen');
  rise(el.sayPre, { y: 6 });

  // 近そうな部活だけを札にする。ほかの部活は、名前を打ってもらう
  el.chips.replaceChildren(...game.shortlist().map((c) => chipFor(CLUBS[c])));
  el.otherInput.value = '';
  send({ truth: null }); // 正解を教えてもらえなくても、外れたことは記録する

  await wait(200);
  await stampDown('不', '覚');
  el.teach.hidden = false;
  [...el.chips.children, el.other, el.skip].forEach((node, i) => rise(node, { delay: i * 12, y: 6, ms: 200 }));
  await wait(T.ready);
}

function chipFor(club) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'chip';
  b.dataset.truth = club.id;
  b.textContent = club.name;
  return b;
}

/**
 * 正解を教えてもらった (truth が null なら、答えずに終わった)。source は、押した札か入力欄。
 * other は打ちこまれた名前。収録していない部活 (truth が 'other') か、近い部活として受けとった名前のときに渡す。
 */
async function finishMiss(truth, other = '', source = null) {
  if (busy) return;
  setBusy(true);
  const club = CLUBS.find((c) => c.id === truth);
  const guessed = game.guesses.map((c) => CLUBS[c].name).join('と');
  const from = source && textBox(source);
  let answer = '';
  el.clinchBox.hidden = true;
  if (club) {
    answer = other || club.name;
    setGuess(answer, other ? 'truth typed' : 'truth');
    setPhrases(el.memo, other ? `${club.name}の仲間として、覚えておきます` : `${club.name}でしたか。覚えておきます`);
    // その部活にしては意外と見ていた回答を、読み違いとして見せる
    renderReasons('読み違い', game.misreads(CLUBS.indexOf(club)));
  } else if (truth === 'other') {
    answer = other;
    setGuess(answer, 'truth typed');
    setPhrases(el.memo, '知らない部活でした。覚えておきます');
  } else {
    setPhrases(el.memo, '次は当てます');
  }
  el.share.href = shareLink(`中学の部活、当てられなかった。\n\n予想は${guessed}${answer ? `\n正解は${answer}` : ''}\n`, 'miss');
  if (truth) send({ truth, other });

  if (answer) {
    // 選んだ札の文字が、空欄へ移っていく
    el.sayPost.textContent = 'でした';
    el.sayPost.classList.add('unseen');
    el.guessline.classList.remove('blank');
    el.guess.classList.remove('unseen');
    toTop();
    await Promise.all([fly(el.guess, from), sink(el.teach)]);
    el.sayPost.classList.remove('unseen');
    rise(el.sayPost, { y: 4, ms: 200 });
  } else {
    await Promise.all([sink(el.teach), fade(el.sayPre)]);
    el.guessline.hidden = true;
    toTop();
  }
  await showReport(club);
  setBusy(false);
}

// ---- 記録 ----

function send({ truth, other = '' }) {
  if (!online) return;
  const body = JSON.stringify({
    pid: playId,
    v: DATA_VERSION,
    answers: game.answers.map(({ q, a }) => [QUESTIONS[q].id, a]),
    guesses: game.guesses.map((c) => CLUBS[c].id),
    hit: game.hit,
    truth,
    other,
  });
  // 記録できなくても遊びは止めない
  fetch('/api/plays', { method: 'POST', headers: { 'content-type': 'application/json' }, body, keepalive: true }).catch(() => {});
}

async function loadLearned() {
  if (!online) return;
  try {
    const res = await fetch('/api/model', { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return;
    learned = await res.json();
    model = buildModel(data, learned);
    const decided = learned.hit1 + learned.hit2 + learned.miss;
    if (decided >= MIN_PLAYS_OVERALL) {
      const rate = Math.round(((learned.hit1 + learned.hit2) / decided) * 100);
      $('crowd').textContent = `これまでに${number(decided)}人が挑戦、的中率${rate}%`;
      $('crowd').hidden = false;
    }
  } catch {
    // 集計が取れなければ、手で置いた割合のまま動く
  }
}

// ---- はじめ ----

/**
 * 表紙の解答欄に、だれかの答案のように ○ × △ を書きこんでいき、最後に見本の判子を押す。
 * 共有されたリンクに答えの並び (marks) が付いていれば、貼った人の並びを書く。無ければ、毎回ちがう並びを作る。
 */
function fillSample(marks) {
  const cells = [...$('sample').children];
  const stamp = $('sample-stamp');
  // 追試まで進んだ人の並びは15問をこえるので、段を足す
  while (marks && cells.length < marks.length) {
    for (let i = 0; i < 5; i++) cells.push($('sample').appendChild(document.createElement('li')));
  }
  const unsure = Math.floor(decoRng() * cells.length);
  const kinds = marks ? [...marks].map((code) => CODE_MARK[code]) : cells.map((_, i) => (i === unsure ? 'unk' : decoRng() < 0.55 ? 'yes' : 'no'));
  const step = 80;
  for (const [i, kind] of kinds.entries()) {
    const cell = cells[i];
    cell.innerHTML = penSvg(kind, still);
    // 1つずつ、手で書く速さで。速さをそろえすぎないよう、少しだけゆらす
    if (!still) draw(cell.firstElementChild, 320 + i * step + Math.floor(decoRng() * 40));
  }
  if (still) return void stamp.removeAttribute('hidden');
  setTimeout(() => {
    stamp.removeAttribute('hidden');
    press(stamp, -7);
  }, 320 + kinds.length * step + 360);
}

function init() {
  if (still) document.documentElement.classList.add('still');
  // 1ファイル版、時差、日付をまたいだキャッシュでは端末の今日を使う。
  const now = new Date();
  const localDay = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  if ($('date').dateTime !== localDay) {
    $('date').textContent = new Intl.DateTimeFormat('ja-JP-u-ca-japanese', { era: 'long', year: 'numeric', month: 'long', day: 'numeric' }).format(now);
  }
  $('date').dateTime = localDay;
  el.exam.tabIndex = -1;

  // 共有されたリンクから来たとき、貼った人の結果をひとこと添える
  const [, sharedKey = ''] = location.pathname.match(/^\/r\/([0-9A-Za-z]+)\/?$/) ?? [];
  const shared = readShare(sharedKey, SHARE_SLUGS);
  if (shared) {
    const sharedClub = CLUBS.find((c) => c.id === shared.slug);
    setPhrases($('from'), sharedClub ? `リンクを貼った人は、${sharedClub.name}でした` : 'リンクを貼った人には、勝てませんでした');
    $('from').hidden = false;
  }

  fillSample(shared?.marks);

  const start = () => {
    if (busy) return;
    setBusy(true);
    startGame().then(() => setBusy(false));
  };
  $('start').addEventListener('click', start);
  $('again').addEventListener('click', start);
  // ○ × △ は、質問への答えにも、判定が当たっているかの答えにも使う
  el.controls.addEventListener('click', (e) => {
    const b = e.target.closest('.ans');
    if (!b || busy || !game) return;
    const a = Number(b.dataset.a);
    if (game.state === 'ask') answer(b, a);
    else if (game.state === 'guess' && a !== UNK) confirm(b, a === YES);
  });
  el.back.addEventListener('click', onBack);
  el.chips.addEventListener('click', (e) => {
    const b = e.target.closest('.chip');
    if (!b) return;
    finishMiss(b.dataset.truth, '', b);
  });
  el.other.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = [...el.otherInput.value.trim()].slice(0, data.OTHER_MAX).join('');
    if (!text) return void el.otherInput.focus();
    // 近い部活がいくつかある名前 (物理部など) は、回答にいちばん合う部活として受けとる。
    // すでに外した部活の名前を打たれたときは、打たれた字のまま受けとる
    const found = findClubs(text);
    const club = found ? game.candidates().find((c) => found.ids.includes(c)) : undefined;
    if (club === undefined) finishMiss('other', text, el.otherInput);
    else finishMiss(CLUBS[club].id, found.same ? '' : text, el.otherInput);
  });
  el.skip.addEventListener('click', () => finishMiss(null));
  $('about-open').addEventListener('click', () => $('about').showModal());
  $('about').addEventListener('click', (e) => {
    if (e.target === e.currentTarget) e.currentTarget.close(); // 枠の外を押したら閉じる
  });
  // iOS は、タッチの受け手が無いと :active (押したときの沈み) が付かない
  document.addEventListener('touchstart', () => {}, { passive: true });

  setBusy(false);
  loadLearned();
}

init();
