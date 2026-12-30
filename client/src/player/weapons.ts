import { BoxGeometry, CylinderGeometry, Group, LatheGeometry, Mesh, MeshStandardMaterial, TorusGeometry, Vector2, type BufferGeometry } from 'three';
import type { WeaponName } from '@calder/shared';
import { merged } from '../render/merge.ts';

const steel = new MeshStandardMaterial({ color: 0x2b3136, roughness: 0.45, metalness: 0.7 });
const grip = new MeshStandardMaterial({ color: 0x1b1d20, roughness: 0.85 });
const wood = new MeshStandardMaterial({ color: 0xb98a55, roughness: 0.6 });
const tape = new MeshStandardMaterial({ color: 0xc8452e, roughness: 0.8 });
const accent = new MeshStandardMaterial({ color: 0xd8a531, roughness: 0.5 });

/** Original models. Guns point along +Z with the grip at the origin; the bat stands along +Y. */
const PARTS: Record<Exclude<WeaponName, 'fists'>, () => [BufferGeometry, MeshStandardMaterial, number, number, number, number?][]> = {
  pistol: () => [
    [new BoxGeometry(0.03, 0.036, 0.19), steel, 0, 0.055, 0.055],
    [new BoxGeometry(0.026, 0.02, 0.15), grip, 0, 0.03, 0.045],
    [new BoxGeometry(0.028, 0.11, 0.045), grip, 0, -0.015, -0.01, 0.22],
    [new TorusGeometry(0.02, 0.004, 6, 12), steel, 0, 0.012, 0.04, 0],
    [new BoxGeometry(0.006, 0.01, 0.01), accent, 0, 0.078, 0.14],
  ],
  rifle: () => [
    [new BoxGeometry(0.045, 0.075, 0.34), steel, 0, 0.055, 0.06],
    [new BoxGeometry(0.042, 0.05, 0.22), grip, 0, 0.055, 0.31],
    [new CylinderGeometry(0.011, 0.011, 0.24, 10).rotateX(Math.PI / 2), steel, 0, 0.065, 0.52],
    [new CylinderGeometry(0.018, 0.018, 0.05, 10).rotateX(Math.PI / 2), grip, 0, 0.065, 0.63],
    [new BoxGeometry(0.036, 0.1, 0.045), grip, 0, -0.03, -0.01, 0.25],
    [new BoxGeometry(0.03, 0.17, 0.065), steel, 0, -0.06, 0.13, -0.2],
    [new BoxGeometry(0.036, 0.055, 0.2), grip, 0, 0.045, -0.2],
    [new BoxGeometry(0.04, 0.12, 0.03), grip, 0, 0.02, -0.3],
    [new BoxGeometry(0.02, 0.028, 0.12), steel, 0, 0.11, 0.05],
    [new BoxGeometry(0.047, 0.012, 0.2), accent, 0, 0.055, 0.31],
  ],
  bat: () => [
    [new LatheGeometry([[0, -0.1], [0.022, -0.1], [0.022, -0.085], [0.013, -0.075], [0.013, 0.2], [0.024, 0.42], [0.032, 0.6], [0.031, 0.7], [0.022, 0.73], [0, 0.735]].map(([x, y]) => new Vector2(x, y)), 16), wood, 0, 0, 0],
    [new CylinderGeometry(0.0145, 0.0145, 0.2, 12), tape, 0, 0.02, 0],
  ],
};
/** Distance from the grip to the end of the barrel, and its height. */
export const MUZZLE = { pistol: { y: 0.055, z: 0.16 }, rifle: { y: 0.065, z: 0.66 } } as const;

const cache = new Map<WeaponName, Group>();
/** A copy that shares its shapes and materials with every other. Null for bare fists. */
export function weaponModel(weapon: WeaponName): Group | null {
  if (weapon === 'fists') return null;
  let model = cache.get(weapon);
  if (!model) {
    const parts = new Group();
    for (const [shape, material, x, y, z, tilt] of PARTS[weapon]()) {
      const part = new Mesh(shape, material);
      part.position.set(x, y, z);
      if (shape instanceof TorusGeometry) part.rotation.y = Math.PI / 2;
      else part.rotation.x = tilt ?? 0;
      parts.add(part);
    }
    model = new Group().add(merged(parts));
    cache.set(weapon, model);
  }
  return model.clone();
}
