import { sanitizeInput, type InputFrame } from '../input.ts';
import { createCombat, type CombatState } from '../combat/state.ts';
import { STRIKE_NAMES, WEAPONS, type WeaponName } from '../combat/weapons.ts';
import { wrapAngle } from '../locomotion.ts';
import { MAX_RIVALS } from '../missions.ts';
import { ByteReader, ByteWriter, type Rotation } from './bytes.ts';

/** Raise this when any message changes shape. Rooms refuse players on another version. */
export const PROTOCOL = 4;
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
  weapon: WeaponName;
  /** 0 to 100, rounded. */
  health: number;
  pitch: number;
  aiming: boolean; reloading: boolean; down: boolean; knockedOut: boolean; passive: boolean; protected: boolean;
}
/** The receiving player's own state, at full precision so prediction can continue from it. */
export interface SelfState extends PlayerState { sinceGrounded: number; jumpQueued: number; jumpHeld: boolean; combat: CombatState }
export const FX = ['shot', 'strike', 'hurt', 'target', 'pickup', 'honk'] as const;
/** Something brief that everyone should see or hear. It never changes the game state by itself. */
export interface Effect {
  n: number;
  kind: (typeof FX)[number];
  by: number;
  /** Player affected, or 0. */
  target: number;
  weapon: WeaponName;
  /** For blows, which one. */
  strike: number;
  amount: number;
  x: number; y: number; z: number;
}
export interface CashDrop { id: number; amount: number; x: number; y: number; z: number }
export interface CarState extends Rotation {
  /** Position in the city's parking list. */
  i: number;
  px: number; py: number; pz: number;
  vx: number; vy: number; vz: number;
  wx: number; wy: number; wz: number;
  steer: number;
  braking: boolean;
  awake: boolean;
  /** 0 is wrecked, 1 is as new. */
  health: number;
  /** Driven by the city's own traffic. */
  npc: boolean;
}
export const FOLK_STATES = ['walk', 'wait', 'run', 'down'] as const;
/** Someone out for a walk. Who they are follows from their number, and their height from the ground. */
export interface Folk { n: number; x: number; z: number; facing: number; speed: number; state: (typeof FOLK_STATES)[number] }
export const MAX_FOLK = 40;
export interface Snapshot {
  epoch: number;
  tick: number;
  /** Last input of yours that the host has applied. */
  ack: number;
  /** Fewest inputs of yours that were waiting lately. The client speeds up or slows down slightly to keep a few. */
  slack: number;
  hours: number;
  pvp: boolean;
  /** One bit for each pickup and practice target that is there now. */
  pickups: number;
  targets: number;
  drops: CashDrop[];
  effects: Effect[];
  /** Everyone's full combat state. Only in full states, so a new host can carry on. */
  fighters: { id: number; combat: CombatState }[];
  self: SelfState | null;
  players: PlayerState[];
  /** People near the receiver, or null when this packet says nothing about them. */
  folk: Folk[] | null;
  cars: CarState[];
}
export interface InputPacket {
  epoch: number;
  /** Number of the newest input. */
  last: number;
  /** Host tick that was on the player's screen at the newest input, to judge their aim fairly. */
  view: number;
  frames: InputFrame[];
}
const INPUT_BYTES = 8;
export const MAX_DROPS = 8;
export const MAX_EFFECTS = 14;

const FLAG = { sprint: 1, walk: 2, jump: 4, use: 8, fire: 16, aim: 32, kick: 64, reload: 128 } as const;

function writeInput(w: ByteWriter, i: InputFrame): void {
  w.i8(Math.round(i.moveX * 127)).i8(Math.round(i.moveY * 127)).angle(i.yaw)
    .u8((i.sprint ? FLAG.sprint : 0) | (i.walk ? FLAG.walk : 0) | (i.jump ? FLAG.jump : 0) | (i.use ? FLAG.use : 0)
      | (i.fire ? FLAG.fire : 0) | (i.aim ? FLAG.aim : 0) | (i.kick ? FLAG.kick : 0) | (i.reload ? FLAG.reload : 0))
    .i16(i.pitch * 16384).u8(i.slot);
}
function readInput(r: ByteReader): InputFrame {
  const moveX = r.i8() / 127, moveY = r.i8() / 127, yaw = r.angle(), f = r.u8(), pitch = r.i16() / 16384, slot = r.u8();
  return sanitizeInput({ moveX, moveY, yaw, sprint: !!(f & FLAG.sprint), walk: !!(f & FLAG.walk), jump: !!(f & FLAG.jump), use: !!(f & FLAG.use), fire: !!(f & FLAG.fire), aim: !!(f & FLAG.aim), kick: !!(f & FLAG.kick), reload: !!(f & FLAG.reload), pitch, slot });
}
/** Rounds an input exactly as sending it would, so prediction uses the same numbers as the host. */
export function roundInput(input: InputFrame): InputFrame {
  const w = new ByteWriter(16);
  writeInput(w, sanitizeInput(input));
  return readInput(new ByteReader(w.done()));
}

export function encodeInput(p: InputPacket): ArrayBuffer {
  const w = new ByteWriter(128);
  w.u8(PACKET.input).u8(p.epoch & 255).u32(p.last).u32(Math.max(0, Math.round(p.view))).u8(p.frames.length);
  for (const f of p.frames) writeInput(w, f);
  return w.done();
}

const isFinitePlayer = (p: PlayerState): boolean => [p.x, p.y, p.z, p.vx, p.vy, p.vz, p.facing].every(Number.isFinite);

const PLAYER_FLAGS = ['grounded', 'aiming', 'reloading', 'down', 'knockedOut', 'passive', 'protected'] as const;
function writePlayer(w: ByteWriter, p: PlayerState): void {
  w.u8(p.id).u8(p.car + 1).u8(PLAYER_FLAGS.reduce((bits, k, i) => bits | (p[k] ? 1 << i : 0), 0));
  w.u8(WEAPONS.indexOf(p.weapon)).u8(Math.max(0, Math.min(100, Math.ceil(p.health)))).i8(Math.round(p.pitch * 80));
  w.metres(p.x).metres(p.y).metres(p.z).speed(p.vx).speed(p.vy).speed(p.vz).angle(p.facing);
}
function readWeapon(r: ByteReader): WeaponName {
  const w = WEAPONS[r.u8()];
  if (!w) throw new RangeError('Unknown weapon');
  return w;
}
function readPlayer(r: ByteReader): PlayerState {
  const id = r.u8(), car = r.u8() - 1, f = r.u8(), weapon = readWeapon(r), health = r.u8(), pitch = r.i8() / 80;
  const flags = Object.fromEntries(PLAYER_FLAGS.map((k, i) => [k, (f & (1 << i)) !== 0])) as Pick<PlayerState, (typeof PLAYER_FLAGS)[number]>;
  return { id, car, weapon, health, pitch, ...flags, x: r.metres(), y: r.metres(), z: r.metres(), vx: r.speed(), vy: r.speed(), vz: r.speed(), facing: r.angle() };
}

const COUNTS = ['pistolAmmo', 'pistolSpare', 'rifleAmmo', 'rifleSpare', 'cooldown', 'reload', 'strikeIn', 'stun', 'down'] as const;
const LONG_COUNTS = ['knockedOut', 'protection', 'passiveIn', 'calm'] as const;
const LEVELS = ['health', 'armor', 'bloom', 'poise'] as const;
function writeCombat(w: ByteWriter, c: CombatState): void {
  w.u8(WEAPONS.indexOf(c.weapon) | (c.triggerHeld ? 16 : 0) | (c.passive ? 32 : 0)).u8(c.owned).u8(c.strike ? STRIKE_NAMES.indexOf(c.strike) + 1 : 0);
  for (const k of COUNTS) w.u8(c[k]);
  for (const k of LONG_COUNTS) w.u16(c[k]);
  for (const k of LEVELS) w.f32(c[k]);
  w.u32(c.cash);
}
function readCombat(r: ByteReader): CombatState {
  const c = createCombat(), f = r.u8(), weapon = WEAPONS[f & 15];
  if (!weapon) throw new RangeError('Unknown weapon');
  Object.assign(c, { weapon, triggerHeld: !!(f & 16), passive: !!(f & 32), owned: r.u8(), strike: STRIKE_NAMES[r.u8() - 1] ?? null });
  for (const k of COUNTS) c[k] = r.u8();
  for (const k of LONG_COUNTS) c[k] = r.u16();
  for (const k of LEVELS) if (!Number.isFinite((c[k] = r.f32()))) throw new RangeError('Bad combat state');
  c.cash = r.u32();
  return c;
}
function writeSelf(w: ByteWriter, p: SelfState): void {
  writePlayer(w, p);
  w.u8(p.jumpHeld ? 1 : 0);
  for (const v of [p.x, p.y, p.z, p.vx, p.vy, p.vz, p.facing, p.sinceGrounded, p.jumpQueued]) w.f32(v);
  writeCombat(w, p.combat);
}
function readSelf(r: ByteReader): SelfState {
  const rough = readPlayer(r), jumpHeld = r.u8() === 1;
  const s = { ...rough, jumpHeld, x: r.f32(), y: r.f32(), z: r.f32(), vx: r.f32(), vy: r.f32(), vz: r.f32(), facing: r.f32(), sinceGrounded: r.f32(), jumpQueued: r.f32(), combat: readCombat(r) };
  if (!isFinitePlayer(s)) throw new RangeError('Bad player state');
  return s;
}
function writeEffect(w: ByteWriter, e: Effect): void {
  w.u16(e.n & 0xffff).u8(FX.indexOf(e.kind)).u8(e.by).u8(e.target).u8(WEAPONS.indexOf(e.weapon)).u8(e.strike).u8(Math.min(255, Math.round(e.amount))).metres(e.x).metres(e.y).metres(e.z);
}
function readEffect(r: ByteReader): Effect {
  const n = r.u16(), kind = FX[r.u8()];
  if (!kind) throw new RangeError('Unknown effect');
  return { n, kind, by: r.u8(), target: r.u8(), weapon: readWeapon(r), strike: r.u8(), amount: r.u8(), x: r.metres(), y: r.metres(), z: r.metres() };
}
function writeList<T>(w: ByteWriter, items: T[], write: (item: T) => void): void {
  w.u8(items.length);
  items.forEach(write);
}
const readList = <T>(r: ByteReader, read: (r: ByteReader) => T): T[] => Array.from({ length: r.u8() }, () => read(r));

export const CAR_BYTES = 28;
function writeCar(w: ByteWriter, c: CarState): void {
  w.u8(c.i).u8((c.braking ? 1 : 0) | (c.awake ? 2 : 0) | (c.npc ? 4 : 0)).metres(c.px).metres(c.py).metres(c.pz).rotation(c)
    .speed(c.vx).speed(c.vy).speed(c.vz).i8(Math.round(Math.max(-1, Math.min(1, c.steer)) * 127));
  for (const v of [c.wx, c.wy, c.wz]) w.i8(Math.round(Math.max(-12.7, Math.min(12.7, v)) * 10));
  w.u8(Math.round(Math.max(0, Math.min(1, c.health)) * 255));
}
function readCar(r: ByteReader): CarState {
  const i = r.u8(), f = r.u8(), px = r.metres(), py = r.metres(), pz = r.metres(), q = r.rotation();
  const car = { i, braking: !!(f & 1), awake: !!(f & 2), npc: !!(f & 4), px, py, pz, ...q, vx: r.speed(), vy: r.speed(), vz: r.speed(), steer: r.i8() / 127, wx: r.i8() / 10, wy: r.i8() / 10, wz: r.i8() / 10, health: r.u8() / 255 };
  return car;
}

const NO_FOLK = 255;
function writeFolk(w: ByteWriter, f: Folk): void {
  w.u8(f.n).metres(f.x).metres(f.z).i8(Math.round((wrapAngle(f.facing) / Math.PI) * 127)).u8(FOLK_STATES.indexOf(f.state) | (Math.min(63, Math.round(f.speed * 8)) << 2));
}
function readFolk(r: ByteReader): Folk {
  const n = r.u8(), x = r.metres(), z = r.metres(), facing = (r.i8() / 127) * Math.PI, s = r.u8();
  return { n, x, z, facing, speed: (s >> 2) / 8, state: FOLK_STATES[s & 3]! };
}

/** @param s Cars that do not fit are dropped from the end, so put the important ones first. */
export function encodeSnapshot(s: Snapshot, limit = SNAPSHOT_LIMIT, type: number = PACKET.snapshot): ArrayBuffer {
  const w = new ByteWriter(Math.max(limit, 1024) + 64);
  w.u8(type).u8(s.epoch & 255).u32(s.tick).u32(s.ack).u8(Math.min(255, s.slack)).u16(Math.round((s.hours / 24) * 65536) & 0xffff);
  w.u8((s.self ? 1 : 0) | (s.pvp ? 2 : 0)).u32(s.pickups >>> 0).u8(s.targets);
  if (s.self) writeSelf(w, s.self);
  writeList(w, s.players, (p) => writePlayer(w, p));
  writeList(w, s.drops.slice(-MAX_DROPS), (d) => w.u8(d.id).u16(d.amount).metres(d.x).metres(d.y).metres(d.z));
  writeList(w, s.effects.slice(-MAX_EFFECTS), (e) => writeEffect(w, e));
  writeList(w, s.fighters, (f) => writeCombat(w.u8(f.id), f.combat));
  if (s.folk) writeList(w, s.folk.slice(0, MAX_FOLK), (f) => writeFolk(w, f));
  else w.u8(NO_FOLK);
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
      const epoch = r.u8(), last = r.u32(), view = r.u32(), n = r.u8();
      if (n === 0 || n > INPUT_REPEAT || last < n || r.left !== n * INPUT_BYTES) return null;
      return { type: 'input', data: { epoch, last, view, frames: Array.from({ length: n }, () => readInput(r)) } };
    }
    if (type !== PACKET.snapshot && type !== PACKET.world) return null;
    const head = { epoch: r.u8(), tick: r.u32(), ack: r.u32(), slack: r.u8(), hours: (r.u16() / 65536) * 24 };
    const flags = r.u8(), pickups = r.u32(), targets = r.u8();
    const self = flags & 1 ? readSelf(r) : null;
    const players = readList(r, readPlayer);
    const drops = readList(r, () => ({ id: r.u8(), amount: r.u16(), x: r.metres(), y: r.metres(), z: r.metres() }));
    const effects = readList(r, readEffect);
    const fighters = readList(r, () => ({ id: r.u8(), combat: readCombat(r) }));
    const crowd = r.u8();
    if (crowd !== NO_FOLK && crowd > MAX_FOLK) return null;
    const folk = crowd === NO_FOLK ? null : Array.from({ length: crowd }, () => readFolk(r));
    const cars = readList(r, readCar);
    if (r.left !== 0 || players.length > MAX_PLAYERS + MAX_RIVALS) return null;
    return { type: type === PACKET.world ? 'world' : 'snapshot', data: { ...head, pvp: !!(flags & 2), pickups, targets, self, players, drops, effects, fighters, folk, cars } };
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}
