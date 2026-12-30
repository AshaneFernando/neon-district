// Builds client/public/assets from CC0 sources and writes ASSETS.md.
// Sources are downloaded to .cache/raw when missing. Usage: npm run assets
import { execFile } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chromium } from '@playwright/test';
import { buildCourier } from './build-courier.mjs';
import { buildCrowd } from './build-crowd.mjs';
import { buildFacades } from './build-facades.mjs';

const run = promisify(execFile);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const raw = join(root, '.cache/raw');
const out = join(root, 'client/public/assets');
const config = JSON.parse(await readFile(join(root, 'tools/assets.json'), 'utf8'));
const MAPS = [['Diffuse', 'diff'], ['nor_gl', 'nor'], ['arm', 'arm']];

for (const d of ['models', 'sky', 'audio', 'textures']) await mkdir(join(out, d), { recursive: true });
await mkdir(raw, { recursive: true });

async function get(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} for ${url}`);
  return res;
}

async function fetchMissing() {
  for (const s of config.sources) {
    const file = join(raw, s.raw);
    if (existsSync(file)) continue;
    if (s.zipEntry) throw new Error(`Download ${s.url}, extract ${s.zipEntry}, and save it as ${file}`);
    await writeFile(file, Buffer.from(await (await get(s.url)).arrayBuffer()));
  }
  for (const t of config.textures) {
    const missing = MAPS.filter(([, k]) => !existsSync(join(raw, `${t}_${k}.jpg`)));
    if (!missing.length) continue;
    const files = await (await get(`https://api.polyhaven.com/files/${t}`)).json();
    for (const [name, k] of missing) {
      await writeFile(join(raw, `${t}_${k}.jpg`), Buffer.from(await (await get(files[name]['1k'].jpg.url)).arrayBuffer()));
    }
  }
}

const encoder = join(root, 'tools/encode-texture.mjs');
/** True when the output is newer than both its source and the encoder, so it can be kept. */
const fresh = (from, to) => existsSync(to) && statSync(to).mtimeMs > Math.max(statSync(from).mtimeMs, statSync(encoder).mtimeMs);

async function textures() {
  const drawn = join(root, '.cache/facades');
  const facades = (await buildFacades(drawn)).map(([name, k]) => [join(drawn, `${name}_${k}.png`), join(out, 'textures', `${name}_${k}.ktx2`), k]);
  const jobs = config.textures.flatMap((t) => MAPS.map(([, k]) => [join(raw, `${t}_${k}.jpg`), join(out, 'textures', `${t}_${k}.ktx2`), k]))
    .concat(facades)
    .filter(([from, to]) => process.argv.includes('--force') || !fresh(from, to));
  const worker = async () => {
    for (let job; (job = jobs.shift()); ) await run(process.execPath, [encoder, ...job]);
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(6, availableParallelism() - 2)) }, worker));
}

/** Older Safari cannot decode Ogg, so decode it in Chromium and store small mono WAV files. */
async function audio() {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    for (const s of config.sources.filter((s) => s.raw.endsWith('.ogg'))) {
      const b64 = (await readFile(join(raw, s.raw))).toString('base64');
      const wav = await page.evaluate(async (data) => {
        const rate = 32000;
        const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
        const src = await new OfflineAudioContext(1, 1, rate).decodeAudioData(bytes.buffer);
        const ctx = new OfflineAudioContext(1, src.length, rate);
        const node = ctx.createBufferSource();
        node.buffer = src;
        node.connect(ctx.destination);
        node.start();
        const pcm = (await ctx.startRendering()).getChannelData(0);
        const v = new DataView(new ArrayBuffer(44 + pcm.length * 2));
        const text = (o, t) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
        text(0, 'RIFF'); v.setUint32(4, 36 + pcm.length * 2, true); text(8, 'WAVEfmt ');
        v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
        v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
        text(36, 'data'); v.setUint32(40, pcm.length * 2, true);
        pcm.forEach((x, i) => v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, x)) * 32767, true));
        let bin = '';
        for (const b of new Uint8Array(v.buffer)) bin += String.fromCharCode(b);
        return btoa(bin);
      }, b64);
      await writeFile(join(out, s.output), Buffer.from(wav, 'base64'));
    }
  } finally {
    await browser.close();
  }
}

async function manifest() {
  const rows = config.sources.map((s) => `| \`${s.output}\` | [${s.title}](${s.page}) | ${s.author} | ${s.license} | ${s.changes} |`);
  const infos = await Promise.all(config.textures.map(async (t) => [t, await (await get(`https://api.polyhaven.com/info/${t}`)).json()]));
  for (const [t, info] of infos) {
    rows.push(`| \`textures/${t}_*.ktx2\` | [${info.name}](https://polyhaven.com/a/${t}) | ${Object.keys(info.authors).join(', ')}, Poly Haven | CC0-1.0 | Converted to KTX2 |`);
  }
  await writeFile(join(root, 'ASSETS.md'), `# Assets

Generated by \`npm run assets\` from \`tools/assets.json\`. Do not edit by hand.

Every third-party asset is [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). Paths are relative to \`client/public/assets\`.

| File | Source | Author | License | Changes |
|---|---|---|---|---|
${rows.join('\n')}

\`models/crowd.glb\` is a lighter copy of \`models/courier.glb\`, made by \`tools/build-crowd.mjs\`, for people seen in numbers.

## Original work

| Item | Where |
|---|---|
| Courier outfit colours and shoulder bag | \`tools/build-courier.mjs\`, \`client/src/player/avatar.ts\` |
| Building fronts and window lights | \`tools/build-facades.mjs\` |
| City layout, buildings and street props | \`shared/src/city.ts\`, \`client/src/city\` |
| Hatchback, coupe and van models | \`client/src/vehicles/model.ts\` |
| Pistol, rifle and bat models, kick, rifle pose and falling | \`client/src/player/weapons.ts\`, \`avatar.ts\`, \`ragdoll.ts\` |
| Fight sounds, synthesised | \`client/src/audio/synth.ts\` |
| Horns, engines passing by, crickets, city hum and job jingles, synthesised | \`client/src/audio/synth.ts\` |
| Missions, minimap, job markers | \`shared/src/missions.ts\`, \`client/src/ui/minimap.ts\`, \`client/src/render/markers.ts\` |
| Pickups, practice targets, sparks and smoke | \`client/src/render/fight.ts\` |
| Weapon icons | \`client/src/ui/fightUi.ts\` |
| App icons | \`tools/build-icons.mjs\` |
| Install screenshots, taken from the game | \`client/public/screenshots\` |
`);
}

await fetchMissing();
await Promise.all([
  textures(),
  audio(),
  buildCourier(join(raw, 'ual1.glb'), join(out, 'models/courier.glb')).then(() => buildCrowd(join(out, 'models/courier.glb'), join(out, 'models/crowd.glb'))),
  ...config.sources.filter((s) => s.raw.endsWith('.hdr')).map((s) => copyFile(join(raw, s.raw), join(out, s.output))),
  manifest(),
]);
console.log('Courier model:', ((await stat(join(out, 'models/courier.glb'))).size / 1e6).toFixed(2), 'MB');
