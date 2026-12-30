// 依 App 檔案內容更新 sw.js 的版本號。改過任何檔案後、提交前執行：
//   node tools/stamp.mjs          更新
//   node tools/stamp.mjs --check  只檢查
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const sw = readFileSync(join(root, 'sw.js'), 'utf8');
const assets = [...sw.match(/const ASSETS = \[([\s\S]*?)\];/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);

const onDisk = ['css', 'js', 'icons'].flatMap((d) => readdirSync(join(root, d)).map((f) => `${d}/${f}`));
const missing = onDisk.filter((f) => !assets.includes(f));
if (missing.length) { console.error('sw.js 的 ASSETS 少了：', missing.join(', ')); process.exit(1); }

const hash = createHash('sha256');
for (const a of assets) hash.update(a).update(readFileSync(join(root, a === './' ? 'index.html' : a)));
hash.update(sw.replace(/const VERSION = '[^']*'/, ''));
const version = hash.digest('hex').slice(0, 10);
const next = sw.replace(/const VERSION = '[^']*'/, `const VERSION = '${version}'`);

if (process.argv.includes('--check')) {
  if (next !== sw) { console.error('sw.js 版本過期，請執行 node tools/stamp.mjs'); process.exit(1); }
} else writeFileSync(join(root, 'sw.js'), next);
console.log(version);
