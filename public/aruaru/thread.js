// 的中した回の投稿欄と、友達から届いた1件の表示で共用する。本文は必ず textContent に渡す。
const KEY = 'bukatsu-aruaru';
const errors = {
  text: '5〜100字で、連絡先やURLを含めずに入力してください',
  duplicate: '同じ内容か、この回の投稿がすでにあります',
  limit: '少し時間をおいてから、もう一度',
  missing: 'この投稿は公開されていません',
  device: '投稿やいいねにはブラウザの保存領域が必要です',
};

function deviceFor(write) {
  try {
    let key = localStorage.getItem(KEY);
    if (!key && write) {
      key = crypto.randomUUID().replaceAll('-', '');
      localStorage.setItem(KEY, key);
    }
    return key;
  } catch {
    if (write) throw new Error('device');
  }
}

async function api(action, values) {
  const device = deviceFor(action !== 'list' && action !== 'item');
  const res = await fetch('/api/aruaru', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action, device, ...values }), signal: AbortSignal.timeout(8000),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error);
  return body;
}

const heart = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M12 21S2 15 2 8a5.5 5.5 0 0 1 10-3 5.5 5.5 0 0 1 10 3c0 7-10 13-10 13Z"/></svg>';

export function mount(root, { pid, title, postId, sendLink, track }) {
  const single = !!postId;
  const original = single ? root.querySelector('p') : null;
  const panel = document.createElement('div');
  panel.className = 'entries';
  panel.innerHTML = `
    <div class="entries-head"><h2></h2><button type="button" class="write" hidden>書く</button></div>
    <div class="posts"></div>
    <button type="button" class="more" hidden>もっと見る</button>
    <p class="status" role="status"></p>
    <button type="button" class="retry" hidden>読み直す</button>
    <form hidden>
      <textarea aria-label="あるあるの本文" aria-describedby="post-public" maxlength="100" minlength="5" rows="2" required></textarea>
      <div class="post-controls"><small id="post-public">部活名と本文が公開されます</small><button type="submit">匿名で投稿</button></div>
    </form>`;
  const get = (selector) => panel.querySelector(selector);
  const list = get('.posts');
  const status = get('.status');
  const form = get('form');
  const input = get('textarea');
  const more = get('.more');
  const write = get('.write');
  const retry = get('.retry');
  get('h2').textContent = title;
  get('.entries-head').hidden = single;
  input.placeholder = '練習中や帰り道のあるある';
  write.onclick = () => input.focus();
  root.replaceChildren(panel);
  root.hidden = false;
  if (original) list.append(original);

  let items = [];
  const rowByPost = new WeakMap();
  let submitted = false;
  let offset = 0;
  let busy = false;

  async function run(job, button, initial = false) {
    if (busy) return;
    busy = true;
    if (button) button.disabled = true;
    status.textContent = '';
    retry.hidden = true;
    try {
      await job();
    } catch (err) {
      status.textContent = errors[err.message] ?? '通信できませんでした。もう一度お試しください';
      if (err.message === 'missing') {
        const id = Number(button?.closest('article')?.dataset.id);
        items = items.filter((it) => it.id !== id);
        updateRows();
      } else retry.hidden = !initial;
    } finally {
      if (button) button.disabled = false;
      busy = false;
    }
  }

  // 投稿ごとにアイコンやボタンの HTML を解析せず、空の行を複製する。
  const blank = document.createElement('article');
  blank.innerHTML = `<p></p><div class="post-actions">
    <button type="button" class="like">${heart}<span></span></button>
    <button type="button" class="send"><span></span></button>
  </div>`;

  function entry(post) {
    const row = blank.cloneNode(true);
    row.dataset.id = post.id;
    row.firstElementChild.textContent = post.text;
    const actions = row.lastElementChild;
    if (post.mine) actions.insertAdjacentHTML('beforeend', '<button type="button" class="remove">削除</button>');
    const [like, share, remove] = actions.children;
    const showLikes = () => {
      like.setAttribute('aria-pressed', String(post.liked));
      like.setAttribute('aria-label', `いいね${post.likes}件`);
      like.querySelector('span').textContent = post.likes;
    };
    showLikes();
    like.onclick = () => run(async () => {
      const { item } = await api('like', { postId: post.id, liked: !post.liked });
      if (post.mine !== item.mine || post.text !== item.text) rowByPost.delete(post);
      Object.assign(post, item);
      // 押した瞬間に投稿を画面外へ動かさない。次に一覧を読むときに順位を更新する。
      showLikes();
      if (post.liked) track('like');
    }, like);
    const native = typeof navigator.share === 'function';
    share.querySelector('span').textContent = native ? 'この投稿を送る' : '投稿リンクをコピー';
    share.onclick = () => {
      // 次の一覧更新では、この行だけ作り直してコピーの一時表示を閉じる。
      rowByPost.delete(post);
      return sendLink(share, {
        path: '/aruaru/' + post.id, title, text: title + '\n' + post.text, content: 'aruaru',
      }, native);
    };
    if (remove) remove.onclick = () => {
      if (!confirm('この投稿を削除しますか？')) return;
      run(async () => {
        await api('delete', { postId: post.id });
        items = items.filter((p) => p.id !== post.id);
        if (single) render();
        else await load();
        status.textContent = '削除しました';
      }, remove);
    };
    return row;
  }

  // 続きを開くたびに、既読の投稿の本文やボタンまで組み直さない。
  // API から新しい内容が届いた行と、共有で表示が変わった行だけを作り直す。
  function updateRows() {
    let next = list.firstChild;
    for (const post of items) {
      let row = rowByPost.get(post);
      if (!row) {
        row = entry(post);
        rowByPost.set(post, row);
      }
      if (row === next) next = next.nextSibling;
      else list.insertBefore(row, next);
    }
    while (next) {
      const stale = next;
      next = next.nextSibling;
      stale.remove();
    }
  }

  function render() {
    items.sort((a, b) => b.likes - a.likes || b.id - a.id);
    updateRows();
    form.hidden = single || submitted;
    write.hidden = form.hidden || !items.length;
  }

  async function load(append = false) {
    if (single) {
      items = [(await api('item', { postId })).item];
    } else {
      // 最初は上位2件に絞り、すぐ書き足せるようにする。
      const data = await api('list', append ? { pid, offset } : { pid, limit: 2 });
      offset = (append ? offset : 0) + data.items.length;
      const rows = append ? [...items, ...data.items] : data.items;
      items = [...new Map(rows.map((p) => [p.id, p])).values()];
      submitted = data.submitted;
      more.hidden = !data.more;
    }
    render();
  }

  form.onsubmit = (e) => {
    e.preventDefault();
    const text = input.value.trim();
    run(async () => {
      input.readOnly = true;
      try {
        const { item, created } = await api('post', { pid, text });
        input.value = '';
        items.push(item);
        submitted = true;
        render();
        status.textContent = '投稿しました';
        if (created) track('post');
      } finally {
        input.readOnly = false;
      }
    }, form.querySelector('button'));
  };
  more.onclick = () => run(() => load(true), more);
  retry.onclick = () => run(() => load(), retry, true);
  run(() => load(), null, true);
}
