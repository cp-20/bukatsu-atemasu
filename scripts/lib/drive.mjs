// ブラウザの中の画面を、ある部活の人として操作する。撮影と通しのテストが使う。
import * as data from '../../public/data.js';

/** 画面の動きが終わるまで待つ。 */
export const idle = (page) => page.waitForFunction(() => document.documentElement.dataset.busy === '0');

export const screen = (page) => page.locator('#sheet').getAttribute('data-screen');

/** いま出ている質問。 */
export async function currentQuestion(page) {
  const text = (await page.locator('#qtext').innerText()).replace(/\s/g, '');
  const q = data.QUESTIONS.find((x) => data.plain(x.q) === text);
  if (!q) throw new Error(`知らない質問が出ている: ${text}`);
  return q;
}

/** truth の部活の人として、いちばんありそうな答えを押していく。判定が出るか、max 問で止まる。押した答えを返す。 */
export async function answerAs(page, truth, max = 99) {
  const c = data.CLUBS.findIndex((x) => x.id === truth);
  const pressed = [];
  for (let i = 0; i < max; i++) {
    await idle(page);
    if ((await screen(page)) !== 'play') break;
    const q = await currentQuestion(page);
    const a = q.p[c] >= 0.5 ? 1 : 0;
    await page.locator(`.ans[data-a="${a}"]`).click();
    pressed.push([q.id, a]);
  }
  await idle(page);
  return pressed;
}

/** 正解を聞く画面で、id の部活を教える。札があれば押し、無ければ名前を打つ。 */
export async function pickTruth(page, id) {
  const chip = page.locator(`.chip[data-truth="${id}"]`);
  if (await chip.count()) return chip.click();
  await page.locator('#other-input').fill(data.CLUBS.find((club) => club.id === id).name);
  await page.locator('#other-input').press('Enter');
}
