import { TICK_DT, TICK_RATE } from '../clock.ts';
import type { InputFrame } from '../input.ts';
import { GUNS, isGun, STRIKES, WEAPONS, type StrikeName, type WeaponName } from './weapons.ts';

const seconds = (s: number): number => Math.round(s * TICK_RATE);
export const COMBAT = {
  health: 100, armor: 100,
  /** Rest needed before health returns, how fast, and how far. */
  regenAfter: seconds(6), regenPerSecond: 4, regenUpTo: 50,
  knockedOut: seconds(5), protected: seconds(3), down: seconds(1.6), stun: seconds(0.25),
  poise: 100, poisePerSecond: 25,
  /** Peace needed before turning passive mode on, then the wait. Turning it off is quicker. */
  passiveCalm: seconds(10), passiveOn: seconds(5), passiveOff: seconds(3),
  switchTime: seconds(0.35),
  startCash: 100, cashDropShare: 0.2, cashDropMost: 500,
} as const;

/** Everything about one player's fight. The host owns it; the player's own browser runs the same rules ahead of time. */
export interface CombatState {
  health: number;
  armor: number;
  weapon: WeaponName;
  /** One flag per weapon, in WEAPONS order. */
  owned: number;
  pistolAmmo: number; pistolSpare: number;
  rifleAmmo: number; rifleSpare: number;
  /** Ticks until another attack is allowed. */
  cooldown: number;
  /** Ticks left of a reload, or 0. */
  reload: number;
  strike: StrikeName | null;
  /** Ticks until the blow lands. */
  strikeIn: number;
  /** 0 is steady, 1 is as wild as it gets. */
  bloom: number;
  triggerHeld: boolean;
  poise: number;
  stun: number;
  down: number;
  knockedOut: number;
  protection: number;
  passive: boolean;
  /** Ticks until passive mode changes, or 0. */
  passiveIn: number;
  /** Ticks since this player last attacked or was hurt. */
  calm: number;
  cash: number;
}

export const createCombat = (): CombatState => ({
  health: COMBAT.health, armor: 0, weapon: 'fists', owned: 0b0101, pistolAmmo: GUNS.pistol.magazine, pistolSpare: 24, rifleAmmo: 0, rifleSpare: 0,
  cooldown: 0, reload: 0, strike: null, strikeIn: 0, bloom: 0, triggerHeld: false, poise: 0, stun: 0, down: 0, knockedOut: 0, protection: 0,
  passive: false, passiveIn: 0, calm: COMBAT.passiveCalm, cash: COMBAT.startCash,
});

export const owns = (s: CombatState, w: WeaponName): boolean => (s.owned & (1 << WEAPONS.indexOf(w))) !== 0;
export const ammoOf = (s: CombatState): { loaded: number; spare: number } | null =>
  s.weapon === 'pistol' ? { loaded: s.pistolAmmo, spare: s.pistolSpare } : s.weapon === 'rifle' ? { loaded: s.rifleAmmo, spare: s.rifleSpare } : null;
/** True when the player cannot act at all. */
export const isHelpless = (s: CombatState): boolean => s.knockedOut > 0 || s.down > 0;

export type Attack = { kind: 'shot'; weapon: 'pistol' | 'rifle'; /** Half angle of the cone. */ cone: number } | { kind: 'start' | 'land'; strike: StrikeName };

const drop = (n: number): number => Math.max(0, n - 1);

/** Removes what a stunned, fallen or knocked-out player may not do. */
export function limitInput(s: CombatState, input: InputFrame): InputFrame {
  if (isHelpless(s)) return { ...input, moveX: 0, moveY: 0, jump: false, use: false, fire: false, kick: false, aim: false, reload: false, slot: 0, sprint: false };
  if (s.stun > 0) return { ...input, moveX: input.moveX * 0.35, moveY: input.moveY * 0.35, sprint: false, jump: false, fire: false, kick: false };
  // A blow commits you to facing where you look until it lands.
  if (s.strike) return { ...input, aim: true, sprint: false };
  return input;
}

/**
 * Advances one tick using input that has been through limitInput. Rate of fire, ammunition and reload times are
 * decided here and nowhere else, so no message can get around them.
 */
export function stepCombat(s: CombatState, input: InputFrame, driving: boolean): Attack | null {
  s.calm = Math.min(s.calm + 1, 60_000);
  s.cooldown = drop(s.cooldown);
  s.stun = drop(s.stun);
  s.down = drop(s.down);
  s.protection = drop(s.protection);
  s.poise = Math.max(0, s.poise - COMBAT.poisePerSecond * TICK_DT);
  s.bloom = Math.max(0, s.bloom - 1.6 * TICK_DT);
  if (s.knockedOut > 0) {
    // Stays at 1 until the host puts the player back on their feet.
    s.knockedOut = Math.max(1, s.knockedOut - 1);
    return null;
  }
  if (s.calm > COMBAT.regenAfter && s.health < COMBAT.regenUpTo) s.health = Math.min(COMBAT.regenUpTo, s.health + COMBAT.regenPerSecond * TICK_DT);
  if (s.passiveIn > 0 && --s.passiveIn === 0) s.passive = !s.passive;

  const pressed = input.fire && !s.triggerHeld;
  s.triggerHeld = input.fire;
  if (s.strike && --s.strikeIn <= 0) {
    const { strike } = s;
    s.strike = null;
    return { kind: 'land', strike };
  }
  if (driving || s.down > 0) {
    s.reload = 0;
    s.strike = null;
    return null;
  }
  const wanted = WEAPONS[input.slot - 1];
  if (wanted && wanted !== s.weapon && owns(s, wanted) && !s.strike) {
    s.weapon = wanted;
    s.reload = 0;
    s.cooldown = Math.max(s.cooldown, COMBAT.switchTime);
  }
  if (s.reload > 0 && --s.reload === 0) finishReload(s);
  if (s.strike || s.passive) return null;

  if (input.kick && s.cooldown === 0) return startStrike(s, 'kick');
  if (!isGun(s.weapon)) return input.fire && s.cooldown === 0 ? startStrike(s, s.weapon === 'bat' ? 'swing' : 'jab') : null;

  const gun = GUNS[s.weapon], ammo = ammoOf(s)!;
  if (s.reload > 0) return null;
  if ((input.reload && ammo.loaded < gun.magazine) || (pressed && ammo.loaded === 0)) {
    if (ammo.spare > 0) s.reload = gun.reload;
    return null;
  }
  if (s.cooldown > 0 || ammo.loaded === 0 || !(gun.automatic ? input.fire : pressed)) return null;
  if (s.weapon === 'pistol') s.pistolAmmo--;
  else s.rifleAmmo--;
  s.cooldown = gun.every;
  const cone = (input.aim ? gun.aimed : gun.hip) + gun.bloom * s.bloom * 6;
  s.bloom = Math.min(1, s.bloom + 0.17);
  attacked(s);
  return { kind: 'shot', weapon: s.weapon, cone };
}

function startStrike(s: CombatState, strike: StrikeName): Attack {
  s.strike = strike;
  s.strikeIn = STRIKES[strike].windup;
  s.cooldown = STRIKES[strike].every;
  s.reload = 0;
  attacked(s);
  return { kind: 'start', strike };
}

function attacked(s: CombatState): void {
  s.calm = 0;
  // Attacking gives up protection and cancels hiding in passive mode.
  s.protection = 0;
  if (!s.passive) s.passiveIn = 0;
}

function finishReload(s: CombatState): void {
  if (!isGun(s.weapon)) return;
  const a = `${s.weapon}Ammo` as const, b = `${s.weapon}Spare` as const;
  const moved = Math.min(GUNS[s.weapon].magazine - s[a], s[b]);
  s[a] += moved;
  s[b] -= moved;
}

export interface Hurt { taken: number; knockedDown: boolean; knockedOut: boolean }

/** Takes armour first, then health. Never call this for a target that canHurt() refuses. */
export function hurt(s: CombatState, damage: number, poise: number): Hurt {
  if (!(damage > 0) || s.knockedOut > 0) return { taken: 0, knockedDown: false, knockedOut: false };
  const absorbed = Math.min(s.armor, damage);
  s.armor -= absorbed;
  s.health = Math.max(0, s.health - (damage - absorbed));
  s.calm = 0;
  if (!s.passive) s.passiveIn = 0;
  s.reload = 0;
  if (s.health < 0.01) {
    Object.assign(s, { health: 0, knockedOut: COMBAT.knockedOut, down: 0, stun: 0, strike: null, poise: 0 });
    return { taken: damage, knockedDown: false, knockedOut: true };
  }
  if (s.down > 0) return { taken: damage, knockedDown: false, knockedOut: false };
  s.poise += poise;
  if (s.poise >= COMBAT.poise) {
    Object.assign(s, { poise: 0, down: COMBAT.down, strike: null, stun: 0 });
    return { taken: damage, knockedDown: true, knockedOut: false };
  }
  if (poise >= 20) {
    s.stun = COMBAT.stun;
    s.strike = null;
  }
  return { taken: damage, knockedDown: false, knockedOut: false };
}

export function revive(s: CombatState): void {
  Object.assign(s, { health: COMBAT.health, armor: 0, knockedOut: 0, down: 0, stun: 0, poise: 0, strike: null, reload: 0, cooldown: 0, bloom: 0, protection: COMBAT.protected });
}

/** The one place that decides whether a player may be hurt by another. */
export function canHurt(attacker: { combat: CombatState; safe: boolean }, target: { combat: CombatState; safe: boolean }, pvp: boolean): boolean {
  return pvp && !attacker.combat.passive && !target.combat.passive && !attacker.safe && !target.safe
    && target.combat.protection === 0 && target.combat.knockedOut === 0;
}

/** Starts the wait to change passive mode. Returns false in the middle of a fight. */
export function askPassive(s: CombatState, on: boolean): boolean {
  if (s.passive === on) {
    s.passiveIn = 0;
    return true;
  }
  if (s.knockedOut > 0 || (on && s.calm < COMBAT.passiveCalm)) return false;
  if (s.passiveIn === 0) s.passiveIn = on ? COMBAT.passiveOn : COMBAT.passiveOff;
  return true;
}

export type PickupKind = 'bat' | 'pistol' | 'rifle' | 'armor' | 'health';
/** Returns false when the player has no use for it, so it stays for someone else. */
export function collect(s: CombatState, kind: PickupKind): boolean {
  if (s.knockedOut > 0) return false;
  if (kind === 'armor') {
    if (s.armor >= COMBAT.armor) return false;
    s.armor = Math.min(COMBAT.armor, s.armor + 50);
    return true;
  }
  if (kind === 'health') {
    if (s.health >= COMBAT.health) return false;
    s.health = Math.min(COMBAT.health, s.health + 40);
    return true;
  }
  const had = owns(s, kind);
  s.owned |= 1 << WEAPONS.indexOf(kind);
  if (kind === 'bat') return !had;
  const gun = GUNS[kind], a = `${kind}Ammo` as const, b = `${kind}Spare` as const;
  if (!had) s[a] = gun.magazine;
  if (had && s[b] >= gun.spare) return false;
  s[b] = Math.min(gun.spare, s[b] + gun.magazine);
  return true;
}
