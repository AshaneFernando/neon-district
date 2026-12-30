import { BoxGeometry, BufferAttribute, Color, CylinderGeometry, DynamicDrawUsage, IcosahedronGeometry, InstancedMesh, Matrix4, MeshStandardMaterial, Quaternion, Vector3, type BufferGeometry, type Material, type Scene } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Prop, PropKind } from '@calder/shared';
import { limitShadows, shadows } from '../render/merge.ts';
import type { Surfaces } from '../render/surfaces.ts';

function paint(g: BufferGeometry, hex: number, shade = 0): BufferGeometry {
  const c = new Color(hex);
  const plain = g.index ? g.toNonIndexed() : g;
  const p = plain.getAttribute('position');
  const colors = new Float32Array(p.count * 3);
  plain.computeBoundingBox();
  const { min, max } = plain.boundingBox!;
  for (let i = 0; i < p.count; i++) {
    // Darker toward the bottom, which stands in for shade inside leaves.
    const k = 1 - shade * (1 - (p.getY(i) - min.y) / (max.y - min.y));
    colors.set([c.r * k, c.g * k, c.b * k], i * 3);
  }
  plain.setAttribute('color', new BufferAttribute(colors, 3));
  return plain;
}
const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number): BufferGeometry => paint(new BoxGeometry(w, h, d).translate(x, y, z), hex);

/** @param detail 1 up close, 0 for the simpler shape used in the distance. */
function tree(detail: 0 | 1): BufferGeometry {
  const blob = (r: number, x: number, y: number, z: number, hex: number): BufferGeometry => paint(new IcosahedronGeometry(detail ? r : r * 1.08, detail).scale(1, 0.86, 1).translate(x, y, z), hex, 0.45);
  return mergeGeometries([
    paint(new CylinderGeometry(0.11, 0.19, 2.6, detail ? 7 : 4).translate(0, 1.3, 0), 0x5a4634),
    blob(1.55, 0, 3.7, 0, 0x55793a), blob(1.15, 0.95, 3.1, 0.35, 0x4c6e35), blob(1.1, -0.8, 3.2, -0.5, 0x5f8540), blob(0.95, 0.1, 4.75, 0.1, 0x688f47),
  ]);
}
function lamp(): BufferGeometry {
  return mergeGeometries([paint(new CylinderGeometry(0.055, 0.09, 6.2, 8).translate(0, 3.1, 0), 0x39434a), box(1.7, 0.07, 0.07, 0.8, 6.15, 0, 0x39434a), box(0.62, 0.1, 0.24, 1.5, 6.14, 0, 0x39434a)]);
}
function bench(): BufferGeometry {
  return mergeGeometries([box(1.7, 0.07, 0.45, 0, 0.45, 0, 0x8a6742), box(1.7, 0.4, 0.06, 0, 0.78, -0.22, 0x8a6742), box(0.07, 0.45, 0.42, -0.7, 0.22, 0, 0x2f363b), box(0.07, 0.45, 0.42, 0.7, 0.22, 0, 0x2f363b)]);
}
/** A ship-to-shore crane with its arm out over the water, toward +Z. */
function crane(): BufferGeometry {
  const parts: BufferGeometry[] = [];
  for (const x of [-7, 7]) {
    for (const z of [-6, 6]) parts.push(box(0.9, 24, 0.9, x, 12, z, 0xffffff));
    parts.push(box(0.7, 0.9, 12, x, 8, 0, 0xffffff), box(0.8, 1.2, 12, x, 23.6, 0, 0xffffff));
  }
  for (const z of [-6, 6]) parts.push(box(14, 1, 0.8, 0, 23.6, z, 0xffffff));
  for (const x of [-1.7, 1.7]) parts.push(box(0.7, 1.4, 58, x, 25.4, 12, 0xffffff));
  parts.push(box(0.9, 11, 0.9, 0, 31, -2, 0xffffff), box(5, 3.2, 6, 0, 27.6, -12, 0xc9ccc8), box(2.6, 2.4, 2.6, 0, 23.4, 20, 0x4a555b), box(0.1, 14, 0.1, -1, 17, 20, 0x222222), box(0.1, 14, 0.1, 1, 17, 20, 0x222222), box(6, 0.5, 2.4, 0, 10, 20, 0x3b4348));
  return mergeGeometries(parts);
}

/** The lists are only refilled now and then, so shadows start a little early. */
const MARGIN = 14;
const MAX: Record<PropKind, number> = { tree: 900, lamp: 500, container: 420, bench: 160, crane: 4 };
/** Furthest distance each kind is drawn at. Cranes are landmarks, so they always show. */
const REACH: Record<PropKind, number> = { tree: 1, lamp: 1, container: 1.6, bench: 0.6, crane: Infinity };

/** Street furniture, drawn as one instanced mesh per kind however many are visible. */
export class Props {
  readonly lampGlow = new MeshStandardMaterial({ color: 0x2b2f33, emissive: 0xffd49a, emissiveIntensity: 0 });
  private readonly meshes = new Map<PropKind, InstancedMesh>();
  private readonly heads: InstancedMesh;
  private readonly farTrees: InstancedMesh;
  /** How many of each stand near enough for their shadow to be seen. */
  private readonly shadowed = new Map<InstancedMesh, number>();
  private farShadows = 0;

  constructor(scene: Scene, surfaces: Surfaces) {
    const container = new BoxGeometry(6.06, 2.59, 2.44).translate(0, 1.3, 0);
    const uv = container.getAttribute('uv') as BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * (i < 8 ? 1.2 : 3), uv.getY(i) * 1.3);
    // White vertex colours, because the shared material multiplies by them.
    container.setAttribute('color', new BufferAttribute(new Float32Array(uv.count * 3).fill(1), 3));
    const make = (geometry: BufferGeometry, material: Material, count: number, shadow = true): InstancedMesh => {
      const m = new InstancedMesh(geometry, material, count);
      m.instanceMatrix.setUsage(DynamicDrawUsage);
      m.castShadow = shadow;
      m.receiveShadow = true;
      // Contents change with the camera, so a fixed bounding sphere would cull them wrongly.
      m.frustumCulled = false;
      m.count = 0;
      m.setColorAt(0, new Color(1, 1, 1));
      scene.add(m);
      limitShadows(m, () => this.shadowed.get(m) ?? 0);
      return m;
    };
    this.meshes.set('tree', make(tree(1), surfaces.painted, MAX.tree));
    this.farTrees = make(tree(0), surfaces.painted, MAX.tree);
    limitShadows(this.farTrees, () => this.farShadows);
    this.meshes.set('lamp', make(lamp(), surfaces.painted, MAX.lamp));
    this.meshes.set('bench', make(bench(), surfaces.painted, MAX.bench));
    this.meshes.set('crane', make(crane(), surfaces.painted, MAX.crane));
    this.meshes.set('container', make(container, surfaces.iron, MAX.container));
    this.heads = make(new BoxGeometry(0.5, 0.05, 0.2).translate(1.5, 6.07, 0), this.lampGlow, MAX.lamp, false);
  }

  /** Refills the instances with the nearest props. Call when the player has moved a fair distance. */
  refresh(props: Prop[], x: number, z: number, detail: number): void {
    const m = new Matrix4(), q = new Quaternion(), up = new Vector3(0, 1, 0), at = new Vector3(), s = new Vector3(), tint = new Color();
    for (const [kind, mesh] of this.meshes) {
      const near = props.filter((p) => p.kind === kind).map((p) => ({ p, d: Math.hypot(p.x - x, p.z - z) })).filter((e) => e.d < detail * REACH[kind]).sort((a, b) => a.d - b.d).slice(0, MAX[kind]);
      // Trees further away are drawn with a simpler shape.
      const close = kind === 'tree' ? near.filter((e) => e.d < detail * 0.3).length : near.length, seen = (e: { d: number }): boolean => e.d < shadows.reach + MARGIN;
      near.forEach(({ p }, i) => {
        const to = i < close ? mesh : this.farTrees, n = i < close ? i : i - close;
        m.compose(at.set(p.x, p.y, p.z), q.setFromAxisAngle(up, p.yaw), s.setScalar(p.scale));
        to.setMatrixAt(n, m);
        to.setColorAt(n, tint.set(p.tint));
        if (kind === 'lamp') this.heads.setMatrixAt(i, m);
      });
      this.fill(mesh, close);
      this.shadowed.set(mesh, kind === 'crane' ? close : near.slice(0, close).filter(seen).length);
      if (kind === 'tree') {
        this.fill(this.farTrees, near.length - close);
        this.farShadows = near.slice(close).filter(seen).length;
      }
      if (kind === 'lamp') this.fill(this.heads, near.length);
    }
  }

  private fill(mesh: InstancedMesh, count: number): void {
    mesh.count = count;
    mesh.visible = count > 0;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }
}
