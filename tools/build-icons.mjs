// Draws the app icons: a road running to the horizon under a harbour sun. Usage: node tools/build-icons.mjs
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = fileURLToPath(new URL('..', import.meta.url)), out = join(root, 'client/public/icons');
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

// The apps. Android crops its icon to the middle two thirds, so there the same scene continues outwards.
const wide = svg.replace('viewBox="0 0 512 512"', 'viewBox="-128 -128 768 768"').replace('<rect width="512" height="512"', '<rect x="-128" y="-128" width="768" height="768"')
  .replace('<rect y="286" width="512" height="226"', '<rect x="-128" y="286" width="768" height="354"').replace('l120 226H106z', 'l188 354H38z').replace('l8 98h-48z', 'l18 226h-68z');
const round = svg.replace('<rect width', '<clipPath id="c"><circle cx="256" cy="256" r="256"/></clipPath><g clip-path="url(#c)"><rect width').replace('</svg>', '</g></svg>');
const draw = (source, size) => sharp(Buffer.from(source), { density: Math.max(72, (72 * size) / 512) }).resize(size, size).png();
const res = join(root, 'mobile/android/app/src/main/res'), xc = join(root, 'mobile/ios/App/App/Assets.xcassets'), store = join(root, 'mobile/store');
await mkdir(store, { recursive: true });
const banner = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 500"><defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#16323b"/><stop offset="1" stop-color="#e0632b"/></linearGradient></defs>
<rect width="1024" height="500" fill="url(#s)"/><circle cx="512" cy="262" r="120" fill="#f3e3b0"/><rect y="310" width="1024" height="190" fill="#1d2730"/>
<path d="M472 310h80l170 190H302z" fill="#39454f"/><path d="M507 322h10l5 34h-20zM499 374h26l7 44h-40zM487 438h50l10 62h-70z" fill="#f3e3b0"/></svg>`);
await Promise.all([
  ...[['mdpi', 1], ['hdpi', 1.5], ['xhdpi', 2], ['xxhdpi', 3], ['xxxhdpi', 4]].flatMap(([d, k]) => [
    draw(svg, 48 * k).toFile(join(res, `mipmap-${d}/ic_launcher.png`)), draw(round, 48 * k).toFile(join(res, `mipmap-${d}/ic_launcher_round.png`)), draw(wide, 108 * k).toFile(join(res, `mipmap-${d}/ic_launcher_foreground.png`))]),
  // Apple refuses icons with transparency.
  draw(svg, 1024).flatten({ background: '#16323b' }).removeAlpha().toFile(join(xc, 'AppIcon.appiconset/AppIcon-512@2x.png')),
  sharp({ create: { width: 1366, height: 1366, channels: 3, background: '#16323b' } }).composite([{ input: await draw(round, 240).toBuffer() }]).png({ palette: true }).toFile(join(xc, 'Splash.imageset/splash.png')),
  draw(svg, 512).toFile(join(store, 'google-play-icon.png')),
  sharp(banner).resize(1024, 500).flatten({ background: '#16323b' }).removeAlpha().png().toFile(join(store, 'google-play-banner.png')),
]);
