import { Quaternion } from 'three';
import {
  canHurt, collect, COMBAT, combatPlaces, direction, GUNS, gunDamage, hurt, inReach, isRival, isSafe, MAX_DROPS, rayBox, rayPerson, raySphere, revive, scatter,
  STRIKE_NAMES, STRIKES, TARGET,
  type Attack, type CashDrop, type Cause, type CombatState, type Effect, type Folk, type InputFrame, type Job, type Point, type Score, type StrikeName,
} from '@calder/shared';
import { LIMPING, RIDE_HEIGHT, type VehicleBody } from '../physics/vehicleBody.ts';
import type { People, Person } from './people.ts';
import type { Player, World } from './world.ts';

/** Furthest back in time a shot is judged, in ticks. A longer delay means aiming ahead, not a longer rewind. */
export const REWIND = 15;
const REPICK = 30 * 60;
const DROP_LIFE = 60 * 60;
/** Dropped cash lies there a moment before anyone can take it, so it is seen and can be contested. */
const DROP_WAIT = 60;
/** Effects are repeated in this many ticks of snapshots, in case one is lost. */
const EFFECT_LIFE = 9;
/** Slower than this a car only pushes people, in m/s. */
const STRIKE_SPEED = 4;
const CRASH = 9;
const CAR_CRASH = 4;
/** An abandoned wreck goes back to its parking space, repaired, after this long with nobody near. */
const WRECK_LIFE = 60 * 60;

interface Pose { x: number; y: number; z: number; lying: boolean; car: number; out: boolean }
interface Moment { tick: number; people: Map<number, Pose>; cars: { p: Point; q: Quaternion }[] }
/** What a new host needs to carry on the same fight. */
export interface Handover { pvp: boolean; pickups: number; targets: number; drops: CashDrop[]; fighters: Map<number, CombatState>; scores: Score[]; jobs: Job[]; /** The old host's clock, which job times are measured by. */ tick: number; folk: Folk[] }

const carShape = (c: VehicleBody): { half: Point; lift: number } => {
  const top = c.spec.height - RIDE_HEIGHT, bottom = 0.2 - RIDE_HEIGHT;
  return { half: { x: c.spec.width / 2, y: (top - bottom) / 2, z: c.spec.length / 2 }, lift: (top + bottom) / 2 };
};
const safe = (w: World, p: Player): { combat: CombatState; safe: boolean } => ({ combat: p.combat, safe: isSafe(w.city, w.where(p)) });

/**
 * Decides who is hit and what it costs them. Only the host runs this. Players send button presses and where they look;
 * range, line of sight, damage and health are all worked out here.
 */
export class CombatHost {
  pvp = true;
  readonly scores = new Map<number, Score>();
  drops: CashDrop[] = [];
  private readonly places = combatPlaces();
  private readonly pickupBack: number[];
  private readonly targetBack: number[];
  private readonly dropEnds = new Map<number, number>();
  private readonly history: Moment[] = [];
  private readonly recent: { at: number; e: Effect }[] = [];
  private readonly lastStruck = new Map<number, number>();
  private readonly lastUsed: number[];
  private tick = 0;
  private effects = 0;
  private dropId = 0;

  /** People in the street, who can be knocked down but never seriously hurt. */
  crowd: People | null = null;
  /** Told where there is danger, so everyone nearby can get away. */
  onDanger: ((at: Point) => void) | null = null;

  constructor(private readonly world: World, private readonly out: (who: number, by: number, cause: Cause) => void, private readonly show: (e: Effect) => void, from?: Handover) {
    const back = (bits: number, n: number, wait: number): number[] => Array.from({ length: n }, (_, i) => ((bits >>> i) & 1 ? 0 : wait));
    this.pickupBack = back(from?.pickups ?? 0xffffffff, this.places.pickups.length, REPICK);
    this.targetBack = back(from?.targets ?? 0xff, this.places.targets.length, TARGET.resetTicks);
    this.lastUsed = world.cars.map(() => 0);
    if (!from) return;
    this.pvp = from.pvp;
    this.drops = from.drops.map((d) => ({ ...d }));
    for (const d of this.drops) {
      this.dropEnds.set(d.id, DROP_LIFE);
      this.dropId = Math.max(this.dropId, d.id);
    }
    for (const s of from.scores) this.scores.set(s.id, { ...s });
  }

  get pickups(): number {
    return this.pickupBack.reduce((bits, at, i) => (at <= this.tick ? bits | (1 << i) : bits), 0) >>> 0;
  }
  get targets(): number {
    return this.targetBack.reduce((bits, at, i) => (at <= this.tick ? bits | (1 << i) : bits), 0);
  }
  /** Effects still worth repeating to everyone. */
  get current(): Effect[] {
    return this.recent.map((r) => r.e);
  }

  score(id: number): Score {
    let s = this.scores.get(id);
    if (!s) this.scores.set(id, (s = { id, knockouts: 0, times: 0, cash: 0 }));
    s.cash = this.world.players.get(id)?.combat.cash ?? s.cash;
    return s;
  }

  forget(id: number): void {
    this.scores.delete(id);
    this.lastStruck.delete(id);
  }

  private emit(e: Omit<Effect, 'n'>): void {
    const effect = { ...e, n: (this.effects = (this.effects + 1) & 0xffff) };
    this.recent.push({ at: this.tick, e: effect });
    this.show(effect);
  }

  honk(car: number): void {
    const { x, y, z } = this.world.cars[car]!.position;
    this.emit({ kind: 'honk', by: 0, target: 0, weapon: 'fists', strike: 0, amount: car, x, y, z });
  }
  /** Someone in the street was knocked over. */
  tumble(p: Point, by: number): void {
    this.emit({ kind: 'hurt', by, target: 0, weapon: 'fists', strike: 9, amount: 0, x: p.x, y: p.y + 0.9, z: p.z });
  }

  /** Rival couriers can always be fought, whatever the room's rules say about players. */
  private may(by: Player, victim: Player): boolean {
    if (isRival(by.id) && isRival(victim.id)) return false;
    return canHurt(safe(this.world, by), safe(this.world, victim), this.pvp || isRival(by.id) || isRival(victim.id));
  }

  /** The world as it was at a tick, limited to a short time ago. */
  private then(view: number): Moment | undefined {
    const wanted = Math.min(this.tick, Math.max(this.tick - REWIND, Math.round(view)));
    return this.history.find((m) => m.tick === wanted) ?? this.history.at(-1);
  }

  /** @param view Tick on the attacker's screen. @param n Their input number, which settles where the shot scatters. */
  attack(p: Player, a: Attack, input: InputFrame, view: number, n: number): void {
    if (a.kind === 'shot') return this.shoot(p, a.weapon, a.cone, input, view, n);
    if (a.kind === 'start') {
      const { x, y, z } = p.body.position;
      return this.emit({ kind: 'strike', by: p.id, target: 0, weapon: p.combat.weapon, strike: STRIKE_NAMES.indexOf(a.strike), amount: 0, x, y: y + 1.2, z });
    }
    this.strike(p, a.strike, view);
  }

  private shoot(p: Player, weapon: 'pistol' | 'rifle', cone: number, input: InputFrame, view: number, n: number): void {
    const { world } = this, gun = GUNS[weapon], then = this.then(view);
    const from = world.muzzleLine(p, input.yaw), d = scatter(direction(input.yaw, input.pitch), cone, p.id, n);
    let distance = world.physics.ray(from, d, gun.range, true);
    let person: Player | null = null, head = false, car = -1, cabin = false, target = -1;
    for (const [id, pose] of then?.people ?? []) {
      const other = world.players.get(id);
      if (id === p.id || !other || pose.car >= 0 || pose.out) continue;
      const hit = rayPerson(from, d, pose, pose.lying);
      if (!hit || hit.distance >= distance) continue;
      ({ distance, head } = hit);
      person = other;
    }
    then?.cars.forEach((c, i) => {
      if (Math.abs(c.p.x - from.x) > gun.range + 4 || Math.abs(c.p.z - from.z) > gun.range + 4) return;
      const { half, lift } = carShape(world.cars[i]!), hit = rayBox(from, d, c.p, c.q, half, lift);
      if (!hit || hit.distance >= distance) return;
      distance = hit.distance;
      person = null;
      car = i;
      cabin = hit.y > 0.25;
    });
    this.places.targets.forEach((t, i) => {
      if (this.targetBack[i]! > this.tick) return;
      const hit = raySphere(from, d, { x: t.x, y: t.y + TARGET.y, z: t.z }, TARGET.radius);
      if (hit === null || hit >= distance) return;
      distance = hit;
      person = null;
      car = -1;
      target = i;
    });
    let bystander: Person | null = null;
    const walker = this.crowd?.shot(from, d, distance);
    if (walker) {
      ({ person: bystander, distance } = walker);
      person = null;
      car = target = -1;
    }
    const end = { x: from.x + d.x * distance, y: from.y + d.y * distance, z: from.z + d.z * distance };
    const hitPerson = person as Player | null;
    this.emit({ kind: 'shot', by: p.id, target: hitPerson?.id ?? 0, weapon, strike: 0, amount: Math.min(255, distance), ...end });
    this.onDanger?.(from);
    if (bystander && this.crowd!.fell(bystander, d.x * 2, d.z * 2, from)) this.onDanger?.(bystander);
    if (target >= 0) return this.knockTarget(target, p, weapon);
    const damage = gunDamage(gun, distance, head);
    if (hitPerson) this.damage(hitPerson, p, damage, gun.poise * (head ? 2 : 1), weapon, end);
    if (car < 0) return;
    const driver = world.driverOf(car);
    if (driver && !this.may(p, driver)) return;
    this.hurtCar(car, damage * 0.0025);
    if (driver && cabin) this.damage(driver, p, damage * 0.5, 0, weapon, end);
  }

  private knockTarget(i: number, by: Player, weapon: CombatState['weapon']): void {
    const t = this.places.targets[i]!;
    this.targetBack[i] = this.tick + TARGET.resetTicks;
    this.emit({ kind: 'target', by: by.id, target: 0, weapon, strike: 0, amount: i, x: t.x, y: t.y + TARGET.y, z: t.z });
  }

  private strike(p: Player, name: StrikeName, view: number): void {
    const { world } = this, s = STRIKES[name], at = p.body.position, { facing } = p.body.state;
    const chest = { x: at.x, y: at.y + 1.2, z: at.z };
    const clear = (to: Point): boolean => {
      const x = to.x - chest.x, y = to.y - chest.y, z = to.z - chest.z, far = Math.hypot(x, y, z);
      return far < 0.05 || world.physics.ray(chest, { x: x / far, y: y / far, z: z / far }, far, true) >= far - 0.05;
    };
    let best: Player | null = null, near = Infinity;
    for (const [id, pose] of this.then(view)?.people ?? []) {
      const other = world.players.get(id), gap = Math.hypot(pose.x - at.x, pose.z - at.z);
      if (id === p.id || !other || pose.car >= 0 || pose.out || gap >= near || !inReach(at, facing, pose, s.range, s.arc) || !clear({ x: pose.x, y: pose.y + 1, z: pose.z })) continue;
      best = other;
      near = gap;
    }
    const weapon = name === 'swing' ? 'bat' : 'fists';
    if (best) {
      const v = best.body.position;
      if (this.damage(best, p, s.damage, s.poise, name === 'kick' ? 'kick' : weapon, { x: v.x, y: v.y + 1.2, z: v.z })) this.push(best, Math.sin(facing), Math.cos(facing), name === 'jab' ? 1.2 : 3.5);
      return;
    }
    const walker = this.crowd?.near(at, facing, s.range, s.arc);
    if (walker && this.crowd!.fell(walker, Math.sin(facing) * 3, Math.cos(facing) * 3, at)) return this.onDanger?.(at);
    const target = this.places.targets.findIndex((t, i) => this.targetBack[i]! <= this.tick && inReach(at, facing, t, s.range, s.arc));
    if (target >= 0) return this.knockTarget(target, p, weapon);
    const d = { x: Math.sin(facing), y: -0.2, z: Math.cos(facing) };
    world.cars.forEach((c, i) => {
      const { half, lift } = carShape(c), hit = rayBox(chest, d, c.position, c.rotation, half, lift), driver = world.driverOf(i);
      if (!hit || hit.distance > s.range || (driver && !this.may(p, driver))) return;
      this.hurtCar(i, s.damage * 0.002);
      this.emit({ kind: 'hurt', by: p.id, target: 0, weapon, strike: 0, amount: 0, x: chest.x + d.x * hit.distance, y: chest.y + d.y * hit.distance, z: chest.z + d.z * hit.distance });
    });
  }

  private push(p: Player, x: number, z: number, speed: number): void {
    if (p.car >= 0) return;
    p.body.state.vx += x * speed;
    p.body.state.vz += z * speed;
  }

  private hurtCar(i: number, amount: number): void {
    const car = this.world.cars[i]!;
    car.health = Math.max(0, car.health - amount);
  }

  /** The only way one player ever harms another. Returns false when the rules forbid it. */
  private damage(victim: Player, by: Player, amount: number, poise: number, cause: Cause, at: Point): boolean {
    if (!this.may(by, victim)) return false;
    const { taken, knockedOut } = hurt(victim.combat, amount, poise);
    if (taken <= 0) return false;
    by.combat.calm = 0;
    this.emit({ kind: 'hurt', by: by.id, target: victim.id, weapon: cause === 'kick' || cause === 'car' ? 'fists' : cause, strike: cause === 'car' ? 9 : 0, amount: taken, ...at });
    if (knockedOut) this.knockOut(victim, by, cause);
    return true;
  }

  private knockOut(victim: Player, by: Player, cause: Cause): void {
    if (victim.car >= 0) this.world.exit(victim, true);
    this.onDanger?.(victim.body.position);
    this.score(by.id).knockouts++;
    this.score(victim.id).times++;
    const amount = isRival(victim.id) ? victim.combat.cash : Math.min(COMBAT.cashDropMost, Math.floor(victim.combat.cash * COMBAT.cashDropShare));
    if (amount > 0) {
      victim.combat.cash -= amount;
      const { x, y, z } = victim.body.position;
      this.dropId = (this.dropId + 1) % 256;
      this.drops.push({ id: this.dropId, amount, x, y, z });
      if (this.drops.length > MAX_DROPS) this.drops.shift();
      this.dropEnds.set(this.dropId, this.tick + DROP_LIFE);
    }
    this.out(victim.id, by.id, cause);
  }

  /** Everything that happens by itself. Call after the world has moved, with the number of the tick that just ended. */
  after(tick: number): void {
    const { world } = this;
    this.tick = tick;
    while (this.recent.length && this.recent[0]!.at < tick - EFFECT_LIFE) this.recent.shift();

    for (const { player, car, speed } of world.struck) {
      const driver = world.driverOf(car);
      if (speed < STRIKE_SPEED || tick - (this.lastStruck.get(player.id) ?? -1e9) < 60) continue;
      const { x, y, z } = player.body.position;
      if (!driver) {
        if (world.cars[car]!.npc) this.bruise(player, (speed - STRIKE_SPEED) * 4, 100, { x, y: y + 1, z });
        continue;
      }
      if (this.damage(player, driver, (speed - STRIKE_SPEED) * 5 + 5, 100, 'car', { x, y: y + 1, z })) this.lastStruck.set(player.id, tick);
    }
    world.cars.forEach((car, i) => this.wear(car, i));
    for (const p of world.players.values()) {
      if (isRival(p.id)) continue;
      if (p.combat.knockedOut === 1) {
        world.place(p, world.nearestSpawn(p.body.position));
        revive(p.combat);
      } else if (p.car < 0 && p.combat.knockedOut === 0) this.gather(p);
    }
    this.drops = this.drops.filter((d) => this.dropEnds.get(d.id)! > tick);
    this.remember();
  }

  /** Hurt by accident. Only an attack can knock anyone out. */
  private bruise(p: Player, amount: number, poise: number, at: Point): void {
    const c = p.combat;
    if (c.health <= 10 || c.passive || c.protection > 0 || c.knockedOut || c.down) return;
    const wanted = Math.min(amount, c.armor + c.health - 10);
    hurt(c, wanted, poise);
    this.emit({ kind: 'hurt', by: 0, target: p.id, weapon: 'fists', strike: 9, amount: wanted, ...at });
  }

  private wear(car: VehicleBody, i: number): void {
    const driver = this.world.driverOf(i);
    if (car.impact > CAR_CRASH) {
      this.hurtCar(i, (car.impact - CAR_CRASH) * 0.022);
      if (driver && car.impact > CRASH) this.bruise(driver, (car.impact - CRASH) * 3, 0, { x: car.position.x, y: car.position.y, z: car.position.z });
    }
    if (driver) this.lastUsed[i] = this.tick;
    if (car.spare || car.health >= LIMPING || this.tick - this.lastUsed[i]! < WRECK_LIFE) return;
    if ([...this.world.players.values()].every((p) => { const at = this.world.where(p); return Math.hypot(at.x - car.position.x, at.z - car.position.z) > 30; })) car.returnHome();
  }

  private gather(p: Player): void {
    const at = p.body.position;
    const touching = (o: Point): boolean => Math.abs(o.x - at.x) < 1.1 && Math.abs(o.z - at.z) < 1.1 && Math.abs(o.y - at.y) < 1.5;
    this.places.pickups.forEach((k, i) => {
      if (this.pickupBack[i]! > this.tick || !touching(k) || !collect(p.combat, k.kind)) return;
      this.pickupBack[i] = this.tick + REPICK;
      this.emit({ kind: 'pickup', by: p.id, target: 0, weapon: 'fists', strike: 0, amount: i, x: k.x, y: k.y, z: k.z });
    });
    this.drops = this.drops.filter((d) => {
      if (!touching(d) || this.dropEnds.get(d.id)! - this.tick > DROP_LIFE - DROP_WAIT) return true;
      p.combat.cash += d.amount;
      this.emit({ kind: 'pickup', by: p.id, target: 0, weapon: 'fists', strike: 1, amount: Math.min(255, d.amount), x: d.x, y: d.y, z: d.z });
      return false;
    });
  }

  private remember(): void {
    const people = new Map<number, Pose>();
    for (const p of this.world.players.values()) {
      const { x, y, z } = p.body.position;
      people.set(p.id, { x, y, z, lying: p.combat.down > 0, car: p.car, out: p.combat.knockedOut > 0 });
    }
    this.history.push({ tick: this.tick, people, cars: this.world.cars.map((c) => ({ p: { x: c.position.x, y: c.position.y, z: c.position.z }, q: c.rotation.clone() })) });
    if (this.history.length > REWIND + 2) this.history.shift();
  }
}
