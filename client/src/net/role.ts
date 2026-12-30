import { isSafe, TICK_RATE, type CashDrop, type Cause, type CombatState, type Effect, type Folk, type GameEvent, type InputFrame, type Job, type JobResult, type PlayerState, type RosterEntry, type Score } from '@calder/shared';
import type { Player, World } from '../sim/world.ts';

/** `state` may be lost or arrive out of order. `events` always arrives, in order. */
export type Channel = 'state' | 'events';
export type Send = (to: number, channel: Channel, data: string | ArrayBuffer) => void;

/** What the game needs from either side of a room. Solo play is a host with nobody connected. */
export interface Role {
  readonly kind: 'host' | 'client';
  readonly me: Player;
  /** Multiplies the speed of the simulation clock, always close to 1. */
  readonly rate: number;
  roster: RosterEntry[];
  tick(input: InputFrame): void;
  receive(from: number, data: string | ArrayBuffer): void;
  say(text: string): void;
  /** Asks to go back to the first spawn point. Returns false when that is not allowed now. */
  respawn(): boolean;
  /** Asks to turn passive mode on or off. Returns false in the middle of a fight. */
  setPassive(on: boolean): boolean;
  readonly pvp: boolean;
  /** One bit for each pickup and practice target that is there now. */
  readonly pickups: number;
  readonly targets: number;
  readonly drops: CashDrop[];
  readonly scoreList: Score[];
  /** Everyone's jobs in progress, and the host's clock in ticks, which their times are measured by. */
  readonly jobs: readonly Job[];
  readonly time: number;
  /** People out for a walk nearby. */
  readonly walkers: Iterable<Walker>;
  /** Asks to start or join the job here, or to try the last one again. */
  startJob(again: boolean): void;
  quitJob(): void;
  /** Things to show and hear since the last call. */
  takeEffects(): Effect[];
}
export interface Walker extends Folk { y: number }
/** How busy a host makes the city. */
export interface Bustle { cars: number; people: number }
/** Going back to the start is not a way out of a fight. */
export const canReturn = (c: CombatState): boolean => c.knockedOut === 0 && c.calm >= 10 * TICK_RATE;
export const inSafeZone = (w: World, p: Player): boolean => isSafe(w.city, w.where(p));
export interface RoleEvents {
  chat: (from: number, text: string) => void;
  roster: () => void;
  out: (who: number, by: number, cause: Cause) => void;
  /** A job ended, for anyone in the room. */
  result: (r: JobResult) => void;
}
export type { GameEvent };

export function playerState(world: World, p: Player): PlayerState {
  const { position: a, state: s } = p.body;
  const car = world.cars[p.car], c = p.combat;
  const fight = {
    weapon: c.weapon, health: c.health, pitch: p.pitch, aiming: p.aiming, reloading: c.reload > 0, down: c.down > 0,
    knockedOut: c.knockedOut > 0, passive: c.passive, protected: c.protection > 0,
  };
  if (car) return { id: p.id, car: p.car, x: car.position.x, y: car.position.y, z: car.position.z, vx: 0, vy: 0, vz: 0, facing: car.yaw, grounded: true, ...fight };
  return { id: p.id, car: -1, x: a.x, y: a.y, z: a.z, vx: s.vx, vy: s.vy, vz: s.vz, facing: s.facing, grounded: s.grounded, ...fight };
}
