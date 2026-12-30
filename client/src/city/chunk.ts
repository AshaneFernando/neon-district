import { Group, type Mesh } from 'three';
import { CITY, groundHeight, lowestGround, Rng, type Block, type Building, type City, type Prop, type Rect, type Road } from '@calder/shared';
import type { Surfaces } from '../render/surfaces.ts';
import { surfaceSize } from '../render/surfaces.ts';
import { MeshWriter } from './writer.ts';

export interface ChunkData { rect: Rect; blocks: Block[]; roads: Road[]; buildings: Building[]; props: Prop[] }

const clip = (a: Rect, b: Rect): Rect | null => {
  const r = { x0: Math.max(a.x0, b.x0), x1: Math.min(a.x1, b.x1), z0: Math.max(a.z0, b.z0), z1: Math.min(a.z1, b.z1) };
  return r.x1 > r.x0 && r.z1 > r.z0 ? r : null;
};
export const roadRect = (r: Road): Rect => r.along === 'x' ? { x0: r.from, x1: r.to, z0: r.at - r.width / 2, z1: r.at + r.width / 2 } : { x0: r.at - r.width / 2, x1: r.at + r.width / 2, z0: r.from, z1: r.to };

/** Sorts the city into chunks once, so building a chunk never searches the whole city. */
export function splitCity(city: City): ChunkData[] {
  const n = (CITY.half * 2) / CITY.chunk;
  const chunks: ChunkData[] = [];
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const x0 = -CITY.half + i * CITY.chunk, z0 = -CITY.half + j * CITY.chunk;
      const rect = { x0, x1: x0 + CITY.chunk, z0, z1: Math.min(CITY.quay, z0 + CITY.chunk) };
      const inside = (x: number, z: number): boolean => x >= rect.x0 && x < rect.x1 && z >= rect.z0 && z < z0 + CITY.chunk;
      chunks.push({
        rect,
        blocks: city.blocks.filter((b) => clip(b, rect)), roads: city.roads.filter((r) => clip(roadRect(r), rect)),
        buildings: city.buildings.filter((b) => inside((b.x0 + b.x1) / 2, (b.z0 + b.z1) / 2)), props: city.props.filter((p) => inside(p.x, p.z)),
      });
    }
  }
  return chunks;
}

const STONE = 0xc9c6bd, WHITE = 0xe9e6da, YELLOW = 0xe0b040;
const ROOFS = [0x8c4a38, 0x6d3f36, 0x4e565e, 0x7a5a45];

function writeGround(w: MeshWriter, c: ChunkData, crossings: Road[]): void {
  for (const road of c.roads) {
    const r = clip(roadRect(road), c.rect)!;
    if (road.along === 'x') {
      w.ground('asphalt', r.x0, r.x1, r.z0, r.z1, 0, surfaceSize('asphalt'));
      continue;
    }
    // The crossing road already covers each junction, so leave a gap there.
    let z = r.z0;
    for (const cross of crossings) {
      const a = cross.at - cross.width / 2, b = cross.at + cross.width / 2;
      if (b <= z || a >= r.z1) continue;
      w.ground('asphalt', r.x0, r.x1, z, Math.min(a, r.z1), 0, surfaceSize('asphalt'));
      z = b;
    }
    w.ground('asphalt', r.x0, r.x1, z, r.z1, 0, surfaceSize('asphalt'));
  }
  for (const b of c.blocks) {
    const r = clip(b, c.rect)!;
    if (b.zone === 'docks') {
      w.ground('concrete', r.x0, r.x1, r.z0, r.z1, 0, surfaceSize('concrete'), 0xb9b6ad);
      continue;
    }
    const green = b.zone === 'park' || b.zone === 'housing';
    const s = CITY.sidewalk;
    const lawn = green ? clip({ x0: b.x0 + s, x1: b.x1 - s, z0: b.z0 + s, z1: b.z1 - s }, c.rect) : null;
    if (lawn) {
      w.ground('grass', lawn.x0, lawn.x1, lawn.z0, lawn.z1, CITY.kerb, surfaceSize('grass'), 0xa9bd8c);
      w.ground('concrete', r.x0, r.x1, r.z0, lawn.z0, CITY.kerb, surfaceSize('concrete'), STONE);
      w.ground('concrete', r.x0, r.x1, lawn.z1, r.z1, CITY.kerb, surfaceSize('concrete'), STONE);
      w.ground('concrete', r.x0, lawn.x0, lawn.z0, lawn.z1, CITY.kerb, surfaceSize('concrete'), STONE);
      w.ground('concrete', lawn.x1, r.x1, lawn.z0, lawn.z1, CITY.kerb, surfaceSize('concrete'), STONE);
    } else {
      w.ground('concrete', r.x0, r.x1, r.z0, r.z1, CITY.kerb, surfaceSize('concrete'), STONE);
    }
    writeKerb(w, b, r);
  }
}

function writeKerb(w: MeshWriter, b: Block, r: Rect): void {
  const uv = { u0: 0, u1: 1, v0: 0, v1: 0.05 };
  const k = CITY.kerb;
  if (r.z1 === b.z1) w.wall('concrete', r.x0, r.z1, r.x1, r.z1, groundHeight(r.z1) - 0.1, groundHeight(r.z1) + k, uv, WHITE);
  if (r.z0 === b.z0) w.wall('concrete', r.x1, r.z0, r.x0, r.z0, groundHeight(r.z0) - 0.1, groundHeight(r.z0) + k, uv, WHITE);
  // Side kerbs follow the slope in short pieces.
  for (let z = r.z0; z < r.z1; z += 8) {
    const e = Math.min(r.z1, z + 8), h0 = groundHeight(z), h1 = groundHeight(e);
    const f = [[0, 0.05], [1, 0.05], [1, 0], [0, 0]] as const;
    if (r.x1 === b.x1) w.quad('concrete', [r.x1, h1 - 0.1, e], [r.x1, h0 - 0.1, z], [r.x1, h0 + k, z], [r.x1, h1 + k, e], f, WHITE);
    if (r.x0 === b.x0) w.quad('concrete', [r.x0, h0 - 0.1, z], [r.x0, h1 - 0.1, e], [r.x0, h1 + k, e], [r.x0, h0 + k, z], f, WHITE);
  }
}

function writeMarkings(w: MeshWriter, c: ChunkData, roads: Road[]): void {
  const lift = 0.015;
  for (const road of c.roads) {
    const along = road.along === 'x';
    const start = along ? c.rect.x0 : c.rect.z0, end = along ? c.rect.x1 : c.rect.z1;
    const crossing = roads.filter((r) => r.along !== road.along && road.at > r.from - 8 && road.at < r.to + 8);
    const strip = (t0: number, t1: number, o0: number, o1: number, tint: number): void =>
      along ? w.ground('marking', t0, t1, road.at + o0, road.at + o1, lift, 1, tint) : w.ground('marking', road.at + o0, road.at + o1, t0, t1, lift, 1, tint);
    const free = (t0: number, t1: number): boolean => t0 > road.from && t1 < road.to && crossing.every((r) => t1 < r.at - r.width / 2 - 4.5 || t0 > r.at + r.width / 2 + 4.5);
    const wide = road.width > 10;
    for (let t = Math.ceil(start / 6) * 6; t < end; t += 6) {
      if (free(t, t + 6)) {
        if (wide) {
          strip(t, t + 6, -0.2, -0.08, YELLOW);
          strip(t, t + 6, 0.08, 0.2, YELLOW);
          for (const o of [-3.4, 3.4]) strip(t, t + 2.6, o - 0.06, o + 0.06, WHITE);
        } else strip(t, t + 2.6, -0.07, 0.07, WHITE);
      }
    }
    // Zebra crossings on each side of a junction.
    for (const r of crossing) {
      for (const s of [-1, 1]) {
        const t = r.at + s * (r.width / 2 + 2.2);
        if (t < start || t >= end || t < road.from || t > road.to) continue;
        for (let o = -road.width / 2 + 0.6; o < road.width / 2 - 0.5; o += 1.1) strip(t - 1.2, t + 1.2, o, o + 0.55, WHITE);
      }
    }
  }
}

function writeBuilding(w: MeshWriter, b: Building): void {
  const rng = new Rng(b.seed + 7);
  const foot = lowestGround(b.z0, b.z1) - 0.3, top = b.base + b.height;
  const metres = b.style === 'brick' || b.style === 'iron';
  const sides = [[b.x0, b.z1, b.x1, b.z1], [b.x1, b.z1, b.x1, b.z0], [b.x1, b.z0, b.x0, b.z0], [b.x0, b.z0, b.x0, b.z1]] as const;
  for (const [x0, z0, x1, z1] of sides) {
    const length = Math.hypot(x1 - x0, z1 - z0);
    if (foot < b.base) w.wall('concrete', x0, z0, x1, z1, foot, b.base, { u0: 0, u1: length / 3, v0: 0, v1: (b.base - foot) / 3 }, 0x9d9a92);
    if (metres) {
      const s = surfaceSize(b.style as 'brick' | 'iron');
      w.wall(b.style, x0, z0, x1, z1, b.base, top, { u0: 0, u1: length / s, v0: 0, v1: b.height / s }, b.tint);
      continue;
    }
    // Whole windows only: the building sizes are already multiples of one bay.
    const u0 = rng.int(0, 3) / 4, u1 = u0 + Math.round(length / CITY.bay) / 4;
    const floors = b.shop ? b.floors - 1 : b.floors, v0 = rng.int(0, 3) / 4;
    const split = b.shop ? b.base + CITY.floor : b.base;
    w.wall(b.style, x0, z0, x1, z1, split, top, { u0, u1, v0, v1: v0 + floors / 4 }, b.tint);
    if (b.shop) w.wall('shop', x0, z0, x1, z1, b.base, split, { u0, u1, v0, v1: v0 + 0.25 });
  }
  if (b.gable) writeGable(w, b, top, rng);
  else w.quad('concrete', [b.x0, top, b.z1], [b.x1, top, b.z1], [b.x1, top, b.z0], [b.x0, top, b.z0], [[0, (b.z1 - b.z0) / 3], [(b.x1 - b.x0) / 3, (b.z1 - b.z0) / 3], [(b.x1 - b.x0) / 3, 0], [0, 0]], 0x8f8d88);
}

export const gableRise = (b: Building): number => Math.min(b.style === 'iron' ? 3 : 3.6, (b.z1 - b.z0) * 0.32);

function writeGable(w: MeshWriter, b: Building, top: number, rng: Rng): void {
  const zm = (b.z0 + b.z1) / 2, ridge = top + gableRise(b), e = b.style === 'iron' ? 0 : 0.45;
  const drop = (e * (ridge - top)) / (zm - b.z0);
  const tint = b.style === 'iron' ? 0x8b979c : rng.pick(ROOFS);
  const wall = b.style === 'iron' ? 'iron' : 'painted';
  const wallTint = b.style === 'iron' ? b.tint : 0xd9d2c2;
  const uv = [[0, 0], [1, 0], [1, 1], [0, 1]] as const;
  w.quad('painted', [b.x0 - e, top - drop, b.z1 + e], [b.x1 + e, top - drop, b.z1 + e], [b.x1 + e, ridge, zm], [b.x0 - e, ridge, zm], uv, tint);
  w.quad('painted', [b.x1 + e, top - drop, b.z0 - e], [b.x0 - e, top - drop, b.z0 - e], [b.x0 - e, ridge, zm], [b.x1 + e, ridge, zm], uv, tint);
  w.quad(wall, [b.x1, top, b.z1], [b.x1, top, b.z0], [b.x1, ridge, zm], [b.x1, ridge, zm], uv, wallTint);
  w.quad(wall, [b.x0, top, b.z0], [b.x0, top, b.z1], [b.x0, ridge, zm], [b.x0, ridge, zm], uv, wallTint);
}

/** Roof edges, plant and other small shapes that only matter up close. */
function writeBuildingDetail(w: MeshWriter, b: Building): void {
  if (b.gable) return;
  const rng = new Rng(b.seed + 31);
  const top = b.base + b.height, t = 0.3, h = 0.8, tint = b.style === 'glass' ? 0x6f7b82 : 0xc9c4b8;
  w.box('painted', b.x0 - 0.12, b.x1 + 0.12, top - 0.25, top + h, b.z1 - t, b.z1 + 0.12, 1, tint);
  w.box('painted', b.x0 - 0.12, b.x1 + 0.12, top - 0.25, top + h, b.z0 - 0.12, b.z0 + t, 1, tint);
  w.box('painted', b.x0 - 0.12, b.x0 + t, top - 0.25, top + h, b.z0 + t, b.z1 - t, 1, tint);
  w.box('painted', b.x1 - t, b.x1 + 0.12, top - 0.25, top + h, b.z0 + t, b.z1 - t, 1, tint);
  for (let i = rng.int(1, 4); i > 0; i--) {
    const x = rng.range(b.x0 + 2, b.x1 - 4), z = rng.range(b.z0 + 2, b.z1 - 4);
    w.box('painted', x, x + rng.range(1.2, 2.6), top, top + rng.range(0.9, 2.2), z, z + rng.range(1.2, 2.4), 1, 0x9aa0a3);
  }
}

/** One 128 m square. `core` is visible at any distance; `detail` only close up. */
export class Chunk {
  readonly core = new Group();
  readonly detail = new Group();

  constructor(readonly data: ChunkData, roads: Road[], surfaces: Surfaces) {
    const core = new MeshWriter();
    writeGround(core, data, roads.filter((r) => r.along === 'x').sort((a, b) => a.at - b.at));
    for (const b of data.buildings) writeBuilding(core, b);
    core.addTo(this.core, surfaces, true);
    const detail = new MeshWriter();
    writeMarkings(detail, data, roads);
    for (const b of data.buildings) writeBuildingDetail(detail, b);
    detail.addTo(this.detail, surfaces, true);
    // Nothing here ever moves.
    for (const g of [this.core, this.detail]) {
      g.updateMatrixWorld(true);
      g.matrixWorldAutoUpdate = false;
    }
  }

  dispose(): void {
    for (const g of [this.core, this.detail]) {
      g.removeFromParent();
      for (const m of g.children) (m as Mesh).geometry.dispose();
    }
  }
}

/** Distance from a point to the nearest edge of a chunk. */
export const distanceTo = (r: Rect, x: number, z: number): number => Math.hypot(Math.max(r.x0 - x, 0, x - r.x1), Math.max(r.z0 - z, 0, z - r.z1));
