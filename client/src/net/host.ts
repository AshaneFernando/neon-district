import {
  askPassive, cleanName, isRival, decodePacket, encodeSnapshot, filterChat, InputQueue, MAX_PLAYERS, PACKET, parseEvent, roundInput, sanitizeInput, SNAPSHOT_EVERY, TokenBucket,
  type Attack, type CarState, type CashDrop, type Effect, type Folk, type InputFrame, type Job, type JobResult, type RosterEntry, type Score, type Snapshot,
} from '@calder/shared';
import { CombatHost, type Handover } from '../sim/combat.ts';
import { holdStill, Jobs } from '../sim/jobs.ts';
import { People } from '../sim/people.ts';
import { Rivals } from '../sim/rivals.ts';
import { Traffic } from '../sim/traffic.ts';
import type { Player, World } from '../sim/world.ts';
import { canReturn, playerState, type Bustle, type Role, type Walker, type RoleEvents, type Send } from './role.ts';

const RECOVERY_EVERY = 120;
/** Parked cars repeated in each snapshot, so a lost packet is always made good within a few seconds. */
const REFRESH = 2;
/** A car keeps being sent this many ticks after it stops. */
const LINGER = 60;
const FAR = 250;
/** Traffic is sent in every snapshot when close, less often further off, and not at all beyond this. */
const TRAFFIC_CLOSE = 60, TRAFFIC_FAR = 200;
const FOLK_EVERY = 3, FOLK_FAR = 110;
/** A beaten rival lies there for a moment, then leaves. */
const RIVAL_LEAVES = 150;

interface Guest {
  player: Player;
  queue: InputQueue;
  chat: TokenBucket;
  respawns: TokenBucket;
  /** Malformed packets are tolerated in small numbers, since a new version of the game could send something unknown. */
  packets: TokenBucket;
  refresh: number;
  /** Requests about jobs. */
  asks: TokenBucket;
}

/** Owns the true state of the world. Everyone else sends button presses and receives results. */
export class HostRole implements Role {
  readonly kind = 'host' as const;
  readonly rate = 1;
  roster: RosterEntry[];
  ticks = 0;
  /** Snapshot bytes sent, for the performance figures. */
  sent = 0;
  private readonly guests = new Map<number, Guest>();
  private readonly movedAt: number[];
  private readonly combat: CombatHost;
  private readonly effects: Effect[] = [];
  private myInputs = 0;
  private sharedScores = '';
  private readonly people: People;
  private readonly traffic: Traffic;
  private readonly rivals: Rivals;
  private readonly work: Jobs;
  private readonly wasGone: boolean[];
  /** People simulated by the solo game while the hosting test runs. */
  private borrowed: Iterable<Walker> | null = null;

  constructor(
    readonly world: World, public me: Player, name: string, readonly epoch: number, private readonly send: Send,
    private readonly events: RoleEvents, private readonly now: () => number = () => performance.now(), from?: Handover, bustle: Bustle = { cars: 0, people: 0 },
  ) {
    this.roster = [{ id: me.id, name }];
    this.movedAt = world.cars.map(() => -1e9);
    // Take over anything that was only being followed.
    world.autopilot.clear();
    for (const car of world.cars) car.setRemote(false);
    this.wasGone = world.cars.map((c) => c.gone);
    this.rivals = new Rivals(world);
    this.rivals.clear();
    for (const p of world.players.values()) {
      p.remote = false;
      const known = from?.fighters.get(p.id);
      if (!known || p === me) continue;
      // The full state can be two seconds old. What was last seen on screen is newer.
      const { health, weapon, passive, knockedOut } = p.combat;
      Object.assign(p.combat, known, { health, weapon, passive, knockedOut: knockedOut && Math.max(2, known.knockedOut) });
    }
    this.combat = new CombatHost(world, (who, by, cause) => {
      this.broadcast({ t: 'out', who, by, cause });
      this.events.out(who, by, cause);
      this.shareScores();
    }, (e) => this.effects.push(e), from);
    this.people = new People(world, from?.folk);
    this.traffic = new Traffic(world, () => [...this.people.list.values()], (at) => this.people.add(at, at), (car) => this.combat.honk(car));
    this.work = new Jobs(world, this.traffic, this.rivals, (r) => this.finished(r), from);
    this.combat.crowd = this.people;
    this.combat.onDanger = (at) => {
      this.people.alarm(at);
      this.traffic.alarm(at);
    };
    this.people.onFall = (p) => this.combat.tumble(p, 0);
    this.setBustle(bustle);
  }

  get pvp(): boolean { return this.combat.pvp; }
  get pickups(): number { return this.combat.pickups; }
  get targets(): number { return this.combat.targets; }
  get drops(): CashDrop[] { return this.combat.drops; }
  get scoreList(): Score[] { return this.roster.map((r) => this.combat.score(r.id)); }
  takeEffects(): Effect[] { return this.effects.splice(0); }

  get jobs(): readonly Job[] { return this.work.list; }
  get time(): number { return this.ticks; }
  get walkers(): Iterable<Walker> { return this.borrowed ?? this.people.list.values(); }

  /** How many cars and people the city may have at once. */
  setBustle({ cars, people }: Bustle): void {
    this.traffic.limit = cars;
    this.people.limit = people;
    this.rivals.enabled = cars > 0;
  }

  startJob(again: boolean): void {
    this.work.start(this.me, this.ticks, again);
  }
  quitJob(): void {
    this.work.quit(this.me.id, 'quit', this.ticks);
  }
  private finished(result: JobResult): void {
    this.broadcast({ t: 'result', result });
    this.events.result(result);
  }
  private jobNews(): object {
    return { t: 'jobs', tick: this.ticks, jobs: this.work.list };
  }

  setPvp(on: boolean): void {
    this.combat.pvp = on;
    this.events.roster();
  }

  private broadcast(message: object): void {
    const text = JSON.stringify(message);
    for (const id of this.guests.keys()) this.send(id, 'events', text);
  }

  private shareScores(): void {
    const scores = this.scoreList, text = JSON.stringify(scores);
    if (text === this.sharedScores) return;
    this.sharedScores = text;
    this.broadcast({ t: 'scores', scores });
  }

  get guestCount(): number {
    return this.guests.size;
  }

  /** Brings a connected player into the world, keeping their place if the world already has them. */
  private admit(id: number, name: string): void {
    const known = this.guests.get(id);
    if (known) {
      // Their link was rebuilt, so they may have missed the first full state.
      if (known.respawns.take(this.now())) this.send(id, 'events', this.worldState(id));
      return;
    }
    if (this.roster.length >= MAX_PLAYERS) return;
    const player = this.world.players.get(id) ?? this.world.add(id, false);
    player.remote = false;
    this.guests.set(id, { player, queue: new InputQueue(), chat: new TokenBucket(5, 0.7), respawns: new TokenBucket(2, 0.2), packets: new TokenBucket(150, 70), refresh: 0, asks: new TokenBucket(4, 1) });
    this.roster = [...this.roster.filter((r) => r.id !== id), { id, name }];
    this.send(id, 'events', this.worldState(id));
    this.send(id, 'events', JSON.stringify(this.jobNews()));
    this.shareRoster();
    this.sharedScores = '';
  }

  removeGuest(id: number): void {
    this.world.remove(id);
    this.combat.forget(id);
    if (!this.guests.delete(id) && !this.roster.some((r) => r.id === id)) return;
    this.roster = this.roster.filter((r) => r.id !== id);
    this.shareRoster();
  }

  private shareRoster(): void {
    this.broadcast({ t: 'roster', epoch: this.epoch, players: this.roster });
    this.events.roster();
  }

  receive(from: number, data: string | ArrayBuffer): void {
    if (typeof data === 'string') return this.receiveEvent(from, data);
    const guest = this.guests.get(from);
    if (!guest || !guest.packets.take(this.now())) return;
    const p = decodePacket(data);
    if (p?.type === 'input' && p.data.epoch === (this.epoch & 255)) guest.queue.push(p.data.last, p.data.frames, p.data.view);
  }

  private receiveEvent(from: number, raw: string): void {
    const e = parseEvent(raw);
    if (e?.t === 'hello' && e.epoch === this.epoch) this.admit(from, cleanName(e.name));
    const guest = this.guests.get(from);
    // The sender comes from the connection, never from the message.
    if (e?.t === 'respawn' && guest?.respawns.take(this.now())) this.toStart(guest.player);
    if (e?.t === 'job' && guest?.asks.take(this.now())) {
      if (e.do === 'quit') this.work.quit(from, 'quit', this.ticks);
      else this.work.start(guest.player, this.ticks, e.do === 'retry');
    }
    if (e?.t === 'passive' && guest) askPassive(guest.player.combat, e.on);
    if (e?.t === 'chat' && guest?.chat.take(this.now())) this.relay(from, e.text);
  }

  private toStart(p: Player): boolean {
    if (!canReturn(p.combat)) return false;
    this.world.place(p, this.world.freeSpawn(this.world.city.spawns[0]!));
    return true;
  }

  respawn(): boolean {
    return this.toStart(this.me);
  }

  setPassive(on: boolean): boolean {
    return askPassive(this.me.combat, on);
  }

  say(text: string): void {
    const clean = filterChat(text);
    if (clean) this.relay(this.me.id, clean);
  }

  private relay(from: number, text: string): void {
    this.broadcast({ t: 'chat', from, text });
    this.events.chat(from, text);
  }

  tick(raw: InputFrame): void {
    const input = this.guests.size ? roundInput(raw) : sanitizeInput(raw);
    this.myInputs++;
    const real = this.world.people;
    this.traffic.update(this.ticks, real);
    this.people.update(this.ticks, real);
    const mine = this.world.control(this.me, holdStill(this.jobs, this.me.id, input));
    if (mine) this.combat.attack(this.me, mine, input, this.ticks, this.myInputs);
    this.applyGuests((g, attack, frame, view) => this.combat.attack(g.player, attack, frame, view, g.queue.ack));
    for (const { player, input: act } of this.rivals.think(this.ticks, real)) {
      const attack = this.world.control(player, act, false);
      if (attack) this.combat.attack(player, attack, act, this.ticks, this.ticks);
    }
    this.world.step();
    this.combat.after(this.ticks + 1);
    for (const p of [...this.world.players.values()]) if (isRival(p.id) && p.combat.knockedOut > 0 && p.combat.knockedOut < RIVAL_LEAVES) this.rivals.remove(p.id);
    this.work.update(this.ticks + 1);
    this.publish();
  }

  /** Runs only the hosting work, for a test where the solo game already moves the world. */
  serve(walkers: Iterable<Walker>): void {
    this.borrowed = walkers;
    this.applyGuests();
    this.publish();
  }

  private applyGuests(act?: (g: Guest, attack: Attack, frame: InputFrame, view: number) => void): void {
    for (const g of this.guests.values()) {
      const next = g.queue.next();
      // On foot a late player waits, and nothing is lost. A car cannot wait, so it rolls on with the last input.
      const attack = this.world.control(g.player, next.waiting && g.player.car < 0 ? null : holdStill(this.jobs, g.player.id, next.frame));
      if (attack) act?.(g, attack, next.frame, next.view);
    }
  }

  private publish(): void {
    this.ticks++;
    const news = this.work.changed;
    this.work.changed = false;
    if (this.guests.size === 0) return;
    this.world.cars.forEach((car, i) => {
      if (car.gone ? !this.wasGone[i] : car.npc || !car.body.isSleeping()) this.movedAt[i] = this.ticks;
      this.wasGone[i] = car.gone;
    });
    if (news || this.ticks % RECOVERY_EVERY === 0) this.broadcast(this.jobNews());
    if (this.ticks % SNAPSHOT_EVERY === 0) for (const [id, g] of this.guests) this.sendSnapshot(id, g);
    if (this.ticks % RECOVERY_EVERY === 0) this.shareScores();
    if (this.ticks % RECOVERY_EVERY === 0) for (const id of this.guests.keys()) this.send(id, 'events', this.worldState(id));
  }

  private snapshotFor(id: number, cars: CarState[], full: boolean, folk: Folk[] | null): Snapshot {
    const g = this.guests.get(id)!;
    const s = g.player.body.state;
    return {
      epoch: this.epoch, tick: this.ticks, ack: g.queue.ack, slack: g.queue.slack, hours: this.world.hours,
      self: { ...playerState(this.world, g.player), sinceGrounded: s.sinceGrounded, jumpQueued: s.jumpQueued, jumpHeld: s.jumpHeld, combat: g.player.combat },
      pvp: this.pvp, pickups: this.pickups, targets: this.targets, drops: this.drops, effects: full ? [] : this.combat.current,
      fighters: full ? [...this.world.players.values()].map((p) => ({ id: p.id, combat: p.combat })) : [],
      players: [...this.world.players.values()].filter((p) => p.id !== id).map((p) => playerState(this.world, p)), folk, cars,
    };
  }

  /** Every car and player at once: sent on joining, and every two seconds so anyone can take over as host. */
  private worldState(id: number): ArrayBuffer {
    return encodeSnapshot(this.snapshotFor(id, this.world.cars.map((c, i) => c.read(i)), true, [...this.walkers]), 16_000, PACKET.world);
  }

  private sendSnapshot(id: number, g: Guest): void {
    const { cars } = this.world;
    const at = cars[g.player.car]?.position ?? g.player.body.position;
    const driven = new Set([...this.world.players.values()].map((p) => p.car));
    const list: { i: number; order: number }[] = [];
    cars.forEach((car, i) => {
      if (this.ticks - this.movedAt[i]! > LINGER) return;
      const distance = Math.hypot(car.position.x - at.x, car.position.z - at.z);
      const turn = this.ticks / SNAPSHOT_EVERY + i;
      if (distance > FAR && turn % 4 !== 0) return;
      if (car.npc && distance > TRAFFIC_CLOSE && (distance > TRAFFIC_FAR || turn % 3 !== 0)) return;
      list.push({ i, order: i === g.player.car ? -2 : driven.has(i) ? -1 : distance });
    });
    list.sort((a, b) => a.order - b.order);
    const indexes = list.map((l) => l.i);
    for (let n = 0; n < REFRESH; n++) {
      g.refresh = (g.refresh + 1) % cars.length;
      if (!indexes.includes(g.refresh)) indexes.push(g.refresh);
    }
    const folk = (this.ticks / SNAPSHOT_EVERY + id) % FOLK_EVERY === 0 ? [...this.walkers].filter((p) => Math.hypot(p.x - at.x, p.z - at.z) < FOLK_FAR) : null;
    const packet = encodeSnapshot(this.snapshotFor(id, indexes.map((i) => cars[i]!.read(i)), false, folk));
    this.sent += packet.byteLength;
    this.send(id, 'state', packet);
  }
}
