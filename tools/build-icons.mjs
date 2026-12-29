// Draws the app icons: a road running to the horizon under a harbour sun. Usage: node tools/build-icons.mjs
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const out = join(fileURLToPath(new URL('..', import.meta.url)), 'client/public/icons');
await mkdir(out, { recursive: true });
// Everything important sits inside the central 80%, so Android can mask it to any shape.
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
<defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#16323b"/><stop offset="1" stop-color="#e0632b"/></linearGradient></defs>
<rect width="512" height="512" fill="url(#s)"/><circle cx="256" cy="236" r="92" fill="#f3e3b0"/>
<rect y="286" width="512" height="226" fill="#1d2730"/>
<path d="M226 286h60l120 226H106z" fill="#39454f"/>
<path d="M252 296h8l3 34h-14zM247 346h18l5 50h-28zM240 414h32l8 98h-48z" fill="#f3e3b0"/></svg>`;
await Promise.all([[192, 'icon-192'], [512, 'icon-512'], [180, 'apple-touch-icon'], [32, 'favicon']]
  .map(([size, name]) => sharp(Buffer.from(svg), { density: 144 }).resize(size, size).png().toFile(join(out, `${name}.png`))));
