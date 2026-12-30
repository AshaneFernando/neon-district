import { drivePath, jobPlaces, JOB, lane, MISSIONS, nearestRoad, racingLine, route, streets, turn, wrapAngle, type Flat, type PathPoint } from '@calder/shared';
import { PathDriver, RACE_BRAKE, speedFor } from '../src/sim/driver.ts';
import type { VehicleBody } from '../src/physics/vehicleBody.ts';
import type { Peer } from './netsim.ts';

/** Plays missions through the same buttons a person has: walks to a car, gets in, and drives there. */
export class Bot {
  private driver: PathDriver | null = null;
  private goal = '';
  private pressed = 0;
  private reverse = 0;
  private stuck = 0;
  private mark: Flat = { x: 0, z: 0 };

  constructor(readonly peer: Peer, readonly n: number) {}

  private get car(): VehicleBody | undefined {
    return this.peer.world.cars[this.peer.role.me.car];
  }
  private get job() {
    return this.peer.role.jobs.find((j) => j.n === this.n && (j.owner === this.peer.id || j.racers.some((r) => r.id === this.peer.id)));
  }

  /** Decides this tick's buttons. */
  act(): void {
    const { peer, job, car } = this, m = MISSIONS[this.n]!, place = jobPlaces()[this.n]!;
    this.pressed--;
    if (!job) return void (peer.input = {});
    if (!car) return this.walkToCar();
    if (m.kind === 'race') {
      if (job.phase !== 'run') return void (peer.input = {});
      this.follow('race', () => racingLine(place.via, 24, 6), this.gap(car, job.racers.map((r) => (r.id ? peer.world.players.get(r.id)?.car ?? -1 : r.car))));
      return;
    }
    const stop = place.stops[job.stage];
    if (!stop) return void (peer.input = {});
    const far = Math.hypot(car.position.x - stop.x, car.position.z - stop.z);
    this.follow(`${job.stage}`, () => this.way(car, stop), far < 30 ? speedFor(0, far - JOB.stopRadius * 0.4, 3) : Infinity);
  }

  /** Speed that keeps off the back of the racer in front, but still nudges past one that has stopped. */
  private gap(car: VehicleBody, racers: number[]): number {
    const s = Math.sin(car.yaw), c = Math.cos(car.yaw);
    return Math.max(4, Math.min(Infinity, ...this.peer.world.cars.filter((o, i) => o !== car && !o.gone && racers.includes(i)).map((o) => {
      const x = o.position.x - car.position.x, z = o.position.z - car.position.z, ahead = x * s + z * c;
      return ahead > 3 && ahead < 45 && Math.abs(x * c - z * s) < 2.1 ? speedFor(Math.max(0, o.speed * Math.cos(o.yaw - car.yaw)), ahead - 7, 4) : Infinity;
    })));
  }

  private walkToCar(): void {
    const { peer } = this, { me } = peer.role, start = jobPlaces()[this.n]!.start, at = me.body.position;
    const kind = MISSIONS[this.n]!.car, car = peer.world.cars.filter((c) => !c.gone && c.kind === kind).sort((a, b) => Math.hypot(a.position.x - start.x, a.position.z - start.z) - Math.hypot(b.position.x - start.x, b.position.z - start.z))[0]!;
    peer.input = { moveY: 1, yaw: Math.atan2(at.x - car.position.x, at.z - car.position.z), use: peer.world.nearestCar(at) >= 0 && this.pressed <= 0 };
    if (peer.input.use) this.pressed = 40;
  }

  private follow(goal: string, plan: () => PathPoint[], limit: number): void {
    const car = this.car!;
    if (goal !== this.goal || !this.driver) {
      this.goal = goal;
      this.driver = new PathDriver(plan(), RACE_BRAKE);
    }
    this.driver.locate(car.position, 8);
    let input = this.driver.drive(car, limit);
    // Judged by ground covered: over a network, a car held against a post still seems to creep.
    if (++this.stuck > 80) {
      if (this.reverse < -80 && limit > 2 && Math.hypot(car.position.x - this.mark.x, car.position.z - this.mark.z) < 0.7) this.reverse = 70;
      this.stuck = 0;
      this.mark = { x: car.position.x, z: car.position.z };
    }
    if (this.reverse-- > 0) input = { throttle: -0.8, steer: -input.steer, handbrake: false };
    this.peer.input = { moveY: input.throttle, moveX: input.steer, jump: input.handbrake };
  }

  /** The way from where the car stands, along the lanes. */
  private way(car: VehicleBody, stop: Flat): PathPoint[] {
    const { junctions } = streets(), { a, b } = nearestRoad(car.position), p = junctions[a]!, q = junctions[b]!;
    const forward = (q.x - p.x) * Math.sin(car.yaw) + (q.z - p.z) * Math.cos(car.yaw) > 0, from = forward ? a : b, ahead = forward ? b : a;
    const { via } = route(car.position, stop, ahead), end = nearestRoad(stop), first = lane(from, ahead);
    const last = via.at(-1), full = last === undefined ? [] : [...via, last === end.a ? end.b : end.a];
    const rest = full.length > 1 ? drivePath(full) : [];
    let path = rest.length ? [...first, ...turn(first, rest), ...rest] : first;
    const near = path.reduce((best, r, i) => (Math.hypot(r.x - car.position.x, r.z - car.position.z) < Math.hypot(path[best]!.x - car.position.x, path[best]!.z - car.position.z) && i < first.length ? i : best), 0);
    path = path.slice(near);
    // Not the slow lane: this is a delivery.
    return path.map((r) => ({ ...r, speed: Math.min(15, r.speed * 1.25) }));
  }
}
export const yawTo = (from: Flat, to: Flat): number => wrapAngle(Math.atan2(from.x - to.x, from.z - to.z));
