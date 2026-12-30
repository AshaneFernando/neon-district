import { CITY, generateCity, groundHeight, spotAt } from './city.ts';
import { MISSIONS, type Mission, type Race } from './missions.ts';

export interface Flat { x: number; z: number }
/** A point to drive through, and the fastest sensible speed there in m/s. */
export interface PathPoint extends Flat { speed: number }

/** Where two roads meet. `arms` lists the junctions reached by going east, south, west and north, or -1. */
export interface Junction extends Flat { id: number; arms: [number, number, number, number]; /** Half widths of the west-east and north-south roads. */ halfX: number; halfZ: number }
/** One piece of pavement or road crossing for people. */
export interface Walk { a: number; b: number; crossing: boolean; length: number }
export interface Streets {
  cols: number;
  junctions: Junction[];
  corners: Flat[];
  walks: Walk[];
  /** Pieces that meet at each corner. */
  walksAt: number[][];
}

/** Middle of the pavement, measured from the edge of the road. */
const PAVEMENT = 3.1;
/** Cars stop this far before the road they are about to cross, which leaves room for people. */
const STOP_BACK = 5.4;

let cached: Streets | null = null;
/** Works out how cars and people can get around, from the road plan alone. */
export function streets(): Streets {
  if (cached) return cached;
  const { roads } = generateCity();
  const across = roads.filter((r) => r.along === 'x').sort((a, b) => a.at - b.at);
  const xs = [...new Set(roads.filter((r) => r.along === 'z').map((r) => r.at))].sort((a, b) => a - b), cols = xs.length;
  const down = (x: number, z0: number, z1: number): boolean => roads.some((r) => r.along === 'z' && r.at === x && r.from <= z0 && r.to >= z1);
  const junctions: Junction[] = across.flatMap((road, j) => xs.map((x, i) => {
    const id = j * cols + i;
    return {
      id, x, z: road.at, halfX: road.width / 2, halfZ: roads.find((r) => r.along === 'z' && r.at === x)!.width / 2,
      arms: [
        i + 1 < cols ? id + 1 : -1, across[j + 1] && down(x, road.at, across[j + 1]!.at) ? id + cols : -1,
        i > 0 ? id - 1 : -1, across[j - 1] && down(x, across[j - 1]!.at, road.at) ? id - cols : -1,
      ] as Junction['arms'],
    };
  }));
  // Four corners each, numbered north-west, north-east, south-west, south-east.
  const corners = junctions.flatMap((n) => [-1, 1].flatMap((sz) => [-1, 1].map((sx) => ({ x: n.x + sx * (n.halfZ + PAVEMENT), z: n.z + sz * (n.halfX + PAVEMENT) }))));
  const walks: Walk[] = [], walksAt: number[][] = corners.map(() => []);
  const join = (a: number, b: number, crossing: boolean): void => {
    walksAt[a]!.push(walks.length);
    walksAt[b]!.push(walks.length);
    walks.push({ a, b, crossing, length: Math.hypot(corners[a]!.x - corners[b]!.x, corners[a]!.z - corners[b]!.z) });
  };
  for (const n of junctions) {
    const c = n.id * 4, [east, south, west, north] = n.arms;
    // Where a road is missing, the pavement simply carries on.
    join(c, c + 1, north >= 0);
    join(c + 2, c + 3, south >= 0);
    join(c, c + 2, west >= 0);
    join(c + 1, c + 3, east >= 0);
    if (east >= 0) for (const s of [0, 2]) join(c + s + 1, east * 4 + s, false);
    if (south >= 0) for (const s of [0, 1]) join(c + 2 + s, south * 4 + s, false);
  }
  return (cached = { cols, junctions, corners, walks, walksAt });
}

/** Height of the pavement or road surface for people. The docks have no kerb. */
export const walkHeight = (z: number, crossing: boolean): number => groundHeight(z) + (crossing || z > 311 ? 0 : CITY.kerb);

/** Height of the ground under someone at any point of the city's streets. */
export function footing(x: number, z: number): number {
  const road = generateCity().roads.some((r) => (r.along === 'x' ? Math.abs(z - r.at) < r.width / 2 && x > r.from && x < r.to : Math.abs(x - r.at) < r.width / 2 && z > r.from && z < r.to));
  return walkHeight(z, road);
}

/** The right-hand lane from one junction to its neighbour, stopping short of both. It bends out around parked cars. */
export function lane(from: number, to: number): PathPoint[] {
  const { junctions } = streets(), a = junctions[from]!, b = junctions[to]!;
  const dx = Math.sign(b.x - a.x), dz = Math.sign(b.z - a.z), half = dx ? a.halfX : a.halfZ;
  const length = Math.abs(b.x - a.x) + Math.abs(b.z - a.z), begin = (dx ? a.halfZ : a.halfX) + STOP_BACK, end = length - (dx ? b.halfZ : b.halfX) - STOP_BACK;
  const usual = half > 6 ? 3.2 : 2.1, narrow = half > 6 ? 2.9 : 1.15, speed = half > 6 ? 13.5 : 11;
  const rx = -dz, rz = dx;
  const parked = generateCity().parking.map((p) => ({ along: (p.x - a.x) * dx + (p.z - a.z) * dz, side: (p.x - a.x) * rx + (p.z - a.z) * rz })).filter((p) => p.side > 0 && p.side < half + 1 && p.along > begin - 8 && p.along < end + 8);
  const points: PathPoint[] = [], n = Math.ceil((end - begin) / 3);
  for (let i = 0; i <= n; i++) {
    const t = begin + ((end - begin) * i) / n;
    const squeeze = Math.max(0, ...parked.map((p) => Math.min(1, 2 - Math.abs(p.along - t) / 7)));
    const off = usual + (narrow - usual) * squeeze;
    points.push({ x: a.x + dx * t + rx * off, z: a.z + dz * t + rz * off, speed });
  }
  return points;
}

/** Fastest speed through each bend for a given sideways grip, applied to a path in place. */
export function limitBends(path: PathPoint[], grip: number, top = Infinity): PathPoint[] {
  for (let i = 1; i < path.length - 1; i++) {
    const a = path[i - 1]!, b = path[i]!, c = path[i + 1]!;
    const ux = b.x - a.x, uz = b.z - a.z, vx = c.x - b.x, vz = c.z - b.z, lu = Math.hypot(ux, uz), lv = Math.hypot(vx, vz);
    const angle = Math.abs(Math.atan2(ux * vz - uz * vx, ux * vx + uz * vz));
    b.speed = Math.min(b.speed, top, angle < 1e-3 ? Infinity : Math.sqrt((grip * (lu + lv)) / 2 / angle));
  }
  return path;
}

/** A smooth curve through a junction, between the end of one lane and the start of another. */
export function turn(a: PathPoint[], b: PathPoint[], grip = 3.2): PathPoint[] {
  const p = a.at(-1)!, q = b[0]!, before = a.at(-2)!, after = b[1]!;
  const reach = Math.hypot(q.x - p.x, q.z - p.z), unit = (f: Flat, t: Flat): Flat => { const l = Math.hypot(t.x - f.x, t.z - f.z); return { x: (t.x - f.x) / l, z: (t.z - f.z) / l }; };
  const u = unit(before, p), v = unit(q, after), k = reach * 0.42;
  const c1 = { x: p.x + u.x * k, z: p.z + u.z * k }, c2 = { x: q.x - v.x * k, z: q.z - v.z * k };
  const n = Math.max(3, Math.ceil(reach / 1.8)), points: PathPoint[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, s = 1 - t, w = [s ** 3, 3 * s * s * t, 3 * s * t * t, t ** 3] as const;
    points.push({ x: w[0] * p.x + w[1] * c1.x + w[2] * c2.x + w[3] * q.x, z: w[0] * p.z + w[1] * c1.z + w[2] * c2.z + w[3] * q.z, speed: Math.min(a.at(-1)!.speed, b[0]!.speed) });
  }
  return limitBends(points, grip).slice(1, -1);
}

/** Closest point on any road, and the two junctions it lies between. */
export function nearestRoad(p: Flat): { a: number; b: number; x: number; z: number; distance: number } {
  let best = { a: 0, b: 0, x: 0, z: 0, distance: Infinity };
  const { junctions } = streets();
  for (const n of junctions) for (const to of [n.arms[0], n.arms[1]]) {
    if (to < 0) continue;
    const m = junctions[to]!, x = Math.min(m.x, Math.max(n.x, p.x)), z = Math.min(m.z, Math.max(n.z, p.z)), distance = Math.hypot(x - p.x, z - p.z);
    if (distance < best.distance) best = { a: n.id, b: to, x, z, distance };
  }
  return best;
}

export interface Route { points: Flat[]; via: number[]; length: number }
/** Shortest way by road. @param ahead Junction the traveller is facing, when they should not turn round. */
export function route(from: Flat, to: Flat, ahead = -1): Route {
  const { junctions } = streets(), s = nearestRoad(from), e = nearestRoad(to);
  const gap = (n: number, p: Flat): number => Math.abs(junctions[n]!.x - p.x) + Math.abs(junctions[n]!.z - p.z);
  const direct = Math.abs(s.x - e.x) + Math.abs(s.z - e.z);
  if (s.a === e.a && s.b === e.b && (ahead < 0 || gap(ahead, e) <= gap(ahead, s))) return { points: [s, e].map(({ x, z }) => ({ x, z })), via: [], length: direct };
  const cost = junctions.map(() => Infinity), back = junctions.map(() => -1), open = new Set<number>();
  for (const n of [s.a, s.b]) if (ahead < 0 || n === ahead) {
    cost[n] = gap(n, s);
    open.add(n);
  }
  while (open.size) {
    let n = -1;
    for (const o of open) if (n < 0 || cost[o]! < cost[n]!) n = o;
    open.delete(n);
    for (const m of junctions[n]!.arms) {
      if (m < 0) continue;
      const c = cost[n]! + gap(m, junctions[n]!);
      // Going straight back at the first junction would be the turn we are avoiding.
      if (c >= cost[m]! || (ahead >= 0 && n === ahead && back[n] === -1 && m === (s.a === ahead ? s.b : s.a))) continue;
      cost[m] = c;
      back[m] = n;
      open.add(m);
    }
  }
  const last = cost[e.a]! + gap(e.a, e) < cost[e.b]! + gap(e.b, e) ? e.a : e.b, via: number[] = [];
  for (let n = last; n >= 0; n = back[n]!) via.unshift(n);
  return { points: [{ x: s.x, z: s.z }, ...via.map((n) => ({ x: junctions[n]!.x, z: junctions[n]!.z })), { x: e.x, z: e.z }], via, length: cost[last]! + gap(last, e) };
}

/** Joins lanes and turns into one path through a list of neighbouring junctions. */
export function drivePath(via: number[], grip = 3.2): PathPoint[] {
  const path: PathPoint[] = [];
  let before: PathPoint[] | null = null;
  for (let i = 0; i + 1 < via.length; i++) {
    const next = lane(via[i]!, via[i + 1]!);
    if (before) path.push(...turn(before, next, grip));
    path.push(...next);
    before = next;
  }
  return path;
}

/** The fast way round for a race: early, wide bends, and speed limited only by grip. */
export function racingLine(via: number[], top: number, grip: number): PathPoint[] {
  const path: PathPoint[] = [];
  let before: PathPoint[] | null = null;
  for (let i = 0; i + 1 < via.length; i++) {
    const next = lane(via[i]!, via[i + 1]!).slice(3, -3);
    if (before) path.push(...turn(before, next, grip));
    path.push(...next);
    before = next;
  }
  for (const p of path) p.speed = top;
  return limitBends(path, grip);
}

/** Fills in the junctions between corners that lie on the same road. */
export function expandCorners(corners: readonly (readonly [number, number])[]): number[] {
  const { cols } = streets(), out: number[] = [];
  corners.forEach(([c, r], i) => {
    const next = corners[i + 1];
    out.push(r * cols + c);
    if (!next) return;
    const dc = Math.sign(next[0] - c), dr = Math.sign(next[1] - r);
    for (let x = c + dc, y = r + dr; x !== next[0] || y !== next[1]; x += dc, y += dr) out.push(y * cols + x);
  });
  return out;
}

export interface JobPlace {
  start: Flat & { y: number };
  stops: (Flat & { y: number })[];
  /** Seconds allowed. */
  limit: number;
  /** For races: what to drive through in order, ending on the start line, and the whole way round. */
  checkpoints: (Flat & { y: number })[];
  /** Junctions passed, with the ones either side of the start line at both ends. */
  via: number[];
  length: number;
  /** Direction of the start, as a yaw. */
  yaw: number;
}

const raise = (p: Flat): Flat & { y: number } => ({ x: p.x, y: groundHeight(p.z), z: p.z });
function racePlace(m: Race): JobPlace {
  const { junctions, cols } = streets(), start = spotAt(m.start, 'road'), { row, col, side } = m.start;
  const ahead = row * cols + col + (side > 0 ? 1 : 0), behind = row * cols + col + (side > 0 ? 0 : 1);
  const line = [behind % cols, row] as const, once = expandCorners([line, ...m.corners, line]).slice(1), via = [behind];
  for (let i = 0; i < m.laps; i++) via.push(...once);
  via.push(ahead);
  const checkpoints: (Flat & { y: number })[] = [];
  let length = 0;
  for (let l = 0; l < m.laps; l++) {
    once.forEach((n, i) => {
      const before = once[i - 1] ?? behind, after = once[i + 1] ?? ahead, corner = junctions[before]!.x !== junctions[after]!.x && junctions[before]!.z !== junctions[after]!.z;
      if (corner || i % 3 === 2) checkpoints.push(raise(junctions[n]!));
    });
    checkpoints.push(raise(start));
  }
  let at: Flat = start;
  for (const c of checkpoints) {
    length += Math.abs(c.x - at.x) + Math.abs(c.z - at.z);
    at = c;
  }
  return { start: raise(start), stops: [], limit: Math.round(length / 9 + 30), checkpoints, via, length, yaw: side > 0 ? Math.PI / 2 : -Math.PI / 2 };
}

let places: JobPlace[] | null = null;
/** Where every mission happens and how long it allows. */
export function jobPlaces(): JobPlace[] {
  return (places ??= MISSIONS.map((m: Mission) => {
    if (m.kind === 'race') return racePlace(m);
    const start = spotAt(m.start, 'kerb'), stops = m.stops.map((s) => spotAt(s.at, 'road'));
    let at: Flat = start, length = 0;
    for (const s of stops) {
      length += route(at, s).length;
      at = s;
    }
    return { start: raise(start), stops: stops.map(raise), limit: Math.round(length / m.pace + m.spare), checkpoints: [], via: [], length, yaw: m.start.side > 0 ? Math.PI / 2 : -Math.PI / 2 };
  }));
}
