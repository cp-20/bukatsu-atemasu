// 投稿は1ページで読めるように、CSSとそのCSP用のハッシュをビルド時に揃える。
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';
import { fontVersion } from './charset.mjs';

const file = (path) => new URL('../../public/' + path, import.meta.url);
const shared = readFileSync(file('style.css'), 'utf8').replace(/\/\* game-only \*\/[\s\S]*?\/\* \/game-only \*\//g, '');
const css = shared + '\n' + readFileSync(file('aruaru/style.css'), 'utf8');
const full = transformSync(css, { loader: 'css', minifyWhitespace: true, charset: 'utf8', legalComments: 'none' }).code;
const heading = 'fonts/klee-post.woff2';
const compact = full.replace(/\/fonts\/klee\.woff2\?v=[0-9a-f]+/, `/${heading}?v=${fontVersion(file(heading))}`);
const style = (css) => ({ css, hash: 'sha256-' + createHash('sha256').update(css).digest('base64') });

// 追加の部活は、初期候補にない字も描ける元の書体を使う。
export default { initial: style(compact), other: style(full) };
