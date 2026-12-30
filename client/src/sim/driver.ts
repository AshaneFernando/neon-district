import { steerLimit, wrapAngle, type DriveInput, type Flat, type PathPoint } from '@calder/shared';
import type { VehicleBody } from '../physics/vehicleBody.ts';

/** Gentle and hard braking, in m/s². */
const EASY = 3.5, HARD = 6;

const toSegment = (p: Flat, a: Flat, b: Flat): { distance: number; t: number; length: number } => {
  const x = b.x - a.x, z = b.z - a.z, length = Math.hypot(x, z) || 1e-6;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * x + (p.z - a.z) * z) / (length * length)));
  return { distance: Math.hypot(p.x - a.x - x * t, p.z - a.z - z * t), t, length };
};
/** Speed from which it is still possible to slow to `then` over a distance. */
export const speedFor = (then: number, distance: number, brake = EASY): number => Math.sqrt(then * then + 2 * brake * Math.max(0, distance));

/** Steers a car along a line of points, slowing for what lies ahead. */
export class PathDriver {
  /** The stretch of path the car is on. */
  at = 0;
  private along = 0;
  /** How far the car is from its line. */
  off = 0;

  constructor(public path: PathPoint[], private readonly brake = EASY) {}

  /** Finds the car on its path. It only ever moves forward, so crossing paths do not confuse it. */
  locate(p: Flat, reach = 6): void {
    let best = Infinity;
    for (let i = this.at, end = Math.min(this.path.length - 1, this.at + reach); i < end; i++) {
      const s = toSegment(p, this.path[i]!, this.path[i + 1]!);
      if (s.distance > best - 0.02) continue;
      best = s.distance;
      this.at = i;
      this.along = s.t * s.length;
    }
    this.off = best;
  }

  /** Calls back for each piece of path ahead, with its distance, until told to stop. */
  ahead(limit: number, each: (a: PathPoint, b: PathPoint, from: number, length: number) => boolean | void): void {
    let from = -this.along;
    for (let i = this.at; i + 1 < this.path.length && from < limit; i++) {
      const a = this.path[i]!, b = this.path[i + 1]!, length = Math.hypot(b.x - a.x, b.z - a.z);
      if (each(a, b, from, length) === true) return;
      from += length;
    }
  }

  /** Distance along the path to one of its points. */
  distanceTo(index: number): number {
    let d = -this.along;
    for (let i = this.at; i < index && i + 1 < this.path.length; i++) d += Math.hypot(this.path[i + 1]!.x - this.path[i]!.x, this.path[i + 1]!.z - this.path[i]!.z);
    return d;
  }

  /** How far along the path something is, if it is within `width` of the line, or null. */
  meets(p: Flat, width: number, limit: number): { along: number; x: number; z: number } | null {
    let found: { along: number; x: number; z: number } | null = null;
    this.ahead(limit, (a, b, from, length) => {
      const s = toSegment(p, a, b);
      if (s.distance > width || from + s.t * s.length <= 0) return false;
      found = { along: from + s.t * s.length, x: (b.x - a.x) / (length || 1), z: (b.z - a.z) / (length || 1) };
      return true;
    });
    return found;
  }

  /** @param limit Speed not to exceed now, for whatever is in the way. */
  drive(car: VehicleBody, limit: number, eager = 1): DriveInput {
    const { speed, spec, yaw } = car, look = Math.max(4, Math.min(15, 2.6 + Math.abs(speed) * 0.55));
    let want = limit, target: Flat = this.path.at(-1)!;
    let aimed = false;
    this.ahead(Math.max(look + 3, (speed * speed) / (2 * this.brake) + 8), (a, b, from, length) => {
      if (from + length > 0) want = Math.min(want, speedFor(b.speed * eager, from + length, this.brake));
      if (!aimed && from + length >= look) {
        const t = (look - from) / length;
        target = { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
        aimed = true;
      }
    });
    const { x, z } = car.position, bend = wrapAngle(Math.atan2(target.x - x, target.z - z) - yaw);
    const wheel = Math.atan((2 * spec.wheelBase * Math.sin(bend)) / look), steer = Math.max(-1, Math.min(1, -wheel / steerLimit(spec, speed)));
    if (want < 0.4) return { throttle: speed > 1 ? -0.8 : 0, steer, handbrake: speed <= 1 };
    const error = want - speed;
    return { throttle: error > 0 ? Math.min(1, 0.1 + error * 0.45) : error > -0.6 ? 0.05 : Math.max(-1, error * (this.brake > EASY ? 0.6 : 0.35)), steer, handbrake: false };
  }
}
export const RACE_BRAKE = HARD;
