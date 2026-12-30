import { DurableObject } from 'cloudflare:workers';
import { cleanName, CLOSE, MAX_PLAYERS, parseToServer, TokenBucket, type RosterEntry, type ToClient } from '@calder/shared';
import type { Env } from './env.ts';

/** How long a dropped player keeps their place, and how long the room waits for a dropped host. */
export const REJOIN_MS = 60_000;
export const HOST_GRACE_MS = 4_000;
/** An empty room is deleted after this long. */
const EMPTY_MS = 120_000;
const TURN_PER_HOUR = 12;

interface Member extends RosterEntry {
  token: string;
  fit: number;
  /** When their connection dropped, or null while connected. */
  goneAt: number | null;
  turn: number[];
}
interface State {
  version: number;
  host: number;
  epoch: number;
  nextId: number;
  members: Member[];
  /** Kept after someone leaves, so they can still be reported. */
  past: RosterEntry[];
  /** Players who say they lost the current host. */
  lost: number[];
}

const secret = (): string => [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, '0')).join('');
/** Compares without revealing how many characters matched. */
function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** One room: who is in it, who hosts, and passing connection details between players. Game traffic never comes here. */
export class Room extends DurableObject<Env> {
  private state: State | null = null;
  private readonly buckets = new Map<WebSocket, TokenBucket>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    void ctx.blockConcurrencyWhile(async () => {
      this.state = (await ctx.storage.get<State>('state')) ?? null;
    });
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  /** Claims this room code. Returns false when it is already in use. */
  async create(version: number): Promise<boolean> {
    if (this.state) return false;
    this.state = { version, host: 0, epoch: 0, nextId: 1, members: [], past: [], lost: [] };
    await this.save();
    await this.ctx.storage.setAlarm(Date.now() + EMPTY_MS);
    return true;
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const { 0: client, 1: server } = new WebSocketPair();
    const reply = new Response(null, { status: 101, webSocket: client });
    // Refusals still open the socket first, because browsers hide the reason for a failed connection.
    const refuse = (reason: keyof typeof CLOSE): Response => {
      server.accept();
      server.close(CLOSE[reason], reason);
      return reply;
    };
    const s = this.state;
    if (!s) return refuse('missing');
    if (Number(url.searchParams.get('v')) !== s.version) return refuse('version');

    const id = Number(url.searchParams.get('id')), token = url.searchParams.get('token') ?? '';
    let member = s.members.find((m) => m.id === id && same(m.token, token));
    const returning = member !== undefined;
    if (!member) {
      this.dropExpired();
      if (s.members.length >= MAX_PLAYERS) return refuse('full');
      member = { id: this.freeId(s), name: cleanName(url.searchParams.get('name')), token: secret(), fit: 50, goneAt: null, turn: [] };
      s.members.push(member);
    }
    for (const old of this.ctx.getWebSockets(String(member.id))) {
      old.serializeAttachment(null);
      old.close(CLOSE.replaced, 'replaced');
    }
    member.goneAt = null;
    this.ctx.acceptWebSocket(server, [String(member.id)]);
    server.serializeAttachment(member.id);
    if (!s.members.some((m) => m.id === s.host)) this.setHost(member.id);
    else this.replaceHostIfNeeded();
    const present = s.members.filter((m) => m.goneAt === null || m.id === s.host);
    this.send(server, { t: 'welcome', id: member.id, token: member.token, host: s.host, epoch: s.epoch, peers: present.filter((m) => m !== member).map(({ id, name }) => ({ id, name })) });
    if (!returning) this.broadcast({ t: 'joined', peer: { id: member.id, name: member.name } }, member.id);
    await this.save();
    await this.schedule();
    return reply;
  }

  override async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    const id = ws.deserializeAttachment() as number | null;
    const s = this.state;
    const me = s?.members.find((m) => m.id === id);
    if (!s || !me) return;
    let bucket = this.buckets.get(ws);
    // Connecting to seven players at once sends a burst of a few dozen messages each.
    if (!bucket) this.buckets.set(ws, (bucket = new TokenBucket(400, 20)));
    if (!bucket.take(Date.now())) {
      ws.close(CLOSE.flood, 'flood');
      return;
    }
    const m = parseToServer(raw);
    if (!m) return;
    if (m.t === 'signal') {
      for (const to of this.ctx.getWebSockets(String(m.to))) this.send(to, { t: 'signal', from: me.id, data: m.data });
    } else if (m.t === 'fit') {
      me.fit = m.score;
      await this.save();
    } else if (m.t === 'link' && m.host === s.host && me.id !== s.host) {
      s.lost = s.lost.filter((x) => x !== me.id);
      if (!m.ok) s.lost.push(me.id);
      this.replaceHostIfNeeded();
      await this.save();
    } else if (m.t === 'leave') {
      ws.serializeAttachment(null);
      ws.close(1000, 'left');
      await this.remove(me.id);
    }
  }

  override async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    this.buckets.delete(ws);
    // 1006 means the connection broke, so there is nobody to answer.
    if (code !== 1006) ws.close();
    const s = this.state;
    const me = s?.members.find((m) => m.id === (ws.deserializeAttachment() as number | null));
    if (!s || !me) return;
    me.goneAt = Date.now();
    this.replaceHostIfNeeded();
    await this.save();
    await this.schedule();
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws, 1006);
  }

  override async alarm(): Promise<void> {
    if (!this.state) return;
    this.dropExpired();
    this.replaceHostIfNeeded();
    if (this.ctx.getWebSockets().length === 0 && this.state.members.length === 0) {
      this.state = null;
      await this.ctx.storage.deleteAll();
      return;
    }
    await this.save();
    await this.schedule();
  }

  /** Confirms a session and counts one TURN request against it. */
  async allowTurn(id: number, token: string): Promise<'ok' | 'denied' | 'limited'> {
    const me = this.state?.members.find((m) => m.id === id && same(m.token, token));
    if (!me) return 'denied';
    const now = Date.now();
    me.turn = me.turn.filter((t) => now - t < 3_600_000);
    if (me.turn.length >= TURN_PER_HOUR) return 'limited';
    me.turn.push(now);
    await this.save();
    return 'ok';
  }

  /** Confirms that both players in a report were in this room. */
  async reportParties(id: number, token: string, target: number): Promise<{ reporter: RosterEntry; target: RosterEntry } | null> {
    const s = this.state;
    const me = s?.members.find((m) => m.id === id && same(m.token, token));
    const them = s?.members.find((m) => m.id === target) ?? s?.past.find((m) => m.id === target);
    return me && them && me.id !== them.id ? { reporter: { id: me.id, name: me.name }, target: { id: them.id, name: them.name } } : null;
  }

  private freeId(s: State): number {
    while (s.members.some((m) => m.id === s.nextId)) s.nextId = (s.nextId % 255) + 1;
    const id = s.nextId;
    s.nextId = (id % 255) + 1;
    return id;
  }

  private dropExpired(): void {
    const s = this.state!;
    const now = Date.now();
    for (const m of s.members.filter((x) => x.goneAt !== null && now - x.goneAt >= REJOIN_MS)) this.forget(m);
  }

  private forget(m: Member): void {
    const s = this.state!;
    s.members = s.members.filter((x) => x !== m);
    s.lost = s.lost.filter((x) => x !== m.id);
    s.past = [...s.past.filter((x) => x.id !== m.id), { id: m.id, name: m.name }].slice(-24);
    this.broadcast({ t: 'left', id: m.id }, m.id);
  }

  private async remove(id: number): Promise<void> {
    const m = this.state?.members.find((x) => x.id === id);
    if (!m) return;
    this.forget(m);
    this.replaceHostIfNeeded();
    await this.save();
    await this.schedule();
  }

  /** Picks a new host when the current one left, stayed away too long, or most players cannot reach it. */
  private replaceHostIfNeeded(): void {
    const s = this.state!;
    const host = s.members.find((m) => m.id === s.host);
    const others = s.members.filter((m) => m.id !== s.host && m.goneAt === null);
    if (others.length === 0) {
      if (!host) s.host = 0;
      return;
    }
    const lost = others.filter((m) => s.lost.includes(m.id)).length;
    const away = host?.goneAt != null;
    const dead = !host || (away && (Date.now() - host.goneAt! >= HOST_GRACE_MS || lost > 0)) || lost > others.length / 2;
    if (dead) this.setHost(others.sort((a, b) => b.fit - a.fit || a.id - b.id)[0]!.id);
  }

  private setHost(id: number): void {
    const s = this.state!;
    s.host = id;
    s.epoch++;
    s.lost = [];
    this.broadcast({ t: 'host', id, epoch: s.epoch });
  }

  /** Sets one alarm for the next thing that needs attention. */
  private async schedule(): Promise<void> {
    const s = this.state;
    if (!s) return;
    const now = Date.now(), times: number[] = [];
    for (const m of s.members) {
      if (m.goneAt === null) continue;
      times.push(m.goneAt + REJOIN_MS);
      if (m.id === s.host) times.push(m.goneAt + HOST_GRACE_MS);
    }
    if (s.members.length === 0) times.push(now + EMPTY_MS);
    const next = times.filter((t) => t > now);
    if (next.length) await this.ctx.storage.setAlarm(Math.min(...next));
    else await this.ctx.storage.deleteAlarm();
  }

  private broadcast(message: ToClient, except = 0): void {
    for (const ws of this.ctx.getWebSockets()) {
      const id = ws.deserializeAttachment() as number | null;
      if (id !== null && id !== except) this.send(ws, message);
    }
  }

  private send(ws: WebSocket, message: ToClient): void {
    try {
      ws.send(JSON.stringify(message));
    } catch {
      // Already closing. webSocketClose tidies up.
    }
  }

  private async save(): Promise<void> {
    if (this.state) await this.ctx.storage.put('state', this.state);
  }
}
