import { CITY, generateCity, groundHeight, type City } from '../city.ts';
import type { Point } from './geometry.ts';
import type { PickupKind } from './state.ts';

export interface PickupSpot extends Point { kind: PickupKind }
export const SAFE_RADIUS = 14;
/** Targets for practice, in the park behind the first spawn point. */
export interface PracticeTarget extends Point { yaw: number }
export const TARGET = { radius: 0.42, y: 1.35, resetTicks: 180 } as const;

export const isSafe = (city: City, p: { x: number; z: number }): boolean => city.spawns.some((s) => Math.hypot(s.x - p.x, s.z - p.z) < SAFE_RADIUS);

let cached: { pickups: PickupSpot[]; targets: PracticeTarget[] } | null = null;

/** Fixed places worked out from the city itself, so every computer agrees on them. */
export function combatPlaces(): { pickups: PickupSpot[]; targets: PracticeTarget[] } {
  if (cached) return cached;
  const city = generateCity();
  const kinds: PickupKind[] = ['pistol', 'armor', 'rifle', 'bat', 'health', 'pistol', 'rifle', 'armor'];
  const open = (x: number, z: number): boolean =>
    city.buildings.every((b) => x < b.x0 - 1 || x > b.x1 + 1 || z < b.z0 - 1 || z > b.z1 + 1) && city.props.every((p) => p.kind === 'crane' || Math.hypot(p.x - x, p.z - z) > 1.2);
  const pickups: PickupSpot[] = [];
  const add = (x: number, z: number, kind: PickupKind): void => {
    if (pickups.length < 32 && open(x, z)) pickups.push({ kind, x, y: groundHeight(z) + CITY.kerb, z });
  };
  // A starter set near the first spawn point, just outside its safe zone.
  [['bat', 17], ['rifle', 20], ['armor', 23], ['health', 26]].forEach(([kind, dx]) => add(1 + (dx as number), 95.5, kind as PickupKind));
  const lamps = city.props.filter((p) => p.kind === 'lamp');
  const step = Math.floor(lamps.length / 30);
  for (let i = 5; i < lamps.length; i += step) {
    const l = lamps[i]!;
    // Two metres along the pavement, away from the road that the lamp leans over.
    const x = l.x - Math.cos(l.yaw) * 1.6, z = l.z + Math.sin(l.yaw) * 1.6;
    if (city.spawns.every((s) => Math.hypot(s.x - x, s.z - z) > SAFE_RADIUS + 2)) add(x, z, kinds[pickups.length % kinds.length]!);
  }
  const targets: PracticeTarget[] = [];
  for (let i = 0; i < 40 && targets.length < 6; i++) {
    const x = -14 + (i % 10) * 3.2, z = 80 - Math.floor(i / 10) * 7;
    if (open(x, z)) targets.push({ x, y: groundHeight(z) + CITY.kerb, z, yaw: 0 });
  }
  return (cached = { pickups, targets });
}
