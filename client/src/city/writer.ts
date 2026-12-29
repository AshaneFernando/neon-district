import { BufferAttribute, BufferGeometry, Color, Mesh, type Group } from 'three';
import { GROUND_KNOTS, groundHeight } from '@calder/shared';
import type { MaterialName, Surfaces } from '../render/surfaces.ts';

type P = readonly [number, number, number];
type Uv = readonly [number, number];
const colors = new Map<number, Color>();
const toColor = (hex: number): Color => {
  let c = colors.get(hex);
  if (!c) colors.set(hex, (c = new Color(hex)));
  return c;
};

class Buffers {
  position: number[] = []; normal: number[] = []; uv: number[] = []; color: number[] = []; index: number[] = [];
}

/** Collects quads by material, then turns each material into one mesh. */
export class MeshWriter {
  private readonly parts = new Map<MaterialName, Buffers>();

  /** Corners run anticlockwise as seen from the visible side, starting bottom left. */
  quad(material: MaterialName, a: P, b: P, c: P, d: P, uv: readonly [Uv, Uv, Uv, Uv], tint = 0xffffff): void {
    let p = this.parts.get(material);
    if (!p) this.parts.set(material, (p = new Buffers()));
    const start = p.position.length / 3;
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = d[0] - a[0], vy = d[1] - a[1], vz = d[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const n = Math.hypot(nx, ny, nz) || 1;
    nx /= n; ny /= n; nz /= n;
    const t = toColor(tint);
    for (const [i, q] of [a, b, c, d].entries()) {
      p.position.push(...q);
      p.normal.push(nx, ny, nz);
      p.uv.push(...uv[i]!);
      p.color.push(t.r, t.g, t.b);
    }
    p.index.push(start, start + 1, start + 2, start, start + 2, start + 3);
  }

  /** A flat or sloped patch that follows the ground, split wherever the slope changes. */
  ground(material: MaterialName, x0: number, x1: number, z0: number, z1: number, lift: number, size: number, tint?: number): void {
    if (x1 <= x0 || z1 <= z0) return;
    const cuts = [z0, ...GROUND_KNOTS.filter((k) => k > z0 && k < z1), z1];
    for (let i = 0; i < cuts.length - 1; i++) {
      const n = cuts[i]!, s = cuts[i + 1]!;
      const hn = groundHeight(n) + lift, hs = groundHeight(s) + lift;
      this.quad(material, [x0, hs, s], [x1, hs, s], [x1, hn, n], [x0, hn, n], [[x0 / size, s / size], [x1 / size, s / size], [x1 / size, n / size], [x0 / size, n / size]], tint);
    }
  }

  /** A vertical wall. Seen from outside, it runs left to right from the first point to the second. */
  wall(material: MaterialName, x0: number, z0: number, x1: number, z1: number, y0: number, y1: number, uv: { u0: number; u1: number; v0: number; v1: number }, tint?: number): void {
    this.quad(material, [x0, y0, z0], [x1, y0, z1], [x1, y1, z1], [x0, y1, z0], [[uv.u0, uv.v1], [uv.u1, uv.v1], [uv.u1, uv.v0], [uv.u0, uv.v0]], tint);
  }

  /** An upright box without a bottom, textured in metres. */
  box(material: MaterialName, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, size: number, tint?: number): void {
    const w = (x1 - x0) / size, d = (z1 - z0) / size, v = { v0: 0, v1: (y1 - y0) / size };
    this.wall(material, x0, z1, x1, z1, y0, y1, { u0: 0, u1: w, ...v }, tint);
    this.wall(material, x1, z1, x1, z0, y0, y1, { u0: 0, u1: d, ...v }, tint);
    this.wall(material, x1, z0, x0, z0, y0, y1, { u0: 0, u1: w, ...v }, tint);
    this.wall(material, x0, z0, x0, z1, y0, y1, { u0: 0, u1: d, ...v }, tint);
    this.quad(material, [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], [[0, d], [w, d], [w, 0], [0, 0]], tint);
  }

  addTo(group: Group, surfaces: Surfaces, castShadow: boolean): void {
    for (const [name, p] of this.parts) {
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(new Float32Array(p.position), 3));
      g.setAttribute('normal', new BufferAttribute(new Float32Array(p.normal), 3));
      g.setAttribute('uv', new BufferAttribute(new Float32Array(p.uv), 2));
      g.setAttribute('color', new BufferAttribute(new Float32Array(p.color), 3));
      g.setIndex(p.index);
      const mesh = new Mesh(g, surfaces[name]);
      mesh.castShadow = castShadow && name !== 'asphalt' && name !== 'marking' && name !== 'grass';
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      group.add(mesh);
    }
  }
}
