import { Quaternion, Vector3 } from 'three';
import {
  askPassive, createCombat, footing, decodePacket, direction, GUNS, limitInput, scatter, stepCombat, STRIKE_NAMES,
   encodeInput, filterChat, INPUT_EVERY, INPUT_REPEAT, parseEvent, PlayoutClock, roundInput, TICK_DT, Track, wrapAngle,
  type Attack, type CarState, type CashDrop, type CombatState, type Effect, type Folk, type InputFrame, type Job, type LocomotionState, type PlayerState, type RosterEntry, type Score, type Snapshot,
} from '@calder/shared';
import { isGone, type VehicleBody } from '../physics/vehicleBody.ts';
import type { Handover } from '../sim/combat.ts';
import { holdStill } from '../sim/jobs.ts';
import type { Player, World } from '../sim/world.ts';
import { canReturn, type Role, type Walker, type RoleEvents, type Send } from './role.ts';

const HISTORY = 240;
/** Errors smaller than this are rounding, not mistakes. */
const FOOT_ERROR = 0.02;
const CAR_ERROR = 0.04;
/** Beyond this a car is moved outright instead of being steered back. */
const CAR_SNAP = 5;
/** Share of a car's error fixed by each snapshot. All of it at once would overshoot, as several are always in flight. */
const CAR_GAIN = 0.25;
const MAX_AHEAD = 9;
/** Traffic that has not been mentioned for this many ticks has driven out of range. */
const FORGET = 100;

interface Moment { x: number; y: number; z: number; car: number; state: LocomotionState }

/** Plays ahead on this computer, then quietly corrects itself whenever the host disagrees. */
export class ClientRole implements Role {
  readonly kind = 'client' as const;
  rate = 1;
  roster: RosterEntry[] = [];
  /** False until the host's first full state arrives. */
  ready = false;
  lastHeard: number;
  /** Size of the latest correction in metres, for tests and the performance figures. */
  correction = 0;
  readonly playout = new PlayoutClock();
  pvp = true;
  pickups = 0;
  targets = 0;
  drops: CashDrop[] = [];
  scoreList: Score[] = [];
  jobs: Job[] = [];
  private readonly folk = new Map<number, Walker & { seen: number; ax: number; az: number; turn: number }>();
  private readonly carSeen = new Map<number, number>();
  private readonly fighters = new Map<number, CombatState>();
  private readonly effects: Effect[] = [];
  /** Effects waiting for the moment they belong to, since others are shown slightly in the past. */
  private later: { at: number; e: Effect }[] = [];
  private lastEffect = -1;
  private view = 0;
  private seq = 0;
  private newest = 0;
  private readonly inputs = new Map<number, InputFrame>();
  private readonly moments = new Map<number, Moment>();
  /** Where locally simulated cars were after each input. */
  private readonly carMoments = new Map<number, Map<number, CarState>>();
  private readonly playerTracks = new Map<number, Track<PlayerState>>();
  private readonly carTracks = new Map<number, Track<CarState>>();

  constructor(
    readonly world: World, public me: Player, private readonly name: string, readonly hostId: number, readonly epoch: number,
    private readonly send: Send, private readonly events: RoleEvents, private readonly now: () => number = () => performance.now(),
  ) {
    this.lastHeard = now();
    world.autopilot.clear();
  }

  /** Introduces this player. Call once the link to the host is open. */
  hello(): void {
    this.lastHeard = this.now();
    this.send(this.hostId, 'events', JSON.stringify({ t: 'hello', epoch: this.epoch, name: this.name }));
  }

  respawn(): boolean {
    if (!canReturn(this.me.combat)) return false;
    this.send(this.hostId, 'events', JSON.stringify({ t: 'respawn' }));
    return true;
  }

  setPassive(on: boolean): boolean {
    // The host decides. This only answers at once with what it is going to say.
    if (!askPassive({ ...this.me.combat }, on)) return false;
    this.send(this.hostId, 'events', JSON.stringify({ t: 'passive', on }));
    return true;
  }

  get time(): number {
    return this.newest + Math.min(60, Math.round((this.now() - this.lastHeard) * 0.06));
  }
  get walkers(): Iterable<Walker> { return this.folk.values(); }
  startJob(again: boolean): void {
    this.send(this.hostId, 'events', JSON.stringify({ t: 'job', do: again ? 'retry' : 'start' }));
  }
  quitJob(): void {
    this.send(this.hostId, 'events', JSON.stringify({ t: 'job', do: 'quit' }));
  }

  takeEffects(): Effect[] {
    return this.effects.splice(0);
  }

  /** What this player would need to become the host. */
  handover(): Handover {
    return { pvp: this.pvp, pickups: this.pickups, targets: this.targets, drops: this.drops, fighters: this.fighters, scores: this.scoreList, jobs: this.jobs, tick: this.time, folk: [...this.folk.values()].map(({ n, x, z, facing, speed, state }) => ({ n, x, z, facing, speed, state })) };
  }

  say(text: string): void {
    const clean = filterChat(text);
    if (clean) this.send(this.hostId, 'events', JSON.stringify({ t: 'chat', from: 0, text: clean }));
  }

  receive(from: number, data: string | ArrayBuffer): void {
    if (from !== this.hostId) return;
    if (typeof data === 'string') {
      const e = parseEvent(data);
      if (e?.t === 'chat') this.events.chat(e.from, e.text);
      if (e?.t === 'out') this.events.out(e.who, e.by, e.cause);
      if (e?.t === 'jobs') this.jobs = e.jobs;
      if (e?.t === 'result') this.events.result(e.result);
      if (e?.t === 'scores') this.scoreList = e.scores;
      if (e?.t === 'roster' && e.epoch === this.epoch) {
        this.roster = e.players;
        this.events.roster();
      }
      return;
    }
    const p = decodePacket(data);
    if (!p || p.type === 'input' || p.data.epoch !== (this.epoch & 255)) return;
    if (p.data.self && p.data.self.id !== this.me.id) return;
    this.lastHeard = this.now();
    this.apply(p.data, p.type === 'world');
  }

  tick(raw: InputFrame): void {
    const { world, me } = this;
    const input = roundInput(raw);
    const n = ++this.seq;
    this.inputs.set(n, input);
    this.inputs.delete(n - HISTORY);
    this.moments.delete(n - HISTORY);
    this.carMoments.delete(n - HISTORY);
    if (n % INPUT_EVERY === 0) {
      const frames: InputFrame[] = [];
      for (let i = Math.max(1, n - INPUT_REPEAT + 1); i <= n; i++) frames.push(this.inputs.get(i)!);
      this.send(this.hostId, 'state', encodeInput({ epoch: this.epoch, last: n, view: this.view, frames }));
    }
    this.showOthers();
    // Getting in and out waits for the host, so two people can never take the same car.
    const attack = this.ready ? world.control(me, holdStill(this.jobs, me.id, input), false) : null;
    if (attack) this.showOwn(attack, input, n);
    world.step();
    this.remember(n);
  }

  /** Shows this player's own attack at once. Whether it hit anyone is for the host to say. */
  private showOwn(a: Attack, input: InputFrame, n: number): void {
    const { me, world } = this, at = me.body.position;
    const base = { n: 0, by: me.id, target: 0, weapon: me.combat.weapon };
    if (a.kind !== 'shot') {
      if (a.kind === 'start') this.effects.push({ ...base, kind: 'strike', strike: STRIKE_NAMES.indexOf(a.strike), amount: 0, x: at.x, y: at.y + 1.2, z: at.z });
      return;
    }
    const from = world.muzzleLine(me, input.yaw), d = scatter(direction(input.yaw, input.pitch), a.cone, me.id, n);
    const far = world.physics.ray(from, d, GUNS[a.weapon].range, false, me.body.body);
    this.effects.push({ ...base, kind: 'shot', strike: 0, amount: Math.min(255, far), x: from.x + d.x * far, y: from.y + d.y * far, z: from.z + d.z * far });
  }

  private hear(s: Snapshot): void {
    for (const e of s.effects) {
      if (this.lastEffect >= 0 && ((e.n - this.lastEffect) & 0xffff) - 1 >= 32_767) continue;
      this.lastEffect = e.n;
      // Already shown when the button was pressed.
      if (e.by === this.me.id && (e.kind === 'shot' || e.kind === 'strike')) continue;
      if (e.by === this.me.id || e.target === this.me.id) this.effects.push(e);
      else this.later.push({ at: s.tick, e });
    }
  }

  private remember(n: number): void {
    const { me } = this;
    this.moments.set(n, { ...me.body.position, car: me.car, state: { ...me.body.state } });
    const cars = new Map<number, CarState>();
    this.world.cars.forEach((car, i) => { if (!car.remote && !car.body.isSleeping()) cars.set(i, car.read(i)); });
    this.carMoments.set(n, cars);
  }

  private apply(s: Snapshot, full: boolean): void {
    // Full states travel on the other channel and can be overtaken, so only the first one is applied as current.
    if (full) for (const f of s.fighters) this.fighters.set(f.id, f.combat);
    if (full && this.ready) return this.fillGaps(s);
    if (!full && (!this.ready || s.tick <= this.newest)) return;
    this.newest = s.tick;
    this.playout.arrived(s.tick, this.now());
    // Aim to keep one or two inputs waiting at the host: fewer risks a stall, more adds delay.
    this.rate = 1 + Math.max(-0.03, Math.min(0.03, (1.5 - s.slack) * 0.012));
    const drift = s.hours - this.world.hours;
    if (Math.abs(drift) > 0.05) this.world.hours = s.hours;

    if (this.pvp !== s.pvp) {
      this.pvp = s.pvp;
      this.events.roster();
    }
    this.pickups = s.pickups;
    this.targets = s.targets;
    this.drops = s.drops;
    this.hear(s);
    this.applyPlayers(s);
    const driven = new Set(s.players.map((p) => p.car));
    for (const c of s.cars) this.applyCar(c, s, full, driven.has(c.i));
    if (s.folk) this.applyFolk(s.folk, s.tick);
    this.world.cars.forEach((car, i) => {
      if (car.npc && s.tick - (this.carSeen.get(i) ?? 0) > FORGET) {
        car.vanish();
        this.carTracks.delete(i);
      }
      if (driven.has(i) || !car.remote || car.npc) return;
      // The driver got out, so this car belongs to the local simulation again.
      car.setRemote(false);
      const last = this.carTracks.get(i)?.latest;
      if (last) car.write(last);
      this.carTracks.delete(i);
    });
    if (s.self) this.applySelf(s.self, s.ack, full);
    this.ready = true;
  }

  private applyPlayers(s: Snapshot): void {
    const { world } = this;
    const present = new Set(s.players.map((p) => p.id));
    for (const id of world.players.keys()) {
      if (id === this.me.id || present.has(id)) continue;
      world.remove(id);
      this.playerTracks.delete(id);
    }
    for (const p of s.players) {
      let player = world.players.get(p.id);
      if (!player) player = world.add(p.id, true, { x: p.x, y: p.y, z: p.z, yaw: p.facing });
      player.remote = true;
      this.showFight(player, p);
      let track = this.playerTracks.get(p.id);
      if (!track) this.playerTracks.set(p.id, (track = new Track()));
      track.add(s.tick, p);
      if (player.car === p.car || p.car >= world.cars.length) continue;
      if (p.car >= 0) world.seat(player, p.car);
      else {
        world.place(player, { x: p.x, y: p.y, z: p.z, yaw: p.facing });
        track.clear();
        track.add(s.tick, p);
      }
    }
  }

  /** Copies what can be seen of someone else's fight. */
  private showFight(player: Player, p: PlayerState): void {
    const c = player.combat;
    Object.assign(c, { weapon: p.weapon, health: p.health, passive: p.passive, reload: p.reloading ? Math.max(1, c.reload) : 0, down: p.down ? 2 : 0, knockedOut: p.knockedOut ? 2 : 0, protection: p.protected ? 2 : 0 });
    player.pitch = p.pitch;
    player.aiming = p.aiming;
  }

  private applyCar(c: CarState, s: Snapshot, full: boolean, drivenByOther: boolean): void {
    const car = this.world.cars[c.i];
    if (!car) return;
    this.carSeen.set(c.i, s.tick);
    if (isGone(c.py)) {
      this.carTracks.delete(c.i);
      return car.write(c);
    }
    const arrived = car.gone;
    if (arrived) car.write(c);
    car.health = c.health;
    car.npc = c.npc;
    if (drivenByOther || c.npc) {
      let track = this.carTracks.get(c.i);
      if (!track) {
        this.carTracks.set(c.i, (track = new Track()));
        // Start from what is on screen, so the car does not jump back in time when someone gets in.
        if (!full && !arrived) track.add(s.tick - 6, car.read(c.i));
      }
      track.add(s.tick, c);
      car.setRemote(true);
      return;
    }
    if (car.remote) return;
    if (full) return car.write(c);
    this.correctCar(car, c, s.ack);
  }

  /** Compares the host's car with where ours was at the same input, and corrects the difference. */
  private correctCar(car: VehicleBody, c: CarState, ack: number): void {
    const then = this.carMoments.get(ack)?.get(c.i);
    const host = new Vector3(c.px, c.py, c.pz);
    if (!c.awake) {
      // At rest on the host: this is where it will stay.
      if (car.position.distanceTo(host) > CAR_ERROR && (then || car.body.isSleeping() || car.position.distanceTo(host) > CAR_SNAP)) car.write(c);
      return;
    }
    if (!then) {
      if (car.position.distanceTo(host) > CAR_SNAP || car.body.isSleeping()) car.write(c);
      return;
    }
    const move = host.sub(new Vector3(then.px, then.py, then.pz));
    if (c.i === this.me.car) this.correction = move.length();
    const turn = new Quaternion(c.x, c.y, c.z, c.w).normalize().multiply(new Quaternion(then.x, then.y, then.z, then.w).invert());
    if (turn.w < 0) turn.set(-turn.x, -turn.y, -turn.z, -turn.w);
    const angle = 2 * Math.acos(Math.min(1, turn.w));
    if (move.length() > CAR_SNAP || angle > 1.2) return car.write(c);
    const velocity = new Vector3(c.vx - then.vx, c.vy - then.vy, c.vz - then.vz), spin = new Vector3(c.wx - then.wx, c.wy - then.wy, c.wz - then.wz);
    if (move.length() < CAR_ERROR && angle < 0.02 && velocity.length() < 0.15) return;
    move.multiplyScalar(CAR_GAIN);
    turn.copy(new Quaternion().slerp(turn, CAR_GAIN));
    velocity.multiplyScalar(CAR_GAIN);
    spin.multiplyScalar(CAR_GAIN);
    car.nudge(move, turn, velocity, spin);
    // Later moments contain the same error, so correct them too.
    for (const [n, cars] of this.carMoments) {
      const m = cars.get(c.i);
      if (!m || n < ack) continue;
      const q = turn.clone().multiply(new Quaternion(m.x, m.y, m.z, m.w));
      Object.assign(m, { px: m.px + move.x, py: m.py + move.y, pz: m.pz + move.z, x: q.x, y: q.y, z: q.z, w: q.w, vx: m.vx + velocity.x, vy: m.vy + velocity.y, vz: m.vz + velocity.z, wx: m.wx + spin.x, wy: m.wy + spin.y, wz: m.wz + spin.z });
    }
  }

  private applySelf(s: NonNullable<Snapshot['self']>, ack: number, full: boolean): void {
    const { me, world } = this;
    if (s.car >= world.cars.length) return;
    // The host's word on health and ammunition is final. Then everything it has not seen yet is played again on top.
    Object.assign(me.combat, createCombat(), s.combat);
    const inputs: InputFrame[] = [], numbers: number[] = [];
    for (let n = ack + 1; !full && n <= this.seq; n++) {
      const raw = this.inputs.get(n);
      if (!raw) continue;
      const input = limitInput(me.combat, raw);
      stepCombat(me.combat, input, s.car >= 0);
      inputs.push(input);
      numbers.push(n);
    }
    if (s.car >= 0) {
      if (me.car !== s.car) world.seat(me, s.car);
      return;
    }
    const wasDriving = me.car >= 0;
    if (wasDriving) world.place(me, { x: s.x, y: s.y, z: s.z, yaw: s.facing });
    const then = this.moments.get(ack);
    const error = then && then.car < 0 ? Math.hypot(then.x - s.x, then.y - s.y, then.z - s.z) : Infinity;
    this.correction = Number.isFinite(error) ? error : 0;
    if (!full && !wasDriving && error < FOOT_ERROR && Math.hypot(then!.state.vx - s.vx, then!.state.vz - s.vz) < 0.1) return;
    const { vx, vy, vz, facing, grounded, sinceGrounded, jumpQueued, jumpHeld } = s;
    me.body.rewind(s, { vx, vy, vz, facing, grounded, sinceGrounded, jumpQueued, jumpHeld }, inputs, (i) => {
      this.moments.set(numbers[i]!, { ...me.body.position, car: -1, state: { ...me.body.state } });
    });
  }

  /** Uses a full state to correct distant parked cars only. Everything near is covered by snapshots. */
  private fillGaps(s: Snapshot): void {
    for (const c of s.cars) {
      const car = this.world.cars[c.i];
      if (car && isGone(c.py) && !car.gone) car.write(c);
      else if (car && !car.gone && !car.remote && !c.awake && car.body.isSleeping() && Math.hypot(car.position.x - c.px, car.position.z - c.pz) > 0.5) car.write(c);
    }
  }

  private applyFolk(list: Folk[], tick: number): void {
    for (const f of list) {
      const known = this.folk.get(f.n);
      if (known && Math.hypot(known.x - f.x, known.z - f.z) < 6) Object.assign(known, { ax: f.x, az: f.z, turn: f.facing, speed: f.speed, state: f.state, seen: tick });
      else this.folk.set(f.n, { ...f, y: footing(f.x, f.z), ax: f.x, az: f.z, turn: f.facing, seen: tick });
    }
    for (const [n, f] of this.folk) if (f.seen !== tick) this.folk.delete(n);
  }

  /** Walks everyone on between updates, easing towards where the host last saw them. */
  private strollOthers(): void {
    for (const f of this.folk.values()) {
      const go = f.state === 'down' ? 0 : f.speed * TICK_DT;
      f.ax += Math.sin(f.turn) * go;
      f.az += Math.cos(f.turn) * go;
      f.x += (f.ax - f.x) * 0.15;
      f.z += (f.az - f.z) * 0.15;
      f.facing += wrapAngle(f.turn - f.facing) * 0.2;
      f.y = footing(f.x, f.z);
    }
  }

  /** Places everyone else where they were a moment ago, between two known states. */
  private showOthers(): void {
    this.strollOthers();
    const tick = (this.view = this.playout.advance(this.now()));
    this.later = this.later.filter((l) => {
      if (l.at > tick) return true;
      this.effects.push(l.e);
      return false;
    });
    for (const [i, track] of this.carTracks) {
      const s = track.around(tick), car = this.world.cars[i];
      if (!s || !car?.remote) continue;
      const { a, b, t } = s, ahead = Math.min(s.ahead, MAX_AHEAD) * TICK_DT;
      const v = new Vector3(a.vx, a.vy, a.vz).lerp(new Vector3(b.vx, b.vy, b.vz), t);
      const at = new Vector3(a.px, a.py, a.pz).lerp(new Vector3(b.px, b.py, b.pz), t).addScaledVector(v, ahead);
      const q = new Quaternion(a.x, a.y, a.z, a.w).slerp(new Quaternion(b.x, b.y, b.z, b.w), t).normalize();
      car.follow(at, q, v, a.steer + (b.steer - a.steer) * t, b.braking);
    }
    for (const [id, track] of this.playerTracks) {
      const p = this.world.players.get(id), s = track.around(tick);
      if (!s || !p || p.car >= 0) continue;
      const { a, b, t } = s, ahead = Math.min(s.ahead, MAX_AHEAD) * TICK_DT;
      const mix = (k: 'x' | 'y' | 'z' | 'vx' | 'vy' | 'vz'): number => a[k] + (b[k] - a[k]) * t;
      const state = { vx: mix('vx'), vy: mix('vy'), vz: mix('vz'), grounded: b.grounded, facing: wrapAngle(a.facing + wrapAngle(b.facing - a.facing) * t) };
      p.body.follow({ x: mix('x') + state.vx * ahead, y: mix('y') + (b.grounded ? 0 : state.vy * ahead), z: mix('z') + state.vz * ahead }, state);
    }
  }
}
