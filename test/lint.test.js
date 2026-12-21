// 見た目・文言の検査 (scripts/lint-design.mjs) が、決まりを破ったときに本当に止まるかを確かめる。
// 複製をわざと壊して検査にかける。検査そのものが効かなくなるのを防ぐ。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** 複製の file を edit で書きかえて検査にかけ、出力を返す。 */
function lintWith(file, edit) {
  const dir = mkdtempSync(join(tmpdir(), 'bukatsu-lint-'));
  try {
    for (const path of ['public/index.html', 'public/style.css', 'public/app.js', 'public/data.js', 'public/share.js', 'src/worker.js', 'scripts/lint-design.mjs', 'scripts/lib/charset.mjs']) {
      cpSync(path, join(dir, path), { recursive: true });
    }
    if (file) {
      const before = readFileSync(join(dir, file), 'utf8');
      const after = edit(before);
      assert.notEqual(after, before, '書きかえる場所が見つからない');
      writeFileSync(join(dir, file), after);
    }
    const run = spawnSync(process.execPath, ['scripts/lint-design.mjs'], { cwd: dir, encoding: 'utf8' });
    return { ok: run.status === 0, out: run.stdout + run.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('いまの画面は、検査を通る', () => {
  const { ok, out } = lintWith(null);
  assert.ok(ok, out);
});

const CASES = [
  ['表紙に説明の文を足す', 'public/index.html', (s) => s.replace('<p class="from" id="from" hidden></p>', '<p class="from" id="from" hidden></p><p class="from">質問に答えるだけで、中学のときの部活を言い当てます</p>'), /文字が\d+字ある/],
  ['結果の下に説明の文を足す', 'public/index.html', (s) => s.replace('<div class="finish" id="finish" hidden>', '<div class="finish" id="finish" hidden><p class="stats">質問の数と、当たった人の割合</p>'), /\.screen\.exam の文字が\d+字ある/],
  ['説明用の部品を作る', 'public/style.css', (s) => `${s}\n.note { margin: 0; }\n`, /説明を書くための部品を作らない/],
  ['○ のボタンに説明を書きそえる', 'public/index.html', (s) => s.replace('<span class="ans-name">はい</span>', '<span class="ans-name">はい (あてはまる)</span>'), /添えるのは答えの名前だけ/],
  ['△ の名前を消す', 'public/index.html', (s) => s.replace('<span class="ans-name">わからない</span>', ''), /答えの名前を添える/],
  ['指示の文を出す', 'public/app.js', (s) => s.replace("el.sayPre.textContent = '正解は';", "el.sayPre.textContent = '正解を教えてください';"), /指示の文を置かない/],
  ['高さを動かす', 'public/style.css', (s) => s.replace('transition: background-color 180ms var(--ease), transform 180ms var(--ease);', 'transition: height 180ms var(--ease);'), /height は動かさない/],
  ['決めていない緩急を使う', 'public/style.css', (s) => s.replace('transition: opacity 180ms var(--ease);', 'transition: opacity 180ms ease-in-out;'), /緩急は/],
  ['くり返す動きを足す', 'public/app.js', (s) => s.replace("{ duration: 180, easing: 'ease-out' }", "{ duration: 180, easing: 'ease-out', iterations: Infinity }"), /くり返す動きを足さない/],
  ['印刷の ○ × を読めないほど薄くする', 'public/style.css', (s) => s.replace('  stroke-width: 2;\n  opacity: 0.5;', '  stroke-width: 2;\n  opacity: 0.2;'), /3:1 以上にする/],
  ['感嘆符を使う', 'public/index.html', (s) => s.replace('>はじめる<', '>はじめる!<'), /感嘆符を使わない/],
];
for (const [name, file, edit, expected] of CASES) {
  test(`検査が止める: ${name}`, () => {
    const { ok, out } = lintWith(file, edit);
    assert.ok(!ok, '検査を通ってしまった');
    assert.match(out, expected);
  });
}
