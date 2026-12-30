import { BODY, footing, inReach, MAX_FOLK, rayPerson, Rng, streets, TICK_DT, wrapAngle, type Flat, type Folk, type Point } from '@calder/shared';
import type { Player, World } from './world.ts';

const NEAR = 38, FAR = 85, LEAVE = 115;
const WALK = 1.35, RUN = 5.2;

export interface Person extends Folk {
  y: number;
  vx: number; vz: number;
  /** Corner they are walking to, and the one they left. */
  to: number; from: number;
  aim: Flat;
  crossing: boolean;
  /** Ticks left of waiting, lying down, or running away. */
  timer: number;
  fear: Flat | null;
  dodge: number;
  pace: number;
}

/** Everyone out for a walk. They have no body in the physics world, which keeps forty of them cheap. */
export class People {
  limit = 0;
  readonly list = new Map<number, Person>();
  private readonly rng = new Rng(4242);

  constructor(private readonly world: World, from: Folk[] = []) {
    for (const f of from) {
      const near = this.nearestCorner(f);
      this.list.set(f.n, { ...f, y: footing(f.x, f.z), vx: 0, vz: 0, to: near, from: near, aim: this.spot(near), crossing: false, timer: f.state === 'down' ? 90 : 0, fear: null, dodge: 0, pace: this.pace(f.n) });
    }
  }

  private pace(n: number): number {
    return WALK * (0.85 + ((n * 37) % 10) / 28);
  }
  private spot(corner: number): Flat {
    const c = streets().corners[corner]!;
    return { x: c.x + this.rng.range(-0.55, 0.55), z: c.z + this.rng.range(-0.55, 0.55) };
  }
  private nearestCorner(p: Flat): number {
    let best = 0, near = Infinity;
    streets().corners.forEach((c, i) => {
      const d = Math.hypot(c.x - p.x, c.z - p.z);
      if (d < near) [best, near] = [i, d];
    });
    return best;
  }

  update(tick: number, viewers: Player[]): void {
    const eyes = viewers.map((p) => this.world.where(p));
    if (tick % 12 === 0) this.populate(eyes);
    const moving = this.world.cars.filter((c) => !c.gone && Math.abs(c.speed) > 1.5);
    for (const p of this.list.values()) this.move(p, tick, moving);
  }

  private move(p: Person, tick: number, cars: World['cars']): void {
    if (p.timer > 0) p.timer--;
    for (const c of cars) {
      const x = p.x - c.position.x, z = p.z - c.position.z;
      if (Math.abs(x) > 14 || Math.abs(z) > 14 || Math.abs(c.position.y - p.y) > 2.5) continue;
      const sin = Math.sin(c.yaw), cos = Math.cos(c.yaw), along = x * sin + z * cos, side = x * cos - z * sin;
      if (Math.abs(along) < c.spec.length / 2 + 0.25 && Math.abs(side) < c.spec.width / 2 + 0.25) {
        const v = c.speed * 0.7, out = side < 0 ? -1 : 1;
        if (Math.abs(c.speed) > 3) this.fell(p, sin * v + cos * out * 2, cos * v - sin * out * 2, c.position);
        else {
          p.x += cos * out * 0.06;
          p.z -= sin * out * 0.06;
        }
        break;
      }
      const ahead = along * Math.sign(c.speed), soon = ahead / Math.abs(c.speed);
      // Jump aside, but nobody is quick enough every time.
      if (p.state !== 'down' && p.dodge <= 0 && ahead > 0 && soon < 1 && Math.abs(side) < c.spec.width / 2 + 0.7 && Math.abs(c.speed) > 3 && (tick + p.n) % 8 === 0) {
        const out = side < 0 ? -1 : 1;
        p.dodge = 34;
        p.vx = cos * out * 4.6;
        p.vz = -sin * out * 4.6;
      }
    }
    if (p.state === 'down') {
      p.vx *= 0.94;
      p.vz *= 0.94;
      p.speed = 0;
      this.shift(p);
      if (p.timer > 0) return;
      p.state = 'run';
      p.timer = 420;
      return;
    }
    if (p.dodge > 0) {
      p.dodge--;
      p.speed = 4.6;
      p.facing = Math.atan2(p.vx, p.vz);
      this.shift(p);
      return;
    }
    if (p.state === 'run' && p.timer <= 0) {
      p.state = 'walk';
      p.fear = null;
    }
    if (p.state === 'wait') {
      p.vx = p.vz = p.speed = 0;
      if (p.timer > 0 && (tick % 10 !== p.n % 10 || !this.clear(p))) return;
      p.state = 'walk';
      p.timer = 0;
    }
    const x = p.aim.x - p.x, z = p.aim.z - p.z, far = Math.hypot(x, z);
    if (far < 0.35) return this.choose(p);
    const speed = p.state === 'run' ? RUN : p.crossing ? Math.max(1.7, p.pace) : p.pace;
    p.speed += Math.max(-0.12, Math.min(0.12, speed - p.speed));
    p.vx = (x / far) * p.speed;
    p.vz = (z / far) * p.speed;
    p.facing += Math.max(-0.12, Math.min(0.12, wrapAngle(Math.atan2(x, z) - p.facing)));
    this.shift(p);
    for (const o of this.world.players.values()) {
      if (o.car >= 0) continue;
      const b = o.body.position, dx = p.x - b.x, dz = p.z - b.z, d = Math.hypot(dx, dz);
      if (d < 0.62 && d > 0.01) {
        p.x += (dx / d) * (0.62 - d);
        p.z += (dz / d) * (0.62 - d);
      }
    }
  }

  /** Moves by the current speed, but never into a building. */
  private shift(p: Person): void {
    const x = p.x + p.vx * TICK_DT, z = p.z + p.vz * TICK_DT;
    if (p.state === 'walk' || !this.world.city.buildings.some((b) => x > b.x0 - 0.3 && x < b.x1 + 0.3 && z > b.z0 - 0.3 && z < b.z1 + 0.3)) {
      p.x = x;
      p.z = z;
    }
    p.y = footing(p.x, p.z);
  }

  private choose(p: Person): void {
    const { walks, walksAt, corners } = streets(), at = p.to;
    const options = walksAt[at]!.map((i) => walks[i]!).map((w) => ({ w, to: w.a === at ? w.b : w.a }));
    let next: (typeof options)[number];
    if (p.state === 'run' && p.fear) {
      const { fear } = p, away = (o: { to: number }): number => Math.hypot(corners[o.to]!.x - fear.x, corners[o.to]!.z - fear.z);
      next = options.reduce((a, b) => (away(b) > away(a) ? b : a));
    } else {
      const onward = options.filter((o) => o.to !== p.from), quiet = onward.filter((o) => !o.w.crossing);
      next = this.rng.pick(quiet.length && this.rng.chance(0.6) ? quiet : onward.length ? onward : options);
    }
    p.from = at;
    p.to = next.to;
    p.aim = this.spot(next.to);
    p.crossing = next.w.crossing;
    if (p.crossing && p.state === 'walk' && !this.clear(p)) {
      p.state = 'wait';
      p.timer = 420;
      p.facing = Math.atan2(p.aim.x - p.x, p.aim.z - p.z);
    }
  }

  /** Nothing is about to drive over the crossing. */
  private clear(p: Person): boolean {
    const mx = (p.x + p.aim.x) / 2, mz = (p.z + p.aim.z) / 2;
    return this.world.cars.every((c) => {
      if (c.gone || Math.abs(c.speed) < 1) return true;
      const x = mx - c.position.x, z = mz - c.position.z, far = Math.hypot(x, z);
      if (far > 30) return true;
      const toward = (x * Math.sin(c.yaw) + z * Math.cos(c.yaw)) * Math.sign(c.speed);
      return far > 5 + Math.abs(c.speed) * 2.2 || toward < far * 0.6;
    });
  }

  /** Knocks someone down. They get up again shortly and hurry away. */
  fell(p: Person, vx: number, vz: number, from: Flat): boolean {
    if (p.state === 'down') return false;
    Object.assign(p, { state: 'down', timer: 200, dodge: 0, vx, vz, fear: { x: from.x, z: from.z } });
    this.onFall?.(p);
    return true;
  }
  onFall: ((p: Person) => void) | null = null;

  /** Everyone within reach of a fight runs from it. */
  alarm(at: Flat, radius = 32): void {
    for (const p of this.list.values()) {
      if (p.state === 'down' || Math.hypot(p.x - at.x, p.z - at.z) > radius) continue;
      const calm = p.state !== 'run';
      Object.assign(p, { state: 'run', timer: 480, fear: { x: at.x, z: at.z } });
      const { corners } = streets(), a = corners[p.to]!, b = corners[p.from]!;
      if (calm && Math.hypot(a.x - at.x, a.z - at.z) < Math.hypot(b.x - at.x, b.z - at.z)) {
        [p.to, p.from] = [p.from, p.to];
        p.aim = this.spot(p.to);
      }
    }
  }

  /** First person along a shot. */
  shot(from: Point, d: Point, reach: number): { person: Person; distance: number } | null {
    let found: { person: Person; distance: number } | null = null;
    for (const p of this.list.values()) {
      const hit = rayPerson(from, d, p, p.state === 'down');
      if (hit && hit.distance < (found?.distance ?? reach)) found = { person: p, distance: hit.distance };
    }
    return found;
  }
  near(at: Point, facing: number, range: number, arc: number): Person | null {
    let found: Person | null = null, best = Infinity;
    for (const p of this.list.values()) {
      const d = Math.hypot(p.x - at.x, p.z - at.z);
      if (p.state !== 'down' && d < best && inReach(at, facing, p, range, arc)) [found, best] = [p, d];
    }
    return found;
  }

  /** A driver who has just lost or left their car. */
  add(at: Flat, scared: Flat | null): void {
    const n = this.free();
    if (n < 0) return;
    const to = this.nearestCorner(at);
    this.list.set(n, { n, x: at.x, z: at.z, y: footing(at.x, at.z), facing: 0, speed: 0, state: scared ? 'run' : 'walk', vx: 0, vz: 0, to, from: to, aim: this.spot(to), crossing: false, timer: scared ? 480 : 0, fear: scared, dodge: 0, pace: this.pace(n) });
  }
  private free(): number {
    const open: number[] = [];
    for (let n = 0; n < MAX_FOLK; n++) if (!this.list.has(n)) open.push(n);
    return open.length ? this.rng.pick(open) : -1;
  }

  private populate(eyes: Flat[]): void {
    const nearest = (p: Flat): number => Math.min(...eyes.map((e) => Math.hypot(e.x - p.x, e.z - p.z)));
    const y = (p: Flat): number => footing(p.x, p.z) + BODY.height * 0.8;
    const hidden = (p: Flat): boolean => eyes.every((e) => {
      const from = { x: e.x, y: y(e) + 0.7, z: e.z }, x = p.x - from.x, dy = y(p) - from.y, z = p.z - from.z, d = Math.hypot(x, dy, z);
      return d > FAR || this.world.physics.ray(from, { x: x / d, y: dy / d, z: z / d }, d, true) < d - 0.5;
    });
    for (const p of [...this.list.values()]) {
      const d = nearest(p);
      if (d > LEAVE || (this.list.size > this.limit && d > NEAR && hidden(p))) this.list.delete(p.n);
    }
    const wanted = Math.min(this.limit, Math.round(this.limit * (0.5 + 0.17 * eyes.length)));
    if (this.list.size >= wanted || !eyes.length) return;
    const { walks, corners } = streets(), eye = this.rng.pick(eyes);
    const close = walks.filter((w) => !w.crossing && Math.hypot((corners[w.a]!.x + corners[w.b]!.x) / 2 - eye.x, (corners[w.a]!.z + corners[w.b]!.z) / 2 - eye.z) < 130);
    for (let i = 0; i < 5 && close.length; i++) {
      const w = this.rng.pick(close), a = corners[w.a]!, b = corners[w.b]!, t = this.rng.range(0.05, 0.95), p = { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t }, d = nearest(p);
      if (d < NEAR || d > LEAVE - 10 || !hidden(p)) continue;
      const n = this.free();
      if (n < 0) return;
      const [to, from] = this.rng.chance(0.5) ? [w.a, w.b] : [w.b, w.a], aim = this.spot(to);
      this.list.set(n, { n, ...p, y: footing(p.x, p.z), facing: Math.atan2(aim.x - p.x, aim.z - p.z), speed: this.pace(n), state: 'walk', vx: 0, vz: 0, to, from, aim, crossing: false, timer: 0, fear: null, dodge: 0, pace: this.pace(n) });
      return;
    }
  }
}
