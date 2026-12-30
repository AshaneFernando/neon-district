import { cleanName, isRival, parseEvent, type Cause, type GameEvent, type InputFrame, type JobResult, type RosterEntry } from '@calder/shared';
import type { Player, World } from '../sim/world.ts';
import { api, ApiError } from './api.ts';
import { ClientRole } from './client.ts';
import { HostRole } from './host.ts';
import type { LinkConditions } from './link.ts';
import type { Bustle, Role } from './role.ts';
import { RoomConnection } from './room.ts';

/** With an open link but no news for this long, the host is treated as frozen. */
const SILENT_MS = 4000;
const REMEMBERED_LINES = 60;

const EXPLAIN: Record<string, string> = {
  offline: 'The game server could not be reached. Check your connection and try again.',
  'no-server': 'Multiplayer is not switched on for this copy of the game yet. You can still play solo.',
  version: 'This page is out of date. Reload it and try again.',
  'slow-down': 'Too many rooms were created in a short time. Wait a minute and try again.',
};

function requireConnections(): void {
  if (typeof RTCPeerConnection === 'undefined') throw new Error('This browser cannot connect to other players. You can still play solo, or use an up-to-date Chrome, Edge, Firefox or Safari.');
}

export interface ChatLine { from: number; name: string; text: string }
export type VoiceNews = Extract<GameEvent, { t: 'voice' }>;
export interface OnlineEvents {
  /** A player's voice settings changed, or they left (null). */
  voice: (from: number, news: VoiceNews | null) => void;
  /** Something shown in the room list changed. */
  changed: () => void;
  chat: (line: ChatLine) => void;
  /** Someone was knocked out. */
  out: (who: number, by: number, cause: Cause) => void;
  /** Someone's job ended. */
  result: (r: JobResult) => void;
  notice: (text: string) => void;
  /** Back to solo play, not by choice. */
  ended: (reason: string) => void;
}

/** Runs the right role for the moment: solo, host of a room, or client. Hands over smoothly between them. */
export class Online {
  role: Role;
  room: RoomConnection | null = null;
  readonly blocked = new Set<number>();
  readonly lines: ChatLine[] = [];
  readonly pings = new Map<number, number>();
  private readonly names = new Map<number, string>();
  private name = 'Courier';
  private pingAt = 0;
  private busy = false;
  /** Whether players can hurt each other in the next room created here. */
  private wantPvp = true;

  constructor(readonly world: World, me: Player, private readonly events: OnlineEvents, private readonly bad: LinkConditions | null, private fit: number, private bustle: Bustle) {
    this.role = this.solo(me);
  }

  get me(): Player {
    return this.role.me;
  }
  get roster(): RosterEntry[] {
    return this.room ? this.role.roster : [];
  }

  private solo(me: Player): HostRole {
    return new HostRole(this.world, me, this.name, 0, () => undefined, { chat: () => undefined, roster: () => undefined, out: this.events.out, result: this.events.result }, undefined, undefined, this.bustle);
  }

  async create(name: string, pvp = true): Promise<void> {
    requireConnections();
    this.wantPvp = pvp;
    try {
      await this.join(await api.createRoom(), name);
    } catch (error) {
      if (error instanceof ApiError) throw new Error(EXPLAIN[error.code] ?? 'The game server had a problem. Try again in a moment.', { cause: error });
      throw error;
    }
  }

  async join(code: string, name: string): Promise<void> {
    if (this.busy || this.room) return;
    requireConnections();
    this.busy = true;
    this.name = cleanName(name);
    try {
      let assigned: { id: number; epoch: number } | null = null;
      const room = await RoomConnection.join(code, this.name, {
        host: (id, epoch) => {
          if (this.room) this.takeRole(id, epoch);
          else assigned = { id, epoch };
        },
        open: (id) => {
          if (this.role instanceof ClientRole && id === this.role.hostId) this.role.hello();
        },
        message: (from, data) => {
          // Voice settings go straight between players, so they reach everyone whoever is hosting.
          const event = typeof data === 'string' ? parseEvent(data) : null;
          if (event?.t === 'voice') this.events.voice(from, event);
          else if (this.room) this.role.receive(from, data);
        },
        left: (id) => this.left(id),
        status: (text) => this.events.notice(text),
        ended: (reason) => {
          this.finish();
          this.events.ended(reason);
        },
      }, this.bad);
      this.room = room;
      room.setFit(this.fit);
      const { id, epoch } = assigned!;
      this.takeRole(id, epoch);
    } finally {
      this.busy = false;
    }
  }

  private takeRole(host: number, epoch: number): void {
    const room = this.room!, id = room.session!.id;
    let { me } = this.role;
    if (me.id !== id) {
      this.clearOthers();
      me = this.world.renumber(me.id, id);
    }
    const before = this.role.kind;
    const inRoom = this.role.roster.length > 1;
    const events = { chat: (from: number, text: string) => this.heard(from, text), roster: () => this.rosterChanged(), out: this.events.out, result: this.events.result };
    if (host === id) {
      const old = this.role instanceof ClientRole ? this.role.handover() : undefined;
      const role = new HostRole(this.world, me, this.name, epoch, room.send, events, undefined, old, this.bustle);
      this.role = role;
      if (!old) role.setPvp(this.wantPvp);
      for (const p of [...this.world.players.keys()]) if (p !== id && !room.peers.has(p)) role.removeGuest(p);
      if (before === 'client') this.events.notice('You are now the host.');
    } else {
      const role = new ClientRole(this.world, me, this.name, host, epoch, room.send, events);
      role.roster = this.role.roster;
      this.role = role;
      if (room.links.get(host)?.open) role.hello();
      if (inRoom) this.events.notice(`${this.names.get(host) ?? 'Another player'} is now the host.`);
    }
    this.names.set(id, this.name);
    this.events.changed();
  }

  private left(id: number): void {
    if (this.role instanceof HostRole) this.role.removeGuest(id);
    this.pings.delete(id);
    this.blocked.delete(id);
    this.events.voice(id, null);
  }

  private rosterChanged(): void {
    const now = new Set(this.role.roster.map((r) => r.id));
    for (const r of this.role.roster) {
      if (!this.names.has(r.id)) this.events.notice(`${r.name} joined.`);
      this.names.set(r.id, r.name);
    }
    for (const [id, name] of this.names) {
      if (now.has(id) || this.room?.peers.has(id)) continue;
      this.names.delete(id);
      this.events.notice(`${name} left.`);
    }
    this.events.changed();
  }

  private heard(from: number, text: string): void {
    if (this.blocked.has(from)) return;
    const line = { from, name: this.names.get(from) ?? 'Courier', text };
    this.lines.push(line);
    if (this.lines.length > REMEMBERED_LINES) this.lines.shift();
    this.events.chat(line);
  }

  block(id: number, on: boolean): void {
    if (on) this.blocked.add(id);
    else this.blocked.delete(id);
    this.events.changed();
  }

  nameOf(id: number): string {
    if (isRival(id)) return 'Rival';
    return id === this.me.id && !this.room ? 'You' : this.names.get(id) ?? 'Courier';
  }

  setBustle(b: Bustle): void {
    this.bustle = b;
    if (this.role instanceof HostRole) this.role.setBustle(b);
  }

  setFit(score: number): void {
    this.fit = score;
    this.room?.setFit(score);
  }

  leave(): void {
    this.room?.leave();
    this.finish();
  }

  private finish(): void {
    this.room = null;
    this.names.clear();
    this.pings.clear();
    this.blocked.clear();
    this.lines.length = 0;
    this.clearOthers();
    this.role = this.solo(this.role.me);
    this.events.changed();
  }

  private clearOthers(): void {
    for (const id of [...this.world.players.keys()]) if (id !== this.role.me.id) this.world.remove(id);
  }

  tick(input: InputFrame): void {
    this.role.tick(input);
    const { role, room } = this;
    if (!room) return;
    const now = performance.now();
    if (role instanceof ClientRole && role.ready && room.links.get(role.hostId)?.open && now - role.lastHeard > SILENT_MS) {
      role.lastHeard = now;
      room.hostLost();
    }
    if (now - this.pingAt < 2000) return;
    this.pingAt = now;
    for (const [id, link] of room.links) void link.route().then((r) => { if (r) this.pings.set(id, r.ms); }).catch(() => undefined);
  }
}
