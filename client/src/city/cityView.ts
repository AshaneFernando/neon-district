import { Group, Mesh, MeshStandardMaterial, PlaneGeometry, type Scene } from 'three';
import { CITY, generateCity, GROUND_KNOTS, groundHeight, lowestGround, type City, type Prop } from '@calder/shared';
import type { Physics } from '../physics/physics.ts';
import { surfaceSize, type Surfaces } from '../render/surfaces.ts';
import { Chunk, distanceTo, gableRise, splitCity, type ChunkData } from './chunk.ts';
import { Props } from './props.ts';
import { MeshWriter } from './writer.ts';

const REFRESH_DISTANCE = 12;

/** Streams city chunks around the player: at most one is built per frame, nearest first. */
export class CityView {
  readonly city: City = generateCity();
  readonly props: Props;
  readonly lamps: Prop[];
  private readonly chunks = new Map<ChunkData, Chunk>();
  private readonly data = splitCity(this.city);
  private viewDistance = 500;
  private detailDistance = 200;
  private refreshed = { x: Infinity, z: Infinity };

  constructor(private readonly scene: Scene, private readonly surfaces: Surfaces) {
    this.props = new Props(scene, surfaces);
    this.lamps = this.city.props.filter((p) => p.kind === 'lamp');
    this.addSurroundings();
  }

  setDistances(view: number): void {
    this.viewDistance = view;
    this.detailDistance = Math.min(260, view * 0.55);
    this.refreshed = { x: Infinity, z: Infinity };
  }

  get loaded(): number {
    return this.chunks.size;
  }

  /** Builds everything within a distance at once. Used while loading and after a respawn far away. */
  preload(x: number, z: number, distance: number): void {
    for (const d of this.data) if (!this.chunks.has(d) && distanceTo(d.rect, x, z) < distance) this.build(d);
    this.update(x, z);
  }

  /** Returns true when new meshes appeared. */
  update(x: number, z: number): boolean {
    let nearest: ChunkData | null = null, best = Infinity;
    for (const d of this.data) {
      const distance = distanceTo(d.rect, x, z);
      const chunk = this.chunks.get(d);
      if (chunk) {
        chunk.detail.visible = distance < this.detailDistance;
        // The gap between load and unload distance stops chunks flipping on and off at the edge.
        if (distance > this.viewDistance + CITY.chunk * 0.5) {
          chunk.dispose();
          this.chunks.delete(d);
        }
      } else if (distance < this.viewDistance && distance < best) {
        best = distance;
        nearest = d;
      }
    }
    if (nearest) this.build(nearest);
    if (Math.hypot(x - this.refreshed.x, z - this.refreshed.z) > REFRESH_DISTANCE) {
      this.refreshed = { x, z };
      this.props.refresh(this.city.props, x, z, this.detailDistance);
    }
    return nearest !== null;
  }

  private build(d: ChunkData): void {
    const chunk = new Chunk(d, this.city.roads, this.surfaces);
    this.scene.add(chunk.core, chunk.detail);
    this.chunks.set(d, chunk);
  }

  /** The harbour, the boundary walls and the land beyond them. */
  private addSurroundings(): void {
    const { half: h, quay, waterLevel } = CITY;
    const water = new Mesh(new PlaneGeometry(5000, 2600).rotateX(-Math.PI / 2), new MeshStandardMaterial({ color: 0x1c4048, roughness: 0.12, metalness: 0.1 }));
    water.position.set(0, waterLevel, quay + 1298);
    water.receiveShadow = true;
    this.scene.add(water);

    const w = new MeshWriter();
    const land = surfaceSize('grass') * 2;
    w.ground('grass', -1400, -h, -1500, quay, -0.05, land, 0x8fa277);
    w.ground('grass', h, 1400, -1500, quay, -0.05, land, 0x8fa277);
    w.ground('grass', -h, h, -1500, -h, -0.05, land, 0x8fa277);
    w.wall('concrete', -1400, quay, 1400, quay, waterLevel - 2, 0, { u0: 0, u1: 900, v0: 0, v1: 1.4 }, 0x8d8b84);
    const cuts = [-h, ...GROUND_KNOTS, quay];
    for (let i = 0; i < cuts.length - 1; i++) {
      const a = cuts[i]!, b = cuts[i + 1]!, top = Math.max(groundHeight(a), groundHeight(b)) + WALL, foot = lowestGround(a, b) - 0.5;
      w.box('brick', -h - 0.5, -h, foot, top, a, b, 2.5, 0xb9aea4);
      w.box('brick', h, h + 0.5, foot, top, a, b, 2.5, 0xb9aea4);
    }
    w.box('brick', -h - 0.5, h + 0.5, groundHeight(-h) - 0.5, groundHeight(-h) + WALL, -h - 0.5, -h, 2.5, 0xb9aea4);
    const group = new Group();
    w.addTo(group, this.surfaces, false);
    this.scene.add(group);
  }
}

const WALL = 3.2;
const TILE = 64;

/** Creates every solid in the city. All of them exist from the start, so nobody can fall through an unloaded street. */
export function addCityColliders(physics: Physics, city: City): void {
  const { half: h, quay, kerb } = CITY;
  /**
   * Slabs whose tops follow the ground. Exact, because the ground is flat between slope changes.
   * Pieces stay small: collision queries lose precision on very large shapes and can miss them.
   */
  const slab = (x0: number, x1: number, z0: number, z1: number, lift: number, depth: number): void => {
    const columns = Math.ceil((x1 - x0) / TILE);
    if (columns > 1) {
      const w = (x1 - x0) / columns;
      for (let i = 0; i < columns; i++) slab(x0 + i * w, x0 + (i + 1) * w, z0, z1, lift, depth);
      return;
    }
    const cuts = [z0, ...GROUND_KNOTS.filter((k) => k > z0 && k < z1), z1].flatMap((a, i, all) => {
      const next = all[i + 1];
      if (next === undefined) return [a];
      const n = Math.ceil((next - a) / TILE);
      return Array.from({ length: n }, (_, j) => a + ((next - a) * j) / n);
    });
    for (let i = 0; i < cuts.length - 1; i++) {
      const a = cuts[i]!, b = cuts[i + 1]!, ya = groundHeight(a) + lift, yb = groundHeight(b) + lift;
      if (ya === yb) physics.addStaticBox({ x: (x0 + x1) / 2, y: ya - depth / 2, z: (a + b) / 2 }, { x: (x1 - x0) / 2, y: depth / 2, z: (b - a) / 2 });
      else physics.addStaticHull(new Float32Array([x0, ya, a, x1, ya, a, x0, yb, b, x1, yb, b, x0, ya - depth, a, x1, ya - depth, a, x0, yb - depth, b, x1, yb - depth, b]));
    }
  };
  slab(-h, h, -h, quay, 0, 3);
  for (const b of city.blocks) if (b.zone !== 'docks') slab(b.x0, b.x1, b.z0, b.z1, kerb, 1);
  for (const s of [-1, 1]) physics.addStaticBox({ x: s * (h + 0.5), y: 20, z: 0 }, { x: 0.5, y: 30, z: h });
  physics.addStaticBox({ x: 0, y: 40, z: -h - 0.5 }, { x: h, y: 20, z: 0.5 });

  for (const b of city.buildings) {
    const foot = lowestGround(b.z0, b.z1) - 1, top = b.base + b.height, zm = (b.z0 + b.z1) / 2;
    physics.addStaticBox({ x: (b.x0 + b.x1) / 2, y: (foot + top) / 2, z: zm }, { x: (b.x1 - b.x0) / 2, y: (top - foot) / 2, z: (b.z1 - b.z0) / 2 });
    if (b.gable) {
      const r = top + gableRise(b);
      physics.addStaticHull(new Float32Array([b.x0, top, b.z0, b.x1, top, b.z0, b.x0, top, b.z1, b.x1, top, b.z1, b.x0, r, zm, b.x1, r, zm]));
    }
  }
  for (const p of city.props) {
    if (p.kind === 'tree') physics.addStaticPost(p.x, p.y, p.z, 3, 0.2 * p.scale);
    else if (p.kind === 'lamp') physics.addStaticPost(p.x, p.y, p.z, 6, 0.1);
    else if (p.kind === 'container') physics.addStaticBox({ x: p.x, y: p.y + 1.3, z: p.z }, { x: 3.03, y: 1.3, z: 1.22 });
    else if (p.kind === 'bench') {
      const across = Math.abs(Math.sin(p.yaw)) > 0.5;
      physics.addStaticBox({ x: p.x, y: p.y + 0.3, z: p.z }, { x: across ? 0.24 : 0.85, y: 0.3, z: across ? 0.85 : 0.24 });
    } else for (const x of [-7, 7]) for (const z of [-6, 6]) physics.addStaticBox({ x: p.x + x, y: 12, z: p.z + z }, { x: 0.45, y: 12, z: 0.45 });
  }
}
