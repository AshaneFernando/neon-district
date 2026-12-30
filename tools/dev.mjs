// Starts the game page and the local server together. Add --host to open it to phones on the same network.
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const env = { ...process.env, WRANGLER_SEND_METRICS: 'false' };
const node = (script, args, cwd = root) => [process.execPath, [fileURLToPath(new URL(`../node_modules/${script}`, import.meta.url)), ...args], { cwd, env, stdio: 'inherit' }];
const wrangler = 'wrangler/bin/wrangler.js';

mkdirSync(new URL('../client/dist', import.meta.url), { recursive: true });
const migrated = spawnSync(...node(wrangler, ['d1', 'migrations', 'apply', 'DB', '--local']));
if (migrated.status !== 0) process.exit(migrated.status ?? 1);

const preview = process.argv.includes('--preview');
const children = [spawn(...node(wrangler, ['dev', '--port', preview ? '4173' : '8787', ...(process.argv.includes('--host') && preview ? ['--ip', '0.0.0.0'] : [])]))];
if (!preview) children.push(spawn(...node('vite/bin/vite.js', process.argv.includes('--host') ? ['--host'] : [], fileURLToPath(new URL('../client', import.meta.url)))));
const stop = () => children.forEach((c) => c.kill());
for (const c of children) c.on('exit', (code) => { stop(); process.exitCode ??= code ?? 0; });
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
