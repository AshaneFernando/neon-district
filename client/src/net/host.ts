import {
  cleanName, decodePacket, encodeSnapshot, filterChat, InputQueue, MAX_PLAYERS, PACKET, parseEvent, roundInput, sanitizeInput, SNAPSHOT_EVERY, TokenBucket,
  type CarState, type InputFrame, type RosterEntry, type Snapshot,
} from '@calder/shared';
import type { Player, World } from '../sim/world.ts';
import { playerState, type Role, type RoleEvents, type Send } from './role.ts';

const RECOVERY_EVERY = 120;
/** Parked cars repeated in each snapshot, so a lost packet is always made good within a few seconds. */
const REFRESH = 2;
/** A car keeps being sent this many ticks after it stops. */
const LINGER = 60;
const FAR = 250;

interface Guest {
  player: Player;
  queue: InputQueue;
  chat: TokenBucket;
  respawns: TokenBucket;
  /** Malformed packets are tolerated in small numbers, since a new version of the game could send something unknown. */
  packets: TokenBucket;
  refresh: number;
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

  constructor(
    readonly world: World, public me: Player, name: string, readonly epoch: number, private readonly send: Send,
    private readonly events: RoleEvents, private readonly now: () => number = () => performance.now(),
  ) {
    this.roster = [{ id: me.id, name }];
    this.movedAt = world.cars.map(() => -1e9);
    // Take over anything that was only being followed.
    for (const car of world.cars) car.setRemote(false);
    for (const p of world.players.values()) p.remote = false;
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
    this.guests.set(id, { player, queue: new InputQueue(), chat: new TokenBucket(5, 0.7), respawns: new TokenBucket(2, 0.2), packets: new TokenBucket(150, 70), refresh: 0 });
    this.roster = [...this.roster.filter((r) => r.id !== id), { id, name }];
    this.send(id, 'events', this.worldState(id));
    this.shareRoster();
  }

  removeGuest(id: number): void {
    this.world.remove(id);
    if (!this.guests.delete(id) && !this.roster.some((r) => r.id === id)) return;
    this.roster = this.roster.filter((r) => r.id !== id);
    this.shareRoster();
  }

  private shareRoster(): void {
    const message = JSON.stringify({ t: 'roster', epoch: this.epoch, players: this.roster });
    for (const id of this.guests.keys()) this.send(id, 'events', message);
    this.events.roster();
  }

  receive(from: number, data: string | ArrayBuffer): void {
    if (typeof data === 'string') return this.receiveEvent(from, data);
    const guest = this.guests.get(from);
    if (!guest || !guest.packets.take(this.now())) return;
    const p = decodePacket(data);
    if (p?.type === 'input' && p.data.epoch === (this.epoch & 255)) guest.queue.push(p.data.last, p.data.frames);
  }

  private receiveEvent(from: number, raw: string): void {
    const e = parseEvent(raw);
    if (e?.t === 'hello' && e.epoch === this.epoch) this.admit(from, cleanName(e.name));
    const guest = this.guests.get(from);
    // The sender comes from the connection, never from the message.
    if (e?.t === 'respawn' && guest?.respawns.take(this.now())) this.world.place(guest.player, this.world.freeSpawn(this.world.city.spawns[0]!));
    if (e?.t === 'chat' && guest?.chat.take(this.now())) this.relay(from, e.text);
  }

  respawn(): void {
    this.world.place(this.me, this.world.freeSpawn(this.world.city.spawns[0]!));
  }

  say(text: string): void {
    const clean = filterChat(text);
    if (clean) this.relay(this.me.id, clean);
  }

  private relay(from: number, text: string): void {
    const message = JSON.stringify({ t: 'chat', from, text });
    for (const id of this.guests.keys()) this.send(id, 'events', message);
    this.events.chat(from, text);
  }

  tick(raw: InputFrame): void {
    this.world.control(this.me, this.guests.size ? roundInput(raw) : sanitizeInput(raw));
    this.applyGuests();
    this.world.step();
    this.publish();
  }

  /** Runs only the hosting work, for a test where the solo game already moves the world. */
  serve(): void {
    this.applyGuests();
    this.publish();
  }

  private applyGuests(): void {
    for (const g of this.guests.values()) {
      const next = g.queue.next();
      // On foot a late player waits, and nothing is lost. A car cannot wait, so it rolls on with the last input.
      this.world.control(g.player, next.waiting && g.player.car < 0 ? null : next.frame);
    }
  }

  private publish(): void {
    this.ticks++;
    if (this.guests.size === 0) return;
    this.world.cars.forEach((car, i) => { if (!car.body.isSleeping()) this.movedAt[i] = this.ticks; });
    if (this.ticks % SNAPSHOT_EVERY === 0) for (const [id, g] of this.guests) this.sendSnapshot(id, g);
    if (this.ticks % RECOVERY_EVERY === 0) for (const id of this.guests.keys()) this.send(id, 'events', this.worldState(id));
  }

  private snapshotFor(id: number, cars: CarState[]): Snapshot {
    const g = this.guests.get(id)!;
    const s = g.player.body.state;
    return {
      epoch: this.epoch, tick: this.ticks, ack: g.queue.ack, slack: g.queue.slack, hours: this.world.hours,
      self: { ...playerState(this.world, g.player), sinceGrounded: s.sinceGrounded, jumpQueued: s.jumpQueued, jumpHeld: s.jumpHeld },
      players: [...this.world.players.values()].filter((p) => p.id !== id).map((p) => playerState(this.world, p)), cars,
    };
  }

  /** Every car and player at once: sent on joining, and every two seconds so anyone can take over as host. */
  private worldState(id: number): ArrayBuffer {
    return encodeSnapshot(this.snapshotFor(id, this.world.cars.map((c, i) => c.read(i))), 16_000, PACKET.world);
  }

  private sendSnapshot(id: number, g: Guest): void {
    const { cars } = this.world;
    const at = cars[g.player.car]?.position ?? g.player.body.position;
    const driven = new Set([...this.world.players.values()].map((p) => p.car));
    const list: { i: number; order: number }[] = [];
    cars.forEach((car, i) => {
      if (this.ticks - this.movedAt[i]! > LINGER) return;
      const distance = Math.hypot(car.position.x - at.x, car.position.z - at.z);
      if (distance > FAR && (this.ticks / SNAPSHOT_EVERY + i) % 4 !== 0) return;
      list.push({ i, order: i === g.player.car ? -2 : driven.has(i) ? -1 : distance });
    });
    list.sort((a, b) => a.order - b.order);
    const indexes = list.map((l) => l.i);
    for (let n = 0; n < REFRESH; n++) {
      g.refresh = (g.refresh + 1) % cars.length;
      if (!indexes.includes(g.refresh)) indexes.push(g.refresh);
    }
    const packet = encodeSnapshot(this.snapshotFor(id, indexes.map((i) => cars[i]!.read(i))));
    this.sent += packet.byteLength;
    this.send(id, 'state', packet);
  }
}
