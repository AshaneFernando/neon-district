export const WEAPONS = ['fists', 'bat', 'pistol', 'rifle'] as const;
export type WeaponName = (typeof WEAPONS)[number];
export type StrikeName = 'jab' | 'kick' | 'swing';

export interface GunSpec {
  label: string;
  damage: number;
  /** Ticks between shots. */
  every: number;
  range: number;
  /** Full damage up to here, falling to half at full range. */
  falloffFrom: number;
  magazine: number;
  /** Most spare rounds carried. */
  spare: number;
  reload: number;
  automatic: boolean;
  /** Half angle of the cone in radians, when aiming and from the hip. */
  aimed: number; hip: number;
  /** Extra cone per shot in quick succession, and how far the view kicks up. */
  bloom: number; kick: number;
  poise: number;
}
export interface StrikeSpec {
  damage: number;
  every: number;
  /** Ticks from pressing the button to landing the blow. */
  windup: number;
  range: number;
  /** Half angle in radians. */
  arc: number;
  /** Balance taken from the target. At 100 they are knocked down. */
  poise: number;
}

export const GUNS: Record<'pistol' | 'rifle', GunSpec> = {
  pistol: { label: 'Pistol', damage: 18, every: 15, range: 60, falloffFrom: 25, magazine: 12, spare: 60, reload: 84, automatic: false, aimed: 0.004, hip: 0.022, bloom: 0.007, kick: 0.018, poise: 12 },
  rifle: { label: 'Rifle', damage: 14, every: 7, range: 120, falloffFrom: 55, magazine: 30, spare: 120, reload: 126, automatic: true, aimed: 0.003, hip: 0.03, bloom: 0.004, kick: 0.011, poise: 8 },
};
export const STRIKES: Record<StrikeName, StrikeSpec> = {
  jab: { damage: 8, every: 24, windup: 9, range: 1.5, arc: 0.9, poise: 22 },
  kick: { damage: 14, every: 50, windup: 15, range: 1.8, arc: 0.7, poise: 65 },
  swing: { damage: 25, every: 55, windup: 20, range: 2.2, arc: 1.1, poise: 70 },
};
export const STRIKE_NAMES = ['jab', 'kick', 'swing'] as const;
export const LABELS: Record<WeaponName, string> = { fists: 'Fists', bat: 'Bat', pistol: GUNS.pistol.label, rifle: GUNS.rifle.label };
export const isGun = (w: WeaponName): w is 'pistol' | 'rifle' => w === 'pistol' || w === 'rifle';
export const HEADSHOT = 1.6;

export function gunDamage(gun: GunSpec, distance: number, head: boolean): number {
  if (distance > gun.range) return 0;
  const fade = distance <= gun.falloffFrom ? 1 : 1 - 0.5 * ((distance - gun.falloffFrom) / (gun.range - gun.falloffFrom));
  return gun.damage * fade * (head ? HEADSHOT : 1);
}
