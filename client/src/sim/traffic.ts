import { Vector3 } from 'three';
import {
  groundHeight, lane, nearestRoad, racingLine, Rng, streets, turn, type DriveInput, type Flat, type Job, type PathPoint, type Race,
} from '@calder/shared';
import { LIMPING, type VehicleBody } from '../physics/vehicleBody.ts';
import { PathDriver, RACE_BRAKE, speedFor } from './driver.ts';
import type { Player, World } from './world.ts';

/** Cars appear no nearer than this, and only out of sight unless they are further than FAR. */
const NEAR = 65, FAR = 150, LEAVE = 195;
/** Ticks between looks at the road. */
const LOOK_EVERY = 6;
const HONK_AFTER = 150, PASS_AFTER = 260;

interface Gate { /** Path index of the last point before the junction. */ at: number; /** First index beyond it. */ end: number; junction: number; path: PathPoint[]; asked: number; open: boolean }
interface Agent {
  car: number;
  driver: PathDriver;
  /** Junction the car came from and the one it is heading for. */
  from: number; to: number;
  gate: Gate | null;
  clear: number;
  /** Ticks spent held up by something that is not moving. */
  held: number;
  /** Ticks spent trying to move without success. */
  stuck: number;
  tries: number;
  reverse: number;
  panic: number;
  honked: number;
  /** When it last tried to overtake. */
  passed: number;
  /** Set for cars in a race. */
  race: { job: number; skill: number } | null;
}
interface Thing { x: number; z: number; r: number; vx: number; vz: number; car: number; /** Where the car is now, when this is where it will be. */ from?: Flat }

/** The city's own drivers. They exist only near players, keep to their lanes, and give way at junctions. */
export class Traffic {
  /** Most cars on the road at once. */
  limit = 0;
  readonly agents = new Map<number, Agent>();
  private readonly crossing = new Map<number, { car: number; path: PathPoint[]; since: number }[]>();
  private readonly idle = new Map<number, number>();
  private readonly rng = new Rng(77);
  private tick = 0;

  /** @param people Everyone on foot who has no body in the world. @param bail Called when a driver leaves their car. */
  constructor(private readonly world: World, private readonly people: () => { x: number; z: number; vx: number; vz: number }[], private readonly bail: (at: Vector3) => void, private readonly honk: (car: number) => void) {
    // Carry on with cars that another host was driving.
    world.cars.forEach((car, i) => {
      if (car.npc) this.adopt(i);
    });
  }

  update(tick: number, viewers: Player[]): void {
    this.tick = tick;
    const { world } = this, at = viewers.map((p) => world.where(p));
    if (tick % 15 === 0) this.populate(at);
    let things: Thing[] | null = null;
    for (const a of [...this.agents.values()]) {
      const car = world.cars[a.car]!;
      if (world.driverOf(a.car)) {
        this.release(a.car);
        this.bail(car.toWorld(car.spec.width / 2 + 0.7, 0, 0));
        continue;
      }
      if (car.health <= 0 && !a.race) {
        this.release(a.car);
        this.bail(car.toWorld(car.spec.width / 2 + 0.7, 0, 0));
        continue;
      }
      a.driver.locate(car.position);
      if (!a.race && a.driver.off > 9) {
        // Knocked well off the road: find the way back from here, or give up on the car.
        if (nearestRoad(car.position).distance < 9) this.finish(a.car);
        else {
          this.release(a.car);
          this.bail(car.toWorld(car.spec.width / 2 + 0.7, 0, 0));
        }
        continue;
      }
      if (!a.race) this.plan(a);
      if ((tick + a.car) % LOOK_EVERY === 0) this.look(a, car, (things ??= this.things()));
      world.autopilot.set(a.car, this.steer(a, car));
    }
  }

  private steer(a: Agent, car: VehicleBody): DriveInput {
    if (a.panic > 0) a.panic--;
    if (a.reverse > 0) {
      a.reverse--;
      const back = a.driver.drive(car, 5);
      return { throttle: car.speed > -3 ? -0.7 : 0, steer: -Math.sign(back.steer) * Math.min(1, Math.abs(back.steer) * 2), handbrake: false };
    }
    let limit = a.clear;
    const { gate } = a;
    if (gate && !gate.open) limit = Math.min(limit, speedFor(0, a.driver.distanceTo(gate.at) - car.spec.length / 2 - 0.3));
    const input = a.driver.drive(car, limit, a.panic > 0 ? 1.4 : a.race ? a.race.skill : 1);
    a.stuck = limit > 2 && Math.abs(car.speed) < 0.6 ? a.stuck + 1 : Math.max(0, a.stuck - 3);
    if (a.stuck > (a.race ? 90 : 150)) {
      a.stuck = 0;
      a.tries++;
      a.reverse = 80;
    }
    if (Math.abs(car.speed) > 5) a.tries = 0;
    if (a.race && (a.tries > 1 || a.driver.off > 14)) this.putBack(a, car);
    return input;
  }

  /** A racer that cannot free itself is set down on its line again. */
  private putBack(a: Agent, car: VehicleBody): void {
    a.driver.locate(car.position, 30);
    const p = a.driver.path[a.driver.at]!, q = a.driver.path[a.driver.at + 1]!;
    if (this.world.cars.some((c, i) => i !== a.car && !c.gone && Math.hypot(c.position.x - p.x, c.position.z - p.z) < 5)) return;
    car.appear({ x: p.x, y: groundHeight(p.z), z: p.z }, Math.atan2(q.x - p.x, q.z - p.z), 3);
    a.tries = 0;
  }

  // ---- junctions

  private plan(a: Agent): void {
    const { driver } = a, { junctions } = streets();
    if (!a.gate) {
      const node = junctions[a.to]!, straight = node.arms.findIndex((n) => n === a.from);
      const options = node.arms.flatMap((n, i) => (n < 0 || n === a.from ? [] : i === (straight + 2) % 4 ? [n, n, n] : [n]));
      const next = this.rng.pick(options), onward = lane(a.to, next), curve = turn(driver.path, onward), at = driver.path.length - 1;
      driver.path = [...driver.path, ...curve, ...onward];
      a.gate = { at, end: at + curve.length + 1, junction: a.to, path: [driver.path[at]!, ...curve, onward[0]!], asked: -1, open: false };
      a.from = a.to;
      a.to = next;
      return;
    }
    const { gate } = a, distance = driver.distanceTo(gate.at), car = this.world.cars[a.car]!;
    if (driver.at > gate.end) {
      this.leave(a.car, gate.junction);
      driver.path = driver.path.slice(Math.max(0, driver.at - 1));
      driver.at = Math.min(1, driver.at);
      a.gate = null;
      return;
    }
    if (gate.open || distance > (car.speed * car.speed) / 7 + 7) return;
    if (gate.asked < 0) gate.asked = this.tick;
    if (this.tick % 6 === a.car % 6 && this.mayCross(a, gate)) {
      gate.open = true;
      this.crossing.set(gate.junction, [...(this.crossing.get(gate.junction) ?? []), { car: a.car, path: gate.path, since: this.tick }]);
    }
  }

  private mayCross(a: Agent, gate: Gate): boolean {
    if (a.panic > 0) return true;
    const inside = (this.crossing.get(gate.junction) ?? []).filter((c) => this.agents.has(c.car) && this.tick - c.since < 900);
    this.crossing.set(gate.junction, inside);
    const clash = (path: PathPoint[]): boolean => path.some((p) => gate.path.some((q) => Math.hypot(p.x - q.x, p.z - q.z) < 2.4));
    if (inside.some((c) => clash(c.path))) return false;
    // Whoever has waited much longer goes first.
    for (const b of this.agents.values()) {
      if (b === a || !b.gate || b.gate.open || b.gate.junction !== gate.junction || b.gate.asked < 0) continue;
      if (gate.asked - b.gate.asked > 180 && this.tick - b.gate.asked < 900 && clash(b.gate.path)) return false;
    }
    // Never stop in the middle: the way out must be free.
    const way = gate.path.at(-1)!;
    return !this.world.cars.some((c, i) => i !== a.car && !c.gone && Math.abs(c.speed) < 1.5 && Math.hypot(c.position.x - way.x, c.position.z - way.z) < 4.5 && Math.abs(c.position.x - way.x) + Math.abs(c.position.z - way.z) < 6
      && [way, a.driver.path[gate.end + 1] ?? way].some((p) => Math.hypot(c.position.x - p.x, c.position.z - p.z) < 2));
  }

  private leave(car: number, junction: number): void {
    this.crossing.set(junction, (this.crossing.get(junction) ?? []).filter((c) => c.car !== car));
  }

  // ---- seeing

  /** Everything that could be in the way. A car is three circles along its length, and moving ones also count where they will be shortly. */
  private things(): Thing[] {
    const list: Thing[] = [], { world } = this;
    world.cars.forEach((c, i) => {
      if (c.gone) return;
      const { x, z } = c.position, sin = Math.sin(c.yaw), cos = Math.cos(c.yaw), r = c.spec.width / 2, vx = sin * c.speed, vz = cos * c.speed;
      for (const k of [-1, 0, 1]) {
        const o = k * (c.spec.length / 2 - r);
        list.push({ x: x + sin * o, z: z + cos * o, r, vx, vz, car: i });
      }
      if (Math.abs(c.speed) > 3) for (const t of [0.5, 1]) list.push({ x: x + vx * t, z: z + vz * t, r: r * 0.8, vx, vz, car: i, from: c.position });
    });
    for (const p of world.players.values()) if (p.car < 0) list.push({ x: p.body.position.x, z: p.body.position.z, r: 0.6, vx: p.body.state.vx, vz: p.body.state.vz, car: -1 });
    for (const p of this.people()) {
      list.push({ x: p.x, z: p.z, r: 0.55, vx: p.vx, vz: p.vz, car: -1 });
      if (Math.hypot(p.vx, p.vz) > 0.5) list.push({ x: p.x + p.vx * 0.8, z: p.z + p.vz * 0.8, r: 0.5, vx: p.vx, vz: p.vz, car: -1 });
    }
    return list;
  }

  /** Works out how fast the way ahead allows, and what to do when it is blocked. */
  private look(a: Agent, car: VehicleBody, things: Thing[]): void {
    const far = Math.abs(car.speed) * 2 + 9, half = car.spec.width / 2 + 0.12, nose = car.spec.length / 2, { x, z } = car.position, sin = Math.sin(car.yaw), cos = Math.cos(car.yaw);
    let clear = Infinity, block: Thing | null = null, gap = Infinity;
    for (const t of things) {
      if (t.car === a.car || Math.abs(t.x - x) > far + 6 || Math.abs(t.z - z) > far + 6) continue;
      // Someone catching up from behind will be here soon, but that is for them to deal with.
      if (t.from && (t.from.x - x) * sin + (t.from.z - z) * cos < 0 && t.vx * sin + t.vz * cos > 0) continue;
      const hit = a.driver.meets(t, half + t.r, far + nose);
      if (!hit || hit.along < nose * 0.6) continue;
      const room = hit.along - nose - t.r;
      // Racers hold their line when someone draws level, or both would brake for each other.
      if (a.race && t.car >= 0 && room < 0.4) continue;
      const pace = Math.max(0, t.vx * hit.x + t.vz * hit.z);
      const allowed = Math.max(0, speedFor(pace, room - (a.race ? 1 : 2), a.race ? RACE_BRAKE : 3.5) - (room < 1.2 ? 1 : 0));
      if (allowed >= clear) continue;
      clear = allowed;
      block = t;
      gap = room;
    }
    a.clear = clear;
    const waiting = block !== null && clear < 1 && Math.hypot(block.vx, block.vz) < 0.5;
    a.held = waiting ? a.held + LOOK_EVERY : 0;
    // A racer goes round anything slower. Everyone else first waits a while.
    if (block && a.race && clear < 14 && gap > 2.5 && this.tick - a.passed > 30) {
      a.passed = this.tick;
      return this.pass(a, car, gap, things, Math.hypot(block.vx, block.vz) * 2.5);
    }
    if (!waiting || !block) return;
    const queueing = block.car >= 0 && this.agents.has(block.car) && this.agents.get(block.car)!.held === 0 && !a.race;
    if (a.held > HONK_AFTER && this.tick - a.honked > 240 && this.rng.chance(0.3) && !queueing) {
      a.honked = this.tick;
      this.honk(a.car);
    }
    if (a.held < (a.race ? 40 : PASS_AFTER) || (queueing && a.held < 900)) return;
    a.held = 0;
    if (gap < 5) a.reverse = 75;
    this.pass(a, car, Math.max(gap, 4.5), things);
  }

  /** Bends the path around something. Tries the left, then the right. */
  private pass(a: Agent, car: VehicleBody, gap: number, things: Thing[], extra = 0): void {
    const { driver } = a, before = driver.path, half = car.spec.width / 2 + 0.1, far = gap + car.spec.length + 12 + extra, start = car.spec.length / 2;
    for (const side of [2.4, 3.2, -2.2]) {
      const path = before.map((p) => ({ ...p }));
      let d = driver.distanceTo(driver.at);
      for (let i = driver.at; i < path.length - 1 && d < far + 8; i++) {
        const p = before[i]!, q = before[i + 1]!, length = Math.hypot(q.x - p.x, q.z - p.z) || 1;
        const w = Math.max(0, Math.min(1, (d - start * 0.5) / Math.max(4, gap - 1), (far + 8 - d) / 8)), ease = w * w * (3 - 2 * w);
        // Left of the direction of travel.
        path[i]!.x += ((q.z - p.z) / length) * side * ease;
        path[i]!.z -= ((q.x - p.x) / length) * side * ease;
        d += length;
      }
      driver.path = path;
      const free = things.every((t) => {
        if (t.car === a.car || Math.abs(t.x - car.position.x) > 50 || Math.abs(t.z - car.position.z) > 50) return true;
        const hit = driver.meets(t, half + t.r, far + 4);
        if (hit && hit.along > start) return false;
        // Leave plenty of room for anyone coming the other way.
        const oncoming = Math.hypot(t.vx, t.vz) > 2 ? driver.meets(t, half + t.r + 0.4, far + 25) : null;
        return !oncoming || t.vx * oncoming.x + t.vz * oncoming.z > -1;
      });
      if (free) return;
    }
    driver.path = before;
  }

  /** Everyone near a fight drives off. */
  alarm(at: Flat, radius = 40): void {
    for (const a of this.agents.values()) {
      const p = this.world.cars[a.car]!.position;
      if (!a.race && Math.hypot(p.x - at.x, p.z - at.z) < radius) a.panic = 420;
    }
  }

  // ---- coming and going

  private hidden(p: Flat, eyes: Flat[]): boolean {
    const y = groundHeight(p.z) + 1;
    return eyes.every((e) => {
      const from = { x: e.x, y: groundHeight(e.z) + 2.2, z: e.z }, x = p.x - from.x, dy = y - from.y, z = p.z - from.z, d = Math.hypot(x, dy, z);
      return d > FAR || this.world.physics.ray(from, { x: x / d, y: dy / d, z: z / d }, d, true) < d - 1;
    });
  }

  private populate(eyes: Flat[]): void {
    const { world } = this;
    const nearest = (p: Flat): number => Math.min(...eyes.map((e) => Math.hypot(e.x - p.x, e.z - p.z)));
    for (const a of [...this.agents.values()]) {
      const p = world.cars[a.car]!.position;
      if (!a.race && (nearest(p) > LEAVE || (a.tries > 3 && this.hidden(p, eyes)) || (this.count > this.limit && this.hidden(p, eyes)))) this.retire(a.car);
    }
    // Spare cars that people left behind go back once nobody is near.
    world.cars.forEach((c, i) => {
      if (!c.spare || c.gone || this.agents.has(i)) return;
      if (world.driverOf(i)) return void this.idle.set(i, this.tick);
      const since = this.idle.get(i) ?? this.tick;
      this.idle.set(i, since);
      const d = nearest(c.position);
      if (d > LEAVE || (this.tick - since > (c.health < LIMPING ? 1800 : 5400) && d > 40 && this.hidden(c.position, eyes))) this.retire(i);
    });
    const wanted = Math.min(this.limit, Math.round(this.limit * (0.55 + 0.15 * eyes.length)));
    if (this.count >= wanted || !eyes.length) return;
    const eye = this.rng.pick(eyes), { junctions } = streets();
    for (let i = 0; i < 6; i++) {
      const a = this.rng.pick(junctions), b = this.rng.pick(a.arms.filter((n) => n >= 0));
      if (Math.hypot(a.x - eye.x, a.z - eye.z) > 230) continue;
      const path = lane(a.id, b), k = this.rng.int(1, Math.max(1, path.length - 6)), p = path[k]!, d = nearest(p);
      if (d < NEAR || d > LEAVE - 15 || !this.hidden(p, eyes) || world.cars.some((c) => !c.gone && Math.hypot(c.position.x - p.x, c.position.z - p.z) < 14)) continue;
      const car = this.spare();
      if (car < 0) return;
      const q = path[k + 1]!;
      world.cars[car]!.appear({ x: p.x, y: groundHeight(p.z), z: p.z }, Math.atan2(q.x - p.x, q.z - p.z), 7);
      this.enrol(car, path.slice(k), a.id, b);
      return;
    }
  }

  private get count(): number {
    let n = 0;
    for (const a of this.agents.values()) if (!a.race) n++;
    return n;
  }

  private spare(kind?: string): number {
    const free = this.world.cars.flatMap((c, i) => (c.spare && c.gone && (!kind || c.kind === kind) ? [i] : []));
    return free.length ? this.rng.pick(free) : -1;
  }

  /** A car for a race, taken off the road if none is spare. */
  borrow(): number {
    let car = this.spare('coupe');
    if (car < 0) car = this.spare();
    if (car >= 0) return car;
    const taken = [...this.agents.values()].find((a) => !a.race) ?? null;
    car = taken ? taken.car : this.world.cars.findIndex((c, i) => c.spare && !this.agents.has(i) && !this.world.driverOf(i));
    if (car >= 0) this.retire(car);
    return car;
  }

  private enrol(car: number, path: PathPoint[], from: number, to: number): Agent {
    const a: Agent = { car, driver: new PathDriver(path), from, to, gate: null, clear: Infinity, held: 0, stuck: 0, tries: 0, reverse: 0, panic: 0, honked: 0, passed: 0, race: null };
    this.world.cars[car]!.npc = true;
    this.agents.set(car, a);
    return a;
  }

  /** Gives a car on the road a driver, who joins the nearest lane going their way. */
  adopt(car: number): void {
    const body = this.world.cars[car]!, { a, b } = nearestRoad(body.position), { junctions } = streets(), p = junctions[a]!, q = junctions[b]!;
    const forward = (q.x - p.x) * Math.sin(body.yaw) + (q.z - p.z) * Math.cos(body.yaw) > 0, [from, to] = forward ? [a, b] : [b, a];
    const agent = this.enrol(car, lane(from, to), from, to);
    agent.driver.locate(body.position, 1000);
  }

  /** Gives a race car its driver. @param passed Checkpoints already behind it, when a race changes hands. */
  race(car: number, job: number, m: Race, via: number[], passed: Flat[] = []): void {
    const a = this.enrol(car, racingLine(via, 21, 5.6), via[0]!, via[1]!);
    a.driver = new PathDriver(a.driver.path, RACE_BRAKE);
    for (const c of passed) {
      const i = a.driver.path.findIndex((p, k) => k >= a.driver.at && Math.hypot(p.x - c.x, p.z - c.z) < 13);
      if (i >= 0) a.driver.at = i;
    }
    a.driver.locate(this.world.cars[car]!.position, 40);
    a.race = { job, skill: m.skill * this.rng.range(0.9, 1.04) };
  }

  /** Drivers carry on into town after a race. */
  finish(car: number): void {
    if (!this.agents.has(car)) return;
    this.release(car);
    this.adopt(car);
  }

  release(car: number): void {
    const a = this.agents.get(car);
    if (!a) return;
    if (a.gate) this.leave(car, a.gate.junction);
    this.agents.delete(car);
    this.world.autopilot.delete(car);
    this.world.cars[car]!.npc = false;
  }

  retire(car: number): void {
    this.release(car);
    this.idle.delete(car);
    // Cars with a parking space go back to it, and the others back to the pool.
    if (!this.world.driverOf(car)) this.world.cars[car]!.returnHome();
  }

  /** Clears the road where a race is about to start. */
  makeRoom(at: Flat, radius: number): void {
    for (const a of [...this.agents.values()]) {
      const p = this.world.cars[a.car]!.position;
      if (!a.race && Math.hypot(p.x - at.x, p.z - at.z) < radius) this.retire(a.car);
    }
  }

  /** Racers belonging to a job. */
  racers(jobs: Job[]): void {
    for (const a of [...this.agents.values()]) if (a.race && !jobs.some((j) => j.racers.some((r) => r.car === a.car && r.id === 0))) this.finish(a.car);
  }
}
