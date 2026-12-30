import { CLOSE, type RosterEntry, type ToClient, type ToServer } from '@calder/shared';
import { api, ApiError, type IceAnswer, type Session } from './api.ts';
import { PeerLink, type LinkConditions, type SignalData } from './link.ts';
import type { Send } from './role.ts';

/** How long to try reaching the host before telling the player it will not work. */
const CONNECT_MS = 20_000;
const PING_MS = 25_000;
const RETRY_MS = [500, 1000, 2000, 4000, 8000, 8000, 8000, 8000, 8000];

export interface RoomEvents {
  /** This player should now act as host or follow one. Called again whenever the host changes. */
  host: (id: number, epoch: number) => void;
  /** A direct link opened. */
  open: (id: number) => void;
  message: (from: number, data: string | ArrayBuffer) => void;
  left: (id: number) => void;
  /** The room is over for this player. */
  ended: (reason: string) => void;
  status: (text: string) => void;
}

/** Membership of one room: the server connection, and a direct link to every other player. */
export class RoomConnection {
  session: Session | null = null;
  host = 0;
  epoch = 0;
  relay = false;
  readonly peers = new Map<number, RosterEntry>();
  readonly links = new Map<number, PeerLink>();
  private ws: WebSocket | null = null;
  private ice: IceAnswer | null = null;
  private iceTimer = 0;
  private pingTimer = 0;
  private retryTimer = 0;
  private hostTimer = 0;
  private attempt = 0;
  private ended = false;
  /** Messages that arrive while credentials are being fetched. */
  private waiting: ToClient[] | null = null;
  private ready: (() => void) | null = null;
  private fitScore = 50;

  private constructor(readonly code: string, private readonly name: string, private readonly events: RoomEvents, private readonly bad: LinkConditions | null) {}

  /** Resolves once in the room with a host known. */
  static async join(code: string, name: string, events: RoomEvents, bad: LinkConditions | null = null): Promise<RoomConnection> {
    const room = new RoomConnection(code, name, events, bad);
    await new Promise<void>((resolve, reject) => {
      room.ready = resolve;
      room.failJoin = reject;
      room.connect();
    });
    return room;
  }
  private failJoin: ((e: Error) => void) | null = null;

  readonly send: Send = (to, channel, data) => this.links.get(to)?.send(channel, data);

  private connect(): void {
    const ws = (this.ws = new WebSocket(api.socket(this.code, this.name, this.session)));
    ws.onmessage = (e) => {
      if (e.data === 'pong' || ws !== this.ws) return;
      const m = JSON.parse(e.data as string) as ToClient;
      if (m.t === 'welcome') void this.welcome(m);
      else if (this.waiting) this.waiting.push(m);
      // Before the first welcome there is nothing to update, and the welcome includes it all.
      else if (this.session) this.handle(m);
    };
    ws.onclose = (e) => { if (ws === this.ws) this.dropped(e.code); };
  }

  private async welcome(m: Extract<ToClient, { t: 'welcome' }>): Promise<void> {
    this.attempt = 0;
    const same = this.session?.id === m.id;
    this.session = { code: this.code, id: m.id, token: m.token };
    clearInterval(this.pingTimer);
    // Keeps phone networks from closing a quiet connection. The server answers without waking up.
    this.pingTimer = window.setInterval(() => { if (this.ws?.readyState === WebSocket.OPEN) this.ws.send('ping'); }, PING_MS);
    this.waiting = [];
    if (!this.ice) await this.refreshIce();
    if (this.ended) return;
    if (!same) for (const id of [...this.links.keys()]) this.drop(id);
    const present = new Set(m.peers.map((p) => p.id));
    for (const id of [...this.peers.keys()]) if (!present.has(id)) this.forget(id);
    for (const p of m.peers) this.meet(p);
    this.report({ t: 'fit', score: this.fitScore });
    this.setHost(m.host, m.epoch, !same);
    this.ready?.();
    this.ready = this.failJoin = null;
    const queued = this.waiting ?? [];
    this.waiting = null;
    for (const q of queued) this.handle(q);
  }

  private handle(m: ToClient): void {
    if (m.t === 'joined') this.meet(m.peer);
    if (m.t === 'left') this.forget(m.id);
    if (m.t === 'host') this.setHost(m.id, m.epoch, false);
    if (m.t === 'signal' && this.peers.has(m.from)) this.signal(m.from, m.data as SignalData);
  }

  private signal(from: number, data: SignalData): void {
    if (typeof data.me !== 'string') return;
    let link = this.links.get(from);
    // Meant for an attempt we have since given up on.
    if (data.you && data.you !== link?.name) return;
    // They started again, so our half of the old attempt is dead too.
    if (link?.other && link.other !== data.me) {
      this.drop(from);
      link = undefined;
    }
    (link ?? this.link(from)).signal(data);
  }

  private meet(p: RosterEntry): void {
    this.peers.set(p.id, p);
    if (!this.links.has(p.id)) this.link(p.id);
  }

  private link(id: number): PeerLink {
    const config: RTCConfiguration = { iceServers: this.ice?.iceServers ?? [], bundlePolicy: 'max-bundle' };
    const link: PeerLink = new PeerLink(config, this.session!.id < id, {
      signal: (data) => this.report({ t: 'signal', to: id, data }),
      message: (data) => { if (this.links.get(id) === link) this.events.message(id, data); },
      open: () => {
        if (id === this.host) {
          clearTimeout(this.hostTimer);
          this.report({ t: 'link', host: id, ok: true });
        }
        this.events.open(id);
      },
      lost: () => {
        if (this.links.get(id) === link) this.links.delete(id);
        if (id === this.host) this.hostLost();
        else if (this.peers.has(id) && !this.ended) window.setTimeout(() => { if (this.peers.has(id) && !this.links.has(id) && !this.ended) this.link(id); }, 1000);
      },
    }, this.bad);
    this.links.set(id, link);
    return link;
  }

  private setHost(id: number, epoch: number, first: boolean): void {
    if (!first && epoch <= this.epoch) return;
    this.host = id;
    this.epoch = epoch;
    clearTimeout(this.hostTimer);
    if (id !== this.session!.id && !this.links.get(id)?.open) this.waitForHost(CONNECT_MS);
    this.events.host(id, epoch);
  }

  /** Reports a host that has gone quiet or cannot be reached. The server decides whether to replace it. */
  hostLost(): void {
    if (this.ended || this.host === this.session?.id) return;
    this.report({ t: 'link', host: this.host, ok: false });
    this.events.status('Lost the host. Looking for a new one…');
    const { host } = this;
    if (this.peers.has(host) && !this.links.has(host)) this.link(host);
    this.waitForHost(CONNECT_MS);
  }

  private waitForHost(ms: number): void {
    clearTimeout(this.hostTimer);
    this.hostTimer = window.setTimeout(() => {
      if (this.links.get(this.host)?.open) return;
      this.end(this.relay ? 'The host could not be reached. Ask them to check their connection, then try again.' : 'Your network and the host\'s network could not connect directly. Try another network, such as mobile data.');
    }, ms);
  }

  setFit(score: number): void {
    this.fitScore = score;
    this.report({ t: 'fit', score });
  }

  private report(m: ToServer): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }

  private async refreshIce(): Promise<void> {
    try {
      this.ice = await api.ice(this.session!);
      this.relay = this.ice.relay;
      for (const l of this.links.values()) l.pc.setConfiguration({ iceServers: this.ice.iceServers, bundlePolicy: 'max-bundle' });
    } catch (error) {
      console.warn('No relay servers available', error instanceof ApiError ? error.code : error);
    }
    clearTimeout(this.iceTimer);
    if (!this.ended) this.iceTimer = window.setTimeout(() => void this.refreshIce(), (this.ice?.expiresIn ?? 600) * 800);
  }

  private forget(id: number): void {
    this.peers.delete(id);
    this.drop(id);
    this.events.left(id);
  }
  private drop(id: number): void {
    const link = this.links.get(id);
    this.links.delete(id);
    link?.close();
  }

  private dropped(code: number): void {
    clearInterval(this.pingTimer);
    if (this.ended) return;
    if (code === CLOSE.full) return this.end('That room is full. Rooms hold 8 players.');
    if (code === CLOSE.missing) return this.end('There is no room with that code. Check it and try again.');
    if (code === CLOSE.version) return this.end('This room is running a different version of the game. Everyone should reload the page.');
    if (code === CLOSE.replaced) return this.end('You joined this room again in another tab.');
    const wait = RETRY_MS[this.attempt++];
    // Someone still trying to join wants an answer, but a player already in the game keeps playing over direct links.
    if (wait === undefined || (this.failJoin && this.attempt > 2)) return this.end('The connection to the game server was lost.');
    this.retryTimer = window.setTimeout(() => this.connect(), wait);
  }

  private end(reason: string): void {
    if (this.ended) return;
    const joining = this.failJoin;
    this.leave();
    if (joining) joining(new Error(reason));
    else this.events.ended(reason);
  }

  leave(): void {
    this.report({ t: 'leave' });
    this.ended = true;
    this.failJoin = this.ready = null;
    for (const t of [this.iceTimer, this.retryTimer, this.hostTimer]) clearTimeout(t);
    clearInterval(this.pingTimer);
    this.ws?.close();
    this.ws = null;
    for (const l of this.links.values()) l.close();
    this.links.clear();
    this.peers.clear();
  }
}
