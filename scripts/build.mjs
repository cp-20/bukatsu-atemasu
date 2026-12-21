// Wrangler が開発時も配信時も同じ手順で組み立てる。
import { rmSync } from 'node:fs';
import { writeSite } from './lib/assets.mjs';

const out = 'dist/site';
rmSync(out, { recursive: true, force: true });
writeSite(out);
