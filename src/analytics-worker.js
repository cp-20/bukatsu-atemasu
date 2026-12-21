// Partytown のワーカー専用。初期設定を先に積まないと、Googleタグが元のURLでページビューを自動送信する。
window.dataLayer = [];
window.forwardGA = function () {
  const [command, value] = arguments;
  if (command === 'disable') {
    window['ga-disable-' + value] = true;
    return;
  }
  // スレッド間を渡るのは単純な値だけ。gtag が必要とする Date と arguments はここで作る。
  if (command === 'js') arguments[1] = new Date(value);
  window.dataLayer.push(arguments);
  if (command !== 'config') return;
  const script = document.createElement('script');
  script.src = 'https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(value);
  script.async = true;
  script.fetchPriority = 'low';
  document.head.appendChild(script);
};
