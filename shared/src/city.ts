import { MISSIONS, type Spot } from './missions.ts';
import { Rng } from './rng.ts';

/**
 * Port Calder. +X is east and +Z is south, towards the harbour.
 * Hillside housing climbs in terraces to the north, offices and market streets fill the middle,
 * and container docks line the southern quay.
 */
export const CITY = {
  half: 512, chunk: 128, quay: 400, waterLevel: -2.2, kerb: 0.14, sidewalk: 3.2, floor: 3.3, bay: 3.2,
} as const;

export type Zone = 'housing' | 'market' | 'centre' | 'park' | 'docks';
export type FacadeStyle = 'plaster' | 'office' | 'glass' | 'house' | 'brick' | 'iron';

export interface Rect { x0: number; x1: number; z0: number; z1: number }
export interface Road { /** Direction of travel. */ along: 'x' | 'z'; at: number; from: number; to: number; width: number }
export interface Block extends Rect { zone: Zone }
export interface Building extends Rect { base: number; height: number; floors: number; style: FacadeStyle; shop: boolean; gable: boolean; tint: number; seed: number }
export type PropKind = 'tree' | 'lamp' | 'container' | 'bench' | 'crane';
export interface Prop { kind: PropKind; x: number; y: number; z: number; yaw: number; scale: number; tint: number }
export type VehicleKind = 'hatchback' | 'coupe' | 'van';
export interface Parking { kind: VehicleKind; x: number; y: number; z: number; yaw: number; tint: number }
/** Yaw 0 faces +Z, for people and vehicles alike. */
export interface City { roads: Road[]; blocks: Block[]; buildings: Building[]; props: Prop[]; parking: Parking[]; spawns: { x: number; y: number; z: number; yaw: number }[] }

/** Roads running north to south, by x position. */
const ROADS_Z = [[-462, 9], [-352, 9], [-236, 14], [-128, 9], [-20, 9], [84, 14], [196, 9], [310, 9], [452, 9]] as const;
/** Roads running west to east: z position, width, and terrace height. */
const ROADS_X = [[-462, 9, 34], [-368, 9, 22], [-272, 9, 10], [-176, 14, 0], [-84, 9, 0], [8, 9, 0], [104, 14, 0], [204, 9, 0], [304, 14, 0]] as const;
/** Pairs of neighbouring blocks joined into one, as [column, row]. The road between them is left out. */
const JOINED = [[3, 5], [6, 3], [1, 6], [2, 1]] as const;
const PARK = [3, 5] as const;

const FLAT_MARGIN = 4;
/** Height profile from north to south: level across every road, and sloped between them. */
const PROFILE: readonly (readonly [number, number])[] = ROADS_X.flatMap(([z, w, h]) => [[z - w / 2 - FLAT_MARGIN, h], [z + w / 2 + FLAT_MARGIN, h]] as const);

/** Z positions where the slope of the ground changes. */
export const GROUND_KNOTS: readonly number[] = PROFILE.map(([z]) => z).filter((z) => z < -160);

/** Road surface height. It only varies north to south, so roads never tilt sideways. */
export function groundHeight(z: number): number {
  if (z <= PROFILE[0]![0]) return PROFILE[0]![1];
  for (let i = 1; i < PROFILE.length; i++) {
    const [z1, h1] = PROFILE[i]!;
    if (z <= z1) {
      const [z0, h0] = PROFILE[i - 1]!;
      return h0 + ((h1 - h0) * (z - z0)) / (z1 - z0);
    }
  }
  return 0;
}

export const lowestGround = (z0: number, z1: number): number => Math.min(groundHeight(z0), groundHeight(z1));
export const highestGround = (z0: number, z1: number): number => Math.max(groundHeight(z0), groundHeight(z1));

const zoneFor = (col: number, row: number): Zone => {
  if (row <= 2) return 'housing';
  if (col >= 3 && col <= 6 && row <= 5) return 'centre';
  return 'market';
};

function roadsAndBlocks(): { roads: Road[]; blocks: Block[] } {
  const roads: Road[] = [];
  const blocks: Block[] = [];
  const west = ROADS_Z[0][0], east = ROADS_Z.at(-1)![0];
  for (const [z, width] of ROADS_X) roads.push({ along: 'x', at: z, from: west - 4.5, to: east + 4.5, width });
  ROADS_Z.forEach(([x, width], i) => {
    let from: number = ROADS_X[0][0];
    // A joined pair at column i - 1 swallows this road for one row.
    for (const [, row] of JOINED.filter(([col]) => col + 1 === i).sort((a, b) => a[1] - b[1])) {
      roads.push({ along: 'z', at: x, from, to: ROADS_X[row]![0], width });
      from = ROADS_X[row + 1]![0];
    }
    roads.push({ along: 'z', at: x, from, to: ROADS_X.at(-1)![0], width });
  });
  for (let row = 0; row < ROADS_X.length - 1; row++) {
    for (let col = 0; col < ROADS_Z.length - 1; col++) {
      if (JOINED.some(([c, r]) => c + 1 === col && r === row)) continue;
      const last = JOINED.some(([c, r]) => c === col && r === row) ? col + 2 : col + 1;
      blocks.push({
        x0: ROADS_Z[col]![0] + ROADS_Z[col]![1] / 2, x1: ROADS_Z[last]![0] - ROADS_Z[last]![1] / 2,
        z0: ROADS_X[row]![0] + ROADS_X[row]![1] / 2, z1: ROADS_X[row + 1]![0] - ROADS_X[row + 1]![1] / 2,
        zone: PARK[0] === col && PARK[1] === row ? 'park' : zoneFor(col, row),
      });
    }
  }
  // Green edge strips outside the ring road, then the dock apron.
  const { half, quay } = CITY;
  const inner = 4.5, south = ROADS_X.at(-1)![0] + 7;
  blocks.push({ x0: -half, x1: half, z0: -half, z1: ROADS_X[0][0] - inner, zone: 'park' });
  blocks.push({ x0: -half, x1: west - inner, z0: ROADS_X[0][0] - inner, z1: south, zone: 'park' });
  blocks.push({ x0: east + inner, x1: half, z0: ROADS_X[0][0] - inner, z1: south, zone: 'park' });
  blocks.push({ x0: -half, x1: half, z0: south, z1: quay, zone: 'docks' });
  return { roads, blocks };
}

const WALL_TINTS = [0xffffff, 0xf3dcc0, 0xe6c3a5, 0xcfdcd6, 0xf0e2b8, 0xd9b8a6, 0xc7cfdb];
const CAR_TINTS = [0xc8452e, 0x2f6f8f, 0xe8e4da, 0x2b2f33, 0xd8a531, 0x4d7a57, 0x8a8f94, 0x6b2f3f];
const CONTAINER_TINTS = [0xb5492f, 0x2f6b7a, 0xd0a23c, 0x5d7f4e, 0xa9b0b3, 0x8a3b52];

const snap = (length: number): number => Math.max(CITY.bay, Math.floor(length / CITY.bay) * CITY.bay);

function fillBlock(b: Block, rng: Rng, buildings: Building[], props: Prop[]): void {
  const inset = CITY.sidewalk + 1;
  const inner = { x0: b.x0 + inset, x1: b.x1 - inset, z0: b.z0 + inset, z1: b.z1 - inset };
  const w = inner.x1 - inner.x0, d = inner.z1 - inner.z0;
  const lot = b.zone === 'housing' ? 21 : b.zone === 'market' ? 25 : 31;
  const cols = Math.max(1, Math.round(w / lot)), rows = Math.max(1, Math.round(d / lot));
  const lw = w / cols, ld = d / rows;
  for (let i = 0; i < cols; i++) {
    for (let j = 0; j < rows; j++) {
      const cx = inner.x0 + (i + 0.5) * lw, cz = inner.z0 + (j + 0.5) * ld;
      const courtyard = i > 0 && i < cols - 1 && j > 0 && j < rows - 1;
      if (courtyard || rng.chance(b.zone === 'housing' ? 0.08 : 0.05)) {
        for (let k = 0; k < 3; k++) {
          const z = cz + rng.range(-0.35, 0.35) * ld;
          props.push({ kind: 'tree', x: cx + rng.range(-0.35, 0.35) * lw, y: groundHeight(z) + CITY.kerb, z, yaw: rng.range(0, 6.28), scale: rng.range(0.8, 1.25), tint: 0xffffff });
        }
        continue;
      }
      const gap = b.zone === 'housing' ? 7.5 : b.zone === 'market' ? 1.2 : 5;
      const bw = snap(lw - gap - (b.zone === 'housing' ? rng.range(0, 3) : 0)), bd = snap(ld - gap);
      const rect = { x0: cx - bw / 2, x1: cx + bw / 2, z0: cz - bd / 2, z1: cz + bd / 2 };
      let floors: number, style: FacadeStyle, shop = false, gable = false;
      if (b.zone === 'housing') {
        floors = 2; style = 'house'; gable = true;
      } else if (b.zone === 'market') {
        floors = rng.int(2, 5); style = rng.pick(['plaster', 'plaster', 'house', 'office'] as const); shop = rng.chance(0.75);
      } else {
        floors = rng.chance(0.2) ? rng.int(13, 19) : rng.int(5, 11); style = rng.pick(['office', 'glass', 'plaster'] as const); shop = rng.chance(0.35);
      }
      buildings.push({
        ...rect, base: highestGround(rect.z0, rect.z1) + CITY.kerb, height: floors * CITY.floor, floors, style, shop, gable,
        tint: style === 'glass' ? rng.pick([0xffffff, 0xcfe3ea, 0xd9d6c8]) : rng.pick(WALL_TINTS), seed: rng.int(0, 1023),
      });
      if (b.zone === 'housing' && rng.chance(0.7)) {
        const z = cz + ld * 0.42;
        props.push({ kind: 'tree', x: cx + lw * 0.4, y: groundHeight(z) + CITY.kerb, z, yaw: rng.range(0, 6.28), scale: rng.range(0.6, 0.95), tint: 0xffffff });
      }
    }
  }
}

function fillPark(b: Block, rng: Rng, props: Prop[]): void {
  const area = (b.x1 - b.x0) * (b.z1 - b.z0);
  for (let i = 0; i < area / 190; i++) {
    const x = rng.range(b.x0 + 4, b.x1 - 4), z = rng.range(b.z0 + 4, b.z1 - 4);
    props.push({ kind: 'tree', x, y: groundHeight(z) + CITY.kerb, z, yaw: rng.range(0, 6.28), scale: rng.range(0.85, 1.5), tint: 0xffffff });
  }
}

function fillDocks(b: Block, rng: Rng, buildings: Building[], props: Prop[]): void {
  for (let x = -480; x < 470; x += 64) {
    if (rng.chance(0.45)) {
      const w = snap(rng.range(36, 48));
      buildings.push({ x0: x, x1: x + w, z0: b.z0 + 8, z1: b.z0 + 8 + CITY.bay * 9, base: 0, height: 9.9, floors: 3, style: 'iron', shop: false, gable: true, tint: rng.pick([0xffffff, 0xd8c3b0, 0xb9ccd0]), seed: rng.int(0, 1023) });
    } else {
      for (let row = 0; row < 3; row++) {
        for (let col = 0; col < 6; col++) {
          const levels = rng.int(0, 3);
          for (let l = 0; l < levels; l++) props.push({ kind: 'container', x: x + 6 + col * 7.2, y: l * 2.6, z: b.z0 + 14 + row * 9, yaw: 0, scale: 1, tint: rng.pick(CONTAINER_TINTS) });
        }
      }
    }
  }
  for (const x of [-330, -90, 170, 390]) props.push({ kind: 'crane', x, y: 0, z: CITY.quay - 12, yaw: 0, scale: 1, tint: 0xd8772e });
}

/** True when a point is on, or within `margin` of, any road that crosses the given one. */
const nearCrossing = (roads: Road[], road: Road, t: number, margin: number): boolean =>
  roads.some((r) => r.along !== road.along && Math.abs(r.at - t) < r.width / 2 + margin && road.at > r.from - 8 && road.at < r.to + 8);

function furnishRoads(roads: Road[], rng: Rng, props: Prop[], parking: Parking[]): void {
  const kinds: VehicleKind[] = ['hatchback', 'coupe', 'van'];
  for (const road of roads) {
    let side = 1;
    for (let t = road.from + 20; t < road.to - 12; t += 28) {
      side = -side;
      if (nearCrossing(roads, road, t, 5)) continue;
      const off = side * (road.width / 2 + 0.7);
      const x = road.along === 'x' ? t : road.at + off, z = road.along === 'x' ? road.at + off : t;
      // The arm reaches over the road. At yaw 0 it points along +X.
      const yaw = road.along === 'x' ? (side > 0 ? Math.PI / 2 : -Math.PI / 2) : side > 0 ? Math.PI : 0;
      props.push({ kind: 'lamp', x, y: groundHeight(z) + CITY.kerb, z, yaw, scale: 1, tint: 0xffffff });
      const bench = rng.chance(0.18);
      if (bench && !nearCrossing(roads, road, t + 5, 6)) {
        const bx = road.along === 'x' ? t + 5 : road.at + side * (road.width / 2 + 2), bz = road.along === 'x' ? road.at + side * (road.width / 2 + 2) : t + 5;
        props.push({ kind: 'bench', x: bx, y: groundHeight(bz) + CITY.kerb, z: bz, yaw: yaw + Math.PI / 2, scale: 1, tint: 0xffffff });
      }
      // Park only on level streets, facing the direction of traffic on that side.
      const px = road.along === 'x' ? t + 12 : road.at - side * (road.width / 2 - 1.15), pz = road.along === 'x' ? road.at - side * (road.width / 2 - 1.15) : t + 12;
      if (rng.chance(0.13) && groundHeight(pz - 4) === groundHeight(pz + 4) && !nearCrossing(roads, road, t + 12, 9)) {
        const heading = road.along === 'x' ? (side < 0 ? Math.PI / 2 : -Math.PI / 2) : side < 0 ? Math.PI : 0;
        parking.push({ kind: kinds[parking.length % 3]!, x: px, y: groundHeight(pz), z: pz, yaw: heading, tint: rng.pick(CAR_TINTS) });
      }
    }
  }
}

/** Turns a described place into a point: in the nearer lane, at the kerb, or where a car parks. */
export function spotAt(s: Spot, where: 'road' | 'kerb' | 'parked'): { x: number; z: number } {
  const [z, width] = ROADS_X[s.row]!, x0 = ROADS_Z[s.col]![0], x1 = ROADS_Z[s.col + 1]![0];
  const x = x0 + (x1 - x0) * (s.along ?? 0.5), off = where === 'road' ? (width > 12 ? 3.2 : 2.1) : where === 'kerb' ? width / 2 + 1 : width / 2 - 1.15;
  return { x: x + (where === 'parked' ? s.side * 11 : 0), z: z + s.side * off };
}

let cached: City | null = null;

/** Builds the whole city description. It is pure data, so tests and a future server can use it too. */
export function generateCity(): City {
  if (cached) return cached;
  const rng = new Rng(20261229);
  const { roads, blocks } = roadsAndBlocks();
  const buildings: Building[] = [], props: Prop[] = [], parking: Parking[] = [];
  for (const b of blocks) {
    if (b.zone === 'park') fillPark(b, rng, props);
    else if (b.zone === 'docks') fillDocks(b, rng, buildings, props);
    else fillBlock(b, rng, buildings, props);
  }
  furnishRoads(roads, rng, props, parking);
  // Stops are kept clear, and a suitable car waits at the start of every job.
  const stops = MISSIONS.flatMap((m) => [spotAt(m.start, 'parked'), spotAt(m.start, 'road'), ...(m.kind === 'delivery' ? m.stops.map((s) => spotAt(s.at, 'road')) : [])]);
  // Races line up behind the start.
  for (const m of MISSIONS) if (m.kind === 'race') for (const back of [12, 24, 36]) stops.push({ ...spotAt(m.start, 'road'), x: spotAt(m.start, 'road').x - m.start.side * back });
  const open = parking.filter((p) => stops.every((s) => Math.hypot(p.x - s.x, p.z - s.z) > 13));
  parking.splice(0, parking.length, ...open);
  MISSIONS.forEach((m, i) => parking.push({ kind: m.car, ...spotAt(m.start, 'parked'), y: groundHeight(ROADS_X[m.start.row]![0]), yaw: m.start.side * (Math.PI / 2), tint: CAR_TINTS[i % CAR_TINTS.length]! }));
  // Three cars beside the first spawn point, one of each kind.
  (['coupe', 'hatchback', 'van'] as const).forEach((kind, i) => parking.push({ kind, x: -8 + i * 9, y: 0, z: 104 - 5.85, yaw: -Math.PI / 2, tint: [0xc8452e, 0xd8a531, 0xe8e4da][i]! }));
  const spawns = [
    { x: 1, y: 0.15, z: 94.5, yaw: 0 }, { x: -245, y: 0.15, z: -60, yaw: Math.PI / 2 }, { x: 330, y: 0.15, z: 112.5, yaw: Math.PI }, { x: -300, y: 0.02, z: 390, yaw: Math.PI }, { x: 120, y: 22.15, z: -361.5, yaw: Math.PI },
  ];
  // Keep a clear space around spawn points and the starter cars.
  const clear = [...spawns, ...parking.slice(-3)];
  const kept = props.filter((p) => p.kind === 'crane' || clear.every((c) => Math.hypot(p.x - c.x, p.z - c.z) > 3.5));
  const spaced = parking.filter((p, i) => parking.every((q, j) => j <= i || Math.hypot(p.x - q.x, p.z - q.z) > 7));
  return (cached = { roads, blocks, buildings, props: kept, parking: spaced, spawns });
}
