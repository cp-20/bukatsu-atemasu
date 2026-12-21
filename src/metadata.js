// 表紙、共有された結果、あるあるで検索とSNSに同じ情報を渡す。
import { LIMITS } from '../public/engine.js';

export const CARD = { width: 1200, height: 630, version: 4 };
export const cardUrl = (origin, token) => `${origin}/card/${token}.png?v=${CARD.version}`;
export const ORIGIN = 'https://bukatsu.cp20.dev';
export const TITLE = '中学の部活、当てます';
export const postHeading = (name) => name + 'あるある';
// HTMLが届き切る前に、モジュールと同じURLと認証モードで取得を始める。
export const preloadScript = (src) => `<${src}>; rel=preload; as=script; crossorigin; fetchpriority=high`;
const RANGE = `${LIMITS.minQ}〜${LIMITS.maxQ}問`;
const DESCRIPTION = `「廊下や階段で練習した？」放課後の思い出を○×でたどる無料の部活当てゲーム。運動部も文化部も帰宅部も、${RANGE}で中学のときの部活を予想します。当たったら、同じ部活のあるあるに「いいね」や投稿も。登録不要です。`;

export const privacyHtml = `<details class="privacy" data-nosnippet>
    <summary>データの取り扱い</summary>
    <p>質問への回答と正解は、次の予想に役立てます。公開に同意した部活名は、ほかの人の予想にも登場します。</p>
    <p>あるあるを投稿すると、部活名と本文が公開されます。投稿の削除といいねの管理には、このブラウザに保存した識別子を使います。</p>
    <p>Google アナリティクスで、訪問元やゲームの進み方を調べています。回答や部活名、投稿の本文はGoogleに送りません。</p>
    <p><a href="https://policies.google.com/technologies/partner-sites?hl=ja" target="_blank" rel="noopener noreferrer">Googleによるデータの利用</a> · <a href="https://tools.google.com/dlpage/gaoptout?hl=ja" target="_blank" rel="noopener noreferrer">計測を止める公式アドオン</a></p>
  </details>`;

export const escapeHtml = (s) => s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);

/** 2ページで外部の接続先を揃える。表紙のインラインCSSとJSは内容のハッシュで許可する。 */
export function contentPolicy(style, script) {
  const sources = (hash) => hash ? `'self' '${hash}'` : "'self'";
  return [
    "default-src 'self'", `style-src ${sources(style)}`,
    `script-src ${sources(script)}`,
    "font-src 'self' data:", "img-src 'self' data: https://*.google-analytics.com https://www.googletagmanager.com",
    "connect-src 'self' https://*.google-analytics.com https://*.analytics.google.com https://www.googletagmanager.com",
    "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
  ].join('; ');
}

export function pageTags({ title, description, url, image, alt, canonical = url, schema, type = 'website' }) {
  const tags = [
    `<title>${escapeHtml(title)}</title>`,
    `<meta name="description" content="${escapeHtml(description)}">`,
    `<meta name="robots" content="${canonical ? 'max-image-preview:large' : 'noindex, follow'}">`,
    `<meta property="og:type" content="${type}">`,
    '<meta property="og:locale" content="ja_JP">',
    `<meta property="og:site_name" content="${TITLE}">`,
    `<meta property="og:url" content="${escapeHtml(url)}">`,
    '<meta name="twitter:card" content="summary_large_image">',
  ];
  for (const [key, value] of Object.entries({ title, description, image, 'image:alt': alt })) {
    tags.push(`<meta property="og:${key}" content="${escapeHtml(value)}">`,
      `<meta name="twitter:${key}" content="${escapeHtml(value)}">`);
  }
  tags.push('<meta property="og:image:type" content="image/png">',
    `<meta property="og:image:width" content="${CARD.width}">`,
    `<meta property="og:image:height" content="${CARD.height}">`);
  if (canonical) tags.push(`<link rel="canonical" href="${escapeHtml(canonical)}">`);
  if (schema) tags.push(`<script type="application/ld+json">${JSON.stringify(schema).replaceAll('<', '\\u003c')}</script>`);
  return tags.join('\n');
}

/** 不正な符号 (share が null) のページも、検索対象から外す。 */
export function ogTags(origin, share) {
  if (share) {
    const { club, token, marks } = share;
    const result = club ? `${club.name}と当てられました` : '当てられませんでした';
    const count = `${marks.length}問`;
    const answers = [...marks].map((m) => ['×', '○', '△'][m]).join('');
    return pageTags({
      title: `${result} | ${TITLE}`,
      description: club
        ? `${club.name}って${count}で当てられた。そっちは何問で当たる？`
        : `追試を合わせて${count}、逃げ切った。そっちの部活は当たる？`,
      url: `${origin}/r/${token}`,
      image: cardUrl(origin, token),
      alt: `${result}。${club ? '的中' : '不覚'}の判子と解答欄 ${answers}`,
      canonical: null,
    });
  }
  const url = ORIGIN + '/';
  const image = '/og/default.png';
  return pageTags({
    title: `${TITLE} | ${RANGE}で遊べる無料の部活診断`,
    description: DESCRIPTION,
    url: origin + '/',
    image: origin + image,
    alt: '中学の部活、当てます。質問に○×で答える部活動調査票',
    canonical: share !== null ? url : null,
    schema: share !== null && {
      '@context': 'https://schema.org', '@type': 'WebSite', name: TITLE, url, inLanguage: 'ja',
      mainEntity: {
        '@type': 'VideoGame', name: TITLE, url, description: DESCRIPTION, image: ORIGIN + image,
        inLanguage: 'ja', gamePlatform: 'Web browser', genre: 'クイズ', isAccessibleForFree: true,
      },
    },
  });
}
