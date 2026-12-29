// Draws original building fronts as tiling textures. Each tile is 4 window bays wide and 4 floors tall.
// Outputs PNGs for the KTX2 encoder: colour, packed occlusion/roughness/metalness, and night-time window light.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';

const SIZE = 1024, CELL = SIZE / 4;
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rect = (x, y, w, h, fill, extra = '') => `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" fill="${fill}" ${extra}/>`;
const WARM = ['#ffd9a0', '#ffc67a', '#ffe7c2', '#e9f0ff'];

/** Each style returns wall colour plus the windows in one cell, in 0 to 1 cell units. */
const STYLES = {
  // Rendered walls with tall sash windows and stone sills.
  plaster: { wall: '#d9d4c8', rough: 225, windows: [[0.27, 0.2, 0.46, 0.6]], frame: '#f2efe6', sill: '#b9b2a2', panes: [2, 3], band: '#c9c3b4', lit: 0.4 },
  // Concrete office with wide ribbon windows.
  office: { wall: '#a9adae', rough: 205, windows: [[0.03, 0.24, 0.94, 0.52]], frame: '#4c5358', sill: '#8d9293', panes: [3, 1], band: '#979c9d', lit: 0.3 },
  // Glass curtain wall.
  glass: { wall: '#59656c', rough: 120, windows: [[0.02, 0.03, 0.46, 0.78], [0.52, 0.03, 0.46, 0.78]], frame: '#39444b', sill: '#6c7a82', panes: [1, 1], band: '#4a565d', lit: 0.35 },
  // House: painted wall, wide spacing, smaller windows.
  house: { wall: '#e2dccd', rough: 230, windows: [[0.3, 0.27, 0.4, 0.42]], frame: '#fbf8ef', sill: '#a79e8c', panes: [2, 2], band: '#e2dccd', lit: 0.5 },
  // Street-level shops: one floor used, four shopfronts side by side, repeated.
  shop: { wall: '#74695c', rough: 190, windows: [[0.06, 0.26, 0.6, 0.62], [0.71, 0.24, 0.22, 0.74]], frame: '#2c2f31', sill: '#5a5148', panes: [2, 1], band: null, lit: 0.75 },
};
const AWNINGS = ['#b5442c', '#2f6b62', '#c99432', '#39507a'];

export async function buildFacades(out) {
  await mkdir(out, { recursive: true });
  await Promise.all(Object.entries(STYLES).map(async ([name, s], index) => {
    const r = rng(1000 + index);
    let diff = rect(0, 0, SIZE, SIZE, s.wall), arm = rect(0, 0, SIZE, SIZE, `rgb(255,${s.rough},0)`), glow = rect(0, 0, SIZE, SIZE, '#000');
    // Faint staining so large walls are not flat colour.
    for (let i = 0; i < 90; i++) diff += rect(r() * SIZE, r() * SIZE, 6 + r() * 40, 60 + r() * 240, r() < 0.5 ? '#000' : '#fff', `opacity="${(0.012 + r() * 0.02).toFixed(3)}"`);
    for (let row = 0; row < 4; row++) {
      if (s.band) {
        diff += rect(0, row * CELL + CELL * 0.955, SIZE, CELL * 0.045, s.band) + rect(0, row * CELL + CELL * 0.985, SIZE, CELL * 0.015, '#000', 'opacity=".22"');
      }
      for (let col = 0; col < 4; col++) {
        const x0 = col * CELL, y0 = row * CELL;
        const lit = r() < s.lit, tone = WARM[Math.floor(r() * WARM.length)], bright = 0.45 + r() * 0.55;
        s.windows.forEach(([wx, wy, ww, wh]) => {
          const x = x0 + wx * CELL, y = y0 + wy * CELL, w = ww * CELL, h = wh * CELL, f = 5;
          diff += rect(x - f - 3, y - f - 3, w + 2 * f + 6, h + 2 * f + 6, '#000', 'opacity=".18"') + rect(x - f, y - f, w + 2 * f, h + 2 * f, s.frame);
          const g = 26 + Math.floor(r() * 26);
          diff += rect(x, y, w, h, `rgb(${g},${g + 12},${g + 18})`) + rect(x, y, w, h * 0.35, '#9fc0cc', 'opacity=".14"');
          arm += rect(x - f, y - f, w + 2 * f, h + 2 * f, 'rgb(210,120,0)') + rect(x, y, w, h, 'rgb(255,22,60)');
          if (lit) glow += rect(x, y, w, h, tone, `opacity="${bright.toFixed(2)}"`);
          if (r() < 0.45 && name !== 'shop') {
            const drop = h * (0.2 + r() * 0.35);
            diff += rect(x, y, w, drop, '#cfc6b2', 'opacity=".75"');
            if (lit) glow += rect(x, y, w, drop, '#000', 'opacity=".45"');
          }
          for (let p = 1; p < s.panes[0]; p++) { const bar = rect(x + (w * p) / s.panes[0] - 2, y, 4, h, s.frame); diff += bar; glow += rect(x + (w * p) / s.panes[0] - 2, y, 4, h, '#000'); }
          for (let p = 1; p < s.panes[1]; p++) { diff += rect(x, y + (h * p) / s.panes[1] - 2, w, 4, s.frame); glow += rect(x, y + (h * p) / s.panes[1] - 2, w, 4, '#000'); }
          diff += rect(x - 9, y + h + f, w + 18, 8, s.sill) + rect(x - 9, y + h + f + 8, w + 18, 4, '#000', 'opacity=".25"');
        });
        if (name === 'shop') {
          const c = AWNINGS[(col + row) % 4];
          diff += rect(x0 + 6, y0 + CELL * 0.03, CELL - 12, CELL * 0.13, c) + rect(x0 + CELL * 0.18, y0 + CELL * 0.075, CELL * 0.64, CELL * 0.035, '#f4ead0', 'opacity=".85"');
          for (let k = 0; k < 8; k++) diff += rect(x0 + 10 + k * 20, y0 + CELL * 0.17, 20, CELL * 0.07, k % 2 ? '#f4ead0' : c);
          glow += rect(x0 + CELL * 0.18, y0 + CELL * 0.075, CELL * 0.64, CELL * 0.035, '#ffdca8');
        }
      }
    }
    const save = (kind, body) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}">${body}</svg>`)).png().toBuffer().then(async (png) => {
      const file = join(out, `facade_${name}_${kind}.png`);
      const old = await readFile(file).catch(() => null);
      if (!old?.equals(png)) await writeFile(file, png);
    });
    await Promise.all([save('diff', diff), save('arm', arm), save('glow', glow)]);
  }));
  return Object.keys(STYLES).flatMap((n) => ['diff', 'arm', 'glow'].map((k) => [`facade_${n}`, k]));
}
