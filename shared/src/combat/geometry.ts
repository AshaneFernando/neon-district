import type { Rotation } from '../net/bytes.ts';

export interface Point { x: number; y: number; z: number }
export const BODY = { radius: 0.34, height: 1.78, headY: 1.64, headRadius: 0.17 } as const;
/** Where shots start: over the right shoulder, on the line through the crosshair. */
export const EYE = { height: 1.55, shoulder: 0.42 } as const;

export function direction(yaw: number, pitch: number): Point {
  const c = Math.cos(pitch);
  return { x: -Math.sin(yaw) * c, y: Math.sin(pitch), z: -Math.cos(yaw) * c };
}

const mix = (n: number): number => {
  let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
/** Bends a direction within a cone. The same player and input number always give the same bend, on every computer. */
export function scatter(d: Point, cone: number, player: number, input: number): Point {
  const seed = input * 256 + player;
  const angle = mix(seed) * Math.PI * 2, r = Math.sqrt(mix(seed + 0x5bd1e995)) * Math.tan(cone);
  // Two directions at right angles to d.
  const flat = Math.hypot(d.x, d.z) || 1e-6;
  const right = { x: -d.z / flat, y: 0, z: d.x / flat };
  const up = { x: right.y * d.z - right.z * d.y, y: right.z * d.x - right.x * d.z, z: right.x * d.y - right.y * d.x };
  const a = Math.cos(angle) * r, b = Math.sin(angle) * r;
  const v = { x: d.x + right.x * a + up.x * b, y: d.y + right.y * a + up.y * b, z: d.z + right.z * a + up.z * b };
  const n = Math.hypot(v.x, v.y, v.z);
  return { x: v.x / n, y: v.y / n, z: v.z / n };
}

/** Distance along the ray to a sphere, or null. */
export function raySphere(o: Point, d: Point, c: Point, r: number): number | null {
  const x = o.x - c.x, y = o.y - c.y, z = o.z - c.z;
  const b = x * d.x + y * d.y + z * d.z, k = x * x + y * y + z * z - r * r, disc = b * b - k;
  if (disc < 0) return null;
  const t = -b - Math.sqrt(disc);
  return t >= 0 ? t : k < 0 ? 0 : null;
}

/** Distance along the ray to a person standing with their feet at a point, and whether it met the head. */
export function rayPerson(o: Point, d: Point, feet: Point, lying: boolean): { distance: number; head: boolean } | null {
  if (lying) {
    const t = raySphere(o, d, { x: feet.x, y: feet.y + 0.25, z: feet.z }, 0.6);
    return t === null ? null : { distance: t, head: false };
  }
  const head = raySphere(o, d, { x: feet.x, y: feet.y + BODY.headY, z: feet.z }, BODY.headRadius);
  let body: number | null = null;
  const x = o.x - feet.x, z = o.z - feet.z;
  const a = d.x * d.x + d.z * d.z, b = x * d.x + z * d.z, c = x * x + z * z - BODY.radius ** 2, disc = b * b - a * c;
  if (a > 1e-9 && disc >= 0) {
    const t = Math.max(0, (-b - Math.sqrt(disc)) / a), far = (-b + Math.sqrt(disc)) / a, y = o.y + d.y * t - feet.y;
    if (far >= 0 && y >= 0 && y <= BODY.headY - 0.1) body = t;
  }
  if (head !== null && (body === null || head <= body)) return { distance: head, head: true };
  return body === null ? null : { distance: body, head: false };
}

/** Turns a direction or offset by the opposite of a rotation. */
function unrotate(q: Rotation, x: number, y: number, z: number): [number, number, number] {
  const qx = -q.x, qy = -q.y, qz = -q.z, { w } = q;
  const tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x);
  return [x + w * tx + (qy * tz - qz * ty), y + w * ty + (qz * tx - qx * tz), z + w * tz + (qx * ty - qy * tx)];
}
/** Distance along the ray to a turned box, with the height it was met at in the box's own space. */
export function rayBox(o: Point, d: Point, center: Point, q: Rotation, half: Point, lift: number): { distance: number; y: number } | null {
  const p = unrotate(q, o.x - center.x, o.y - center.y, o.z - center.z), v = unrotate(q, d.x, d.y, d.z);
  p[1] -= lift;
  const h = [half.x, half.y, half.z];
  let near = 0, far = Infinity;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(v[i]!) < 1e-9) {
      if (Math.abs(p[i]!) > h[i]!) return null;
      continue;
    }
    const a = (-h[i]! - p[i]!) / v[i]!, b = (h[i]! - p[i]!) / v[i]!;
    near = Math.max(near, Math.min(a, b));
    far = Math.min(far, Math.max(a, b));
  }
  return near <= far ? { distance: near, y: p[1] + v[1] * near + lift } : null;
}

/** True when a target is within reach and in front of the attacker. */
export function inReach(from: Point, facing: number, target: Point, range: number, arc: number): boolean {
  const x = target.x - from.x, z = target.z - from.z, flat = Math.hypot(x, z);
  if (flat - BODY.radius > range || Math.abs(target.y - from.y) > 1.3) return false;
  if (flat < 0.3) return true;
  const turn = Math.atan2(x, z) - facing;
  return Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn))) <= arc;
}
