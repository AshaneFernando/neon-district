import { sanitizeInput, type InputFrame } from '../input.ts';
import { ByteReader, ByteWriter, type Rotation } from './bytes.ts';

/** Raise this when any message changes shape. Rooms refuse players on another version. */
export const PROTOCOL = 1;
export const MAX_PLAYERS = 8;
/** Simulation ticks between snapshots (20 Hz) and between input packets (30 Hz). */
export const SNAPSHOT_EVERY = 3;
export const INPUT_EVERY = 2;
/** Each input packet carries this many recent ticks, so three packets in a row can be lost. */
export const INPUT_REPEAT = 8;
/** Kept under the usual network packet size so a snapshot is never split. */
export const SNAPSHOT_LIMIT = 1150;

export const PACKET = { input: 1, snapshot: 2, world: 3 } as const;

export interface PlayerState {
  id: number;
  /** Index of the car being driven, or -1. */
  car: number;
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  facing: number;
  grounded: boolean;
}
/** The receiving player's own state, at full precision so prediction can continue from it. */
export interface SelfState extends PlayerState { sinceGrounded: number; jumpQueued: number; jumpHeld: boolean }
export interface CarState extends Rotation {
  /** Position in the city's parking list. */
  i: number;
  px: number; py: number; pz: number;
  vx: number; vy: number; vz: number;
  wx: number; wy: number; wz: number;
  steer: number;
  braking: boolean;
  awake: boolean;
}
export interface Snapshot {
  epoch: number;
  tick: number;
  /** Last input of yours that the host has applied. */
  ack: number;
  /** Fewest inputs of yours that were waiting lately. The client speeds up or slows down slightly to keep a few. */
  slack: number;
  hours: number;
  self: SelfState | null;
  players: PlayerState[];
  cars: CarState[];
}
export interface InputPacket { epoch: number; /** Number of the newest input. */ last: number; frames: InputFrame[] }

const FLAG = { sprint: 1, walk: 2, jump: 4, use: 8 } as const;

function writeInput(w: ByteWriter, i: InputFrame): void {
  w.i8(Math.round(i.moveX * 127)).i8(Math.round(i.moveY * 127)).angle(i.yaw)
    .u8((i.sprint ? FLAG.sprint : 0) | (i.walk ? FLAG.walk : 0) | (i.jump ? FLAG.jump : 0) | (i.use ? FLAG.use : 0));
}
function readInput(r: ByteReader): InputFrame {
  const moveX = r.i8() / 127, moveY = r.i8() / 127, yaw = r.angle(), f = r.u8();
  return sanitizeInput({ moveX, moveY, yaw, sprint: !!(f & FLAG.sprint), walk: !!(f & FLAG.walk), jump: !!(f & FLAG.jump), use: !!(f & FLAG.use) });
}
/** Rounds an input exactly as sending it would, so prediction uses the same numbers as the host. */
export function roundInput(input: InputFrame): InputFrame {
  const w = new ByteWriter(8);
  writeInput(w, sanitizeInput(input));
  return readInput(new ByteReader(w.done()));
}

export function encodeInput(p: InputPacket): ArrayBuffer {
  const w = new ByteWriter(128);
  w.u8(PACKET.input).u8(p.epoch & 255).u32(p.last).u8(p.frames.length);
  for (const f of p.frames) writeInput(w, f);
  return w.done();
}

const isFinitePlayer = (p: PlayerState): boolean => [p.x, p.y, p.z, p.vx, p.vy, p.vz, p.facing].every(Number.isFinite);

function writePlayer(w: ByteWriter, p: PlayerState): void {
  w.u8(p.id).u8(p.car + 1).u8(p.grounded ? 1 : 0).metres(p.x).metres(p.y).metres(p.z).speed(p.vx).speed(p.vy).speed(p.vz).angle(p.facing);
}
function readPlayer(r: ByteReader): PlayerState {
  const id = r.u8(), car = r.u8() - 1, grounded = (r.u8() & 1) === 1;
  return { id, car, grounded, x: r.metres(), y: r.metres(), z: r.metres(), vx: r.speed(), vy: r.speed(), vz: r.speed(), facing: r.angle() };
}
function writeSelf(w: ByteWriter, p: SelfState): void {
  w.u8(p.id).u8(p.car + 1).u8((p.grounded ? 1 : 0) | (p.jumpHeld ? 2 : 0));
  for (const v of [p.x, p.y, p.z, p.vx, p.vy, p.vz, p.facing, p.sinceGrounded, p.jumpQueued]) w.f32(v);
}
function readSelf(r: ByteReader): SelfState {
  const id = r.u8(), car = r.u8() - 1, f = r.u8();
  const s = { id, car, grounded: !!(f & 1), jumpHeld: !!(f & 2), x: r.f32(), y: r.f32(), z: r.f32(), vx: r.f32(), vy: r.f32(), vz: r.f32(), facing: r.f32(), sinceGrounded: r.f32(), jumpQueued: r.f32() };
  if (!isFinitePlayer(s)) throw new RangeError('Bad player state');
  return s;
}
export const CAR_BYTES = 28;
function writeCar(w: ByteWriter, c: CarState): void {
  w.u8(c.i).u8((c.braking ? 1 : 0) | (c.awake ? 2 : 0)).metres(c.px).metres(c.py).metres(c.pz).rotation(c)
    .speed(c.vx).speed(c.vy).speed(c.vz).i8(Math.round(Math.max(-1, Math.min(1, c.steer)) * 127));
  for (const v of [c.wx, c.wy, c.wz]) w.i8(Math.round(Math.max(-12.7, Math.min(12.7, v)) * 10));
  w.u8(0);
}
function readCar(r: ByteReader): CarState {
  const i = r.u8(), f = r.u8(), px = r.metres(), py = r.metres(), pz = r.metres(), q = r.rotation();
  const car = { i, braking: !!(f & 1), awake: !!(f & 2), px, py, pz, ...q, vx: r.speed(), vy: r.speed(), vz: r.speed(), steer: r.i8() / 127, wx: r.i8() / 10, wy: r.i8() / 10, wz: r.i8() / 10 };
  r.u8();
  return car;
}

/** @param s Cars that do not fit are dropped from the end, so put the important ones first. */
export function encodeSnapshot(s: Snapshot, limit = SNAPSHOT_LIMIT, type: number = PACKET.snapshot): ArrayBuffer {
  const w = new ByteWriter(Math.max(limit, 1024) + 64);
  w.u8(type).u8(s.epoch & 255).u32(s.tick).u32(s.ack).u8(Math.min(255, s.slack)).u16(Math.round((s.hours / 24) * 65536) & 0xffff);
  w.u8(s.self ? 1 : 0);
  if (s.self) writeSelf(w, s.self);
  w.u8(s.players.length);
  for (const p of s.players) writePlayer(w, p);
  const room = Math.max(0, Math.floor((limit - w.length - 1) / CAR_BYTES));
  const cars = s.cars.slice(0, Math.min(255, room));
  w.u8(cars.length);
  for (const c of cars) writeCar(w, c);
  return w.done();
}

export type Packet = { type: 'input'; data: InputPacket } | { type: 'snapshot' | 'world'; data: Snapshot };

/** Returns null for anything malformed. Never throws, whatever a peer sends. */
export function decodePacket(bytes: ArrayBuffer): Packet | null {
  try {
    const r = new ByteReader(bytes);
    const type = r.u8();
    if (type === PACKET.input) {
      const epoch = r.u8(), last = r.u32(), n = r.u8();
      if (n === 0 || n > INPUT_REPEAT || last < n || r.left !== n * 5) return null;
      return { type: 'input', data: { epoch, last, frames: Array.from({ length: n }, () => readInput(r)) } };
    }
    if (type !== PACKET.snapshot && type !== PACKET.world) return null;
    const head = { epoch: r.u8(), tick: r.u32(), ack: r.u32(), slack: r.u8(), hours: (r.u16() / 65536) * 24 };
    const self = r.u8() ? readSelf(r) : null;
    const players = Array.from({ length: r.u8() }, () => readPlayer(r));
    const cars = Array.from({ length: r.u8() }, () => readCar(r));
    if (r.left !== 0 || players.length > MAX_PLAYERS) return null;
    return { type: type === PACKET.world ? 'world' : 'snapshot', data: { ...head, self, players, cars } };
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}
