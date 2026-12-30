import { wrapAngle } from '@calder/shared';

interface Point { x: number; y: number; z: number }
/** How far off the crosshair a target may be, in radians, how far away in metres, and how fast the view is drawn to it. */
export const AIM = { cone: 0.105, range: 45, pull: 5, /** Look speed while the crosshair is close to someone. */ slow: 0.6 };

/**
 * The turn that would put the crosshair on the nearest target to it, or null when there is none close enough.
 * @param clear Whether nothing stands in the way of a target.
 */
export function nearestAim(from: Point, yaw: number, pitch: number, points: Point[], clear: (way: Point, far: number) => boolean): { turn: number; lift: number } | null {
  let best = AIM.cone, found: { turn: number; lift: number } | null = null;
  for (const p of points) {
    const x = p.x - from.x, y = p.y - from.y, z = p.z - from.z, far = Math.hypot(x, y, z);
    if (far > AIM.range || far < 1) continue;
    const turn = wrapAngle(Math.atan2(-x, -z) - yaw), lift = Math.asin(y / far) - pitch, off = Math.hypot(turn, lift);
    if (off >= best || !clear({ x: x / far, y: y / far, z: z / far }, far)) continue;
    best = off;
    found = { turn, lift };
  }
  return found;
}
