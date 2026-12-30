import type { GameEvent, InputFrame, PlayerState, RosterEntry } from '@calder/shared';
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
  /** Asks to go back to the first spawn point. */
  respawn(): void;
}
export interface RoleEvents {
  chat: (from: number, text: string) => void;
  roster: () => void;
}
export type { GameEvent };

export function playerState(world: World, p: Player): PlayerState {
  const { position: a, state: s } = p.body;
  const car = world.cars[p.car];
  if (car) return { id: p.id, car: p.car, x: car.position.x, y: car.position.y, z: car.position.z, vx: 0, vy: 0, vz: 0, facing: car.yaw, grounded: true };
  return { id: p.id, car: -1, x: a.x, y: a.y, z: a.z, vx: s.vx, vy: s.vy, vz: s.vz, facing: s.facing, grounded: s.grounded };
}
