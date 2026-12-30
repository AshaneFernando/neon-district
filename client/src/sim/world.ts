import { Vector3 } from 'three';
import {
  CITY, createCombat, emptyInput, EYE, isRival, SPARE_CARS, limitInput, stepCombat, type Attack, type City, type CombatState, type DriveInput, type InputFrame, type Point,
} from '@calder/shared';
import { CharacterBody, type Physics, type Vec3 } from '../physics/physics.ts';
import { VehicleBody } from '../physics/vehicleBody.ts';

/** Leaving a car is only allowed below this speed, in m/s. */
const EXIT_SPEED = 6;
/** How close to a car's side you must be to get in. */
const REACH = 1.5;
/** Slower than this, a car just stops against people instead of knocking them aside. */
const SHOVE_SPEED = 1.5;
/** A car in traffic can only be taken while it is slower than this. */
const JACK_SPEED = 4;

export interface Player {
  readonly id: number;
  readonly body: CharacterBody;
  /** Index of the car being driven, or -1. */
  car: number;
  drive: DriveInput;
  readonly combat: CombatState;
  /** Where they look up or down, and whether they are taking aim. */
  pitch: number;
  aiming: boolean;
  /** True when this player is simulated on another computer. */
  remote: boolean;
}
export type Spawn = City['spawns'][number];

/**
 * Everything that moves in Port Calder. The host runs it for everyone; clients run it for themselves
 * and copy the rest. It knows nothing about drawing, sound, or the network.
 */
export class World {
  readonly cars: VehicleBody[];
  readonly players = new Map<number, Player>();
  hours = 10;
  /** Players moved by the world itself this tick, after falling in the harbour. */
  readonly rescued = new Set<number>();

  /** People hit by moving cars this tick. */
  readonly struck: { player: Player; car: number; speed: number }[] = [];

  /** What the city's own drivers are doing, by car. */
  readonly autopilot = new Map<number, DriveInput>();

  constructor(readonly physics: Physics, readonly city: City) {
    this.cars = [...city.parking.map((p) => new VehicleBody(physics, p.kind, p, p.yaw)), ...SPARE_CARS.map((c, i) => new VehicleBody(physics, c.kind, { x: i * 8, y: 0, z: 0 }, 0, true))];
  }

  add(id: number, remote: boolean, at: Spawn = this.freeSpawn(this.city.spawns[0]!)): Player {
    const player: Player = { id, body: new CharacterBody(this.physics, at, at.yaw), car: -1, drive: { throttle: 0, steer: 0, handbrake: false }, combat: createCombat(), pitch: 0, aiming: false, remote };
    this.players.set(id, player);
    return player;
  }

  remove(id: number): void {
    const p = this.players.get(id);
    if (!p) return;
    this.players.delete(id);
    p.body.dispose();
  }

  /** Gives a player a new number, when joining or leaving a room. */
  renumber(from: number, to: number): Player {
    const p = this.players.get(from)!;
    this.players.delete(from);
    const next = { ...p, id: to };
    this.players.set(to, next);
    return next;
  }

  /** Where a player really is. Someone in a car goes with it. */
  where(p: Player): Vec3 {
    return this.cars[p.car]?.position ?? p.body.position;
  }

  /** Real people, without rival couriers. */
  get people(): Player[] {
    return [...this.players.values()].filter((p) => !isRival(p.id));
  }

  driverOf(car: number): Player | undefined {
    for (const p of this.players.values()) if (p.car === car) return p;
    return undefined;
  }

  /** The closest free car whose side is within reach. Returns its index, or -1. */
  nearestCar(at: Vec3): number {
    let found = -1, best = REACH;
    this.cars.forEach((car, i) => {
      const p = car.position;
      if (Math.abs(p.x - at.x) > 6 || Math.abs(p.z - at.z) > 6 || Math.abs(p.y - at.y) > 2 || car.gone || (car.npc && Math.abs(car.speed) > JACK_SPEED) || this.driverOf(i)) return;
      const local = new Vector3(at.x, p.y, at.z).sub(p).applyQuaternion(car.rotation.clone().invert());
      const gap = Math.hypot(Math.max(0, Math.abs(local.x) - car.spec.width / 2), Math.max(0, Math.abs(local.z) - car.spec.length / 2));
      if (gap < best) {
        best = gap;
        found = i;
      }
    });
    return found;
  }

  seat(p: Player, car: number): void {
    p.car = car;
    p.body.setSolid(false);
  }

  /** Gets out beside the car, trying each side, both ends and then the roof. Returns false when moving too fast, unless forced. */
  exit(p: Player, force = false): boolean {
    const car = this.cars[p.car];
    if (!car || (!force && Math.abs(car.speed) > EXIT_SPEED)) return false;
    const side = car.spec.width / 2 + 0.55, end = car.spec.length / 2 + 0.6;
    let feet: Vec3 | null = null;
    for (const [x, z] of [[side, 0.1], [-side, 0.1], [0, -end], [0, end]] as const) if ((feet = p.body.standingRoom(car.toWorld(x, 0, z), car.body))) break;
    this.place(p, { ...(feet ?? car.toWorld(0, car.spec.height + 0.15, 0)), yaw: car.yaw });
    return true;
  }

  /** Puts a player on foot at a point. */
  place(p: Player, at: { x: number; y: number; z: number; yaw: number }): void {
    p.car = -1;
    p.drive = { throttle: 0, steer: 0, handbrake: false };
    p.body.setSolid(true);
    p.body.teleport(at, at.yaw);
  }

  /** Applies one tick of a player's intent. Pass null to hold them still, while their input is late. Returns any attack they made. */
  control(p: Player, raw: InputFrame | null, canUse = true): Attack | null {
    if (!raw) return null;
    const input = limitInput(p.combat, raw);
    if (input.use && canUse) {
      if (p.car >= 0) this.exit(p);
      else {
        const car = this.nearestCar(p.body.position);
        if (car >= 0) this.seat(p, car);
      }
    }
    if (p.car >= 0) p.drive = { throttle: input.moveY, steer: input.moveX, handbrake: input.jump };
    else p.body.tick(input);
    p.pitch = input.pitch;
    p.aiming = input.aim && p.car < 0;
    return stepCombat(p.combat, input, p.car >= 0);
  }

  /** Where a player's shots start: over the right shoulder, exactly on the line from the camera through the crosshair. */
  muzzleLine(p: Player, yaw: number): Point {
    const { x, y, z } = p.body.position, from = { x, y: y + EYE.height, z }, right = { x: Math.cos(yaw), y: 0, z: -Math.sin(yaw) };
    const side = this.physics.sweep(from, right, EYE.shoulder, 0.2, p.body.body);
    return { x: x + right.x * side, y: from.y, z: z + right.z * side };
  }

  /** Moves everything one tick. Call after control() for each player. */
  step(): void {
    this.rescued.clear();
    this.struck.length = 0;
    const drivers = new Map<number, Player>();
    for (const p of this.players.values()) {
      if (p.car >= 0) drivers.set(p.car, p);
      p.body.fadeOffset();
    }
    this.cars.forEach((car, i) => car.tick(drivers.get(i)?.drive ?? this.autopilot.get(i) ?? null));
    this.physics.step();
    this.cars.forEach((car, i) => {
      if (car.remote || car.gone) return;
      car.capture();
      if (car.position.y >= CITY.waterLevel + 0.4) return;
      const driver = drivers.get(i);
      if (driver) this.rescue(driver, car.position);
      car.returnHome();
    });
    for (const p of this.players.values()) {
      if (p.remote || p.car >= 0) continue;
      if (p.body.position.y < CITY.waterLevel) this.rescue(p, p.body.position);
      else this.shove(p);
    }
  }

  private rescue(p: Player, from: Vec3): void {
    this.place(p, this.nearestSpawn(from));
    this.rescued.add(p.id);
  }

  nearestSpawn(from: Vec3): Spawn {
    return this.freeSpawn([...this.city.spawns].sort((a, b) => Math.hypot(a.x - from.x, a.z - from.z) - Math.hypot(b.x - from.x, b.z - from.z))[0]!);
  }

  /** Steps aside from a spawn point until no other player is standing there. */
  freeSpawn(at: Spawn): Spawn {
    for (let i = 0; i < 9; i++) {
      const side = (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 1.1;
      const spot = { ...at, x: at.x + Math.cos(at.yaw) * side, z: at.z - Math.sin(at.yaw) * side };
      if (![...this.players.values()].some((p) => p.car < 0 && Math.hypot(p.body.position.x - spot.x, p.body.position.z - spot.z) < 0.9)) return spot;
    }
    return at;
  }

  /** Knocks a person out of the way of a moving car. */
  private shove(p: Player): void {
    const { body } = p;
    for (const [i, car] of this.cars.entries()) {
      const c = car.position;
      if (Math.abs(car.speed) < SHOVE_SPEED || Math.abs(c.x - body.position.x) > 4 || Math.abs(c.z - body.position.z) > 4) continue;
      const local = new Vector3(body.position.x, body.position.y + 0.9, body.position.z).sub(c).applyQuaternion(car.rotation.clone().invert());
      const over = car.spec.width / 2 + 0.34 - Math.abs(local.x);
      // Someone standing on the roof is carried, not hit.
      if (over <= 0 || Math.abs(local.z) > car.spec.length / 2 + 0.34 || Math.abs(local.y) > 1.2) continue;
      this.struck.push({ player: p, car: i, speed: Math.abs(car.speed) });
      const side = new Vector3(local.x < 0 ? -1 : 1, 0, 0).applyQuaternion(car.rotation);
      const nose = new Vector3(0, 0, 1).applyQuaternion(car.rotation).multiplyScalar(car.speed);
      const step = Math.min(over, 0.18);
      body.slide(side.x * step + nose.x / 60, side.z * step + nose.z / 60, car.body);
      Object.assign(body.state, { vx: side.x * 3.5 + nose.x * 0.6, vz: side.z * 3.5 + nose.z * 0.6, vy: Math.max(body.state.vy, 2), grounded: false, sinceGrounded: 1 });
    }
  }

  /** For tests and tools. */
  idle(ticks: number): void {
    for (let i = 0; i < ticks; i++) {
      for (const p of this.players.values()) if (!p.remote) this.control(p, emptyInput());
      this.step();
    }
  }
}
