// Builds the game into mobile/www for the iOS and Android apps.
// Usage: node tools/build-app.mjs [--production]. Without it, the app uses the staging server.
// APP_SERVER overrides both addresses.
import { execFileSync } from 'node:child_process';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url)), www = join(root, 'mobile/www');
const server = process.env.APP_SERVER || (process.argv.includes('--production') ? 'https://calder-run.calder-run.workers.dev' : 'https://calder-run-staging.calder-run.workers.dev');
if (!/^https:\/\/[^/]+$/.test(server)) throw new Error(`APP_SERVER must be an https address without a path, not ${server}`);
execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', 'client', '--mode', 'app', '--outDir', www, '--emptyOutDir'], { cwd: root, stdio: 'inherit', env: { ...process.env, VITE_API_BASE: server } });
// These only matter to browsers.
await Promise.all(['_headers', 'manifest.webmanifest', 'screenshots', 'privacy.html'].map((f) => rm(join(www, f), { recursive: true, force: true })));
const page = join(www, 'index.html');
await writeFile(page, (await readFile(page, 'utf8')).replace(/<link rel="manifest"[^>]*>\s*/, ''));
console.log(`The app will use ${server}`);
