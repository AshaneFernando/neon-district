// Fails the build when the first download would exceed the 30 MB budget in PLAN.md.
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const LIMIT_MB = 30;
const dist = fileURLToPath(new URL('../client/dist', import.meta.url));
const files = (await readdir(dist, { recursive: true, withFileTypes: true })).filter((f) => f.isFile());
const groups = {};
let total = 0;
for (const f of files) {
  const path = join(f.parentPath, f.name);
  const { size } = await stat(path);
  const group = path.slice(dist.length + 1).split(/[\\/]/).slice(0, -1).join('/') || '(root)';
  groups[group] = (groups[group] ?? 0) + size;
  total += size;
}
for (const [name, size] of Object.entries(groups).sort((a, b) => b[1] - a[1])) console.log(`${(size / 1e6).toFixed(2).padStart(7)} MB  ${name}`);
console.log(`${(total / 1e6).toFixed(2).padStart(7)} MB  total, uncompressed (limit ${LIMIT_MB})`);
if (total > LIMIT_MB * 1e6) {
  console.error('Over the initial download budget.');
  process.exit(1);
}
