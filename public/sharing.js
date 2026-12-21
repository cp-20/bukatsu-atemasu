import { trackShare } from './analytics.js';

// 共有先だけをURLに残す。元のURLのクエリや個人を識別する値は引き継がない。
export function shareUrl(path, method) {
  const url = new URL(path, location.origin);
  url.searchParams.set('via', method);
  return url.href;
}

/** タグとリンクも本文に入れ、X側の自動挿入で空白や並びが変わらないようにする。 */
export function xPostUrl({ hit, guesses, count, answer, link }) {
  const [first, second] = guesses;
  let body;
  if (hit === 1) body = `${first}だったの、${count}問でバレた。`;
  else if (hit === 2) body = `最初は${first}って言われたのに、\n追試で${second}ってバレた。`;
  else if (answer) body = `${first}でも${second}でもありません。\n${answer}でした。`;
  else body = `${count}問、逃げ切った。`;

  const post = new URL('https://x.com/intent/post');
  post.searchParams.set('text', `${body}\n\n#中学の部活当てます${link ? `\n${link}` : ''}`);
  return post.href;
}

const resets = new WeakMap();

/** 端末共有のキャンセルはそのまま閉じる。権限が無いときも手でコピーできるようにする。 */
export async function sendLink(button, { path, text, title, content }, native) {
  const group = button.parentElement;
  group.querySelector('.manual-copy')?.remove();
  const url = shareUrl(path, native ? 'native' : 'copy');
  try {
    if (native) {
      await navigator.share({ title, text, url });
      return trackShare('native', content);
    }
    await navigator.clipboard.writeText(url);
  } catch (error) {
    if (error.name === 'AbortError') return;
    const input = document.createElement('input');
    input.type = 'url';
    input.readOnly = true;
    input.setAttribute('aria-label', '共有リンク');
    input.className = 'manual-copy';
    input.value = url;
    group.append(input);
    input.focus();
    input.select();
    return;
  }
  const label = button.querySelector('span') ?? button;
  const original = resets.get(label)?.original ?? label.textContent;
  clearTimeout(resets.get(label)?.timer);
  label.textContent = 'コピーしました';
  const timer = setTimeout(() => {
    label.textContent = original;
    resets.delete(label);
  }, 1800);
  resets.set(label, { original, timer });
  trackShare('copy', content);
}

