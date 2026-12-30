import { emptyInput, generateCity, TICK_RATE, type InputFrame, type JobResult, type RosterEntry } from '@calder/shared';
import { addCityColliders } from '../src/city/cityView.ts';
import { ClientRole } from '../src/net/client.ts';
import { HostRole } from '../src/net/host.ts';
import type { Bustle, Role, Send } from '../src/net/role.ts';
import { Physics } from '../src/physics/physics.ts';
import { World } from '../src/sim/world.ts';

export interface Conditions { /** One way, in milliseconds. */ delay: number; jitter: number; loss: number }
export interface Peer { id: number; world: World; role: Role; input: Partial<InputFrame>; chat: [number, string][]; out: [number, number, string][]; results: JobResult[]; online: boolean; owed: number; /** Called after every simulated tick of this player. */ watch?: () => void }

/** A room in one process: every player has their own complete world, joined by an imaginary network. */
export class NetSim {
  now = 0;
  readonly peers: Peer[] = [];
  bytes = 0;
  private queue: { at: number; order: number; from: number; to: number; data: string | ArrayBuffer }[] = [];
  private lastEvent = new Map<string, number>();
  private seed = 99;
  private order = 0;

  constructor(readonly net: Conditions = { delay: 0, jitter: 0, loss: 0 }) {}

  private random(): number {
    this.seed = (this.seed * 48271) % 2147483647;
    return this.seed / 2147483647;
  }

  sender(from: number): Send {
    return (to, channel, data) => {
      if (typeof data !== 'string') this.bytes += data.byteLength;
      if (channel === 'state' && this.random() < this.net.loss) return;
      let at = this.now + this.net.delay + this.random() * this.net.jitter;
      if (channel === 'events') {
        // Reliable delivery is slower when packets are lost, but never out of order.
        if (this.random() < this.net.loss) at += this.net.delay * 2;
        const key = `${from}-${to}`;
        at = Math.max(at, this.lastEvent.get(key) ?? 0);
        this.lastEvent.set(key, at);
      }
      this.queue.push({ at, order: this.order++, from, to, data });
    };
  }

  static async world(): Promise<World> {
    const physics = await Physics.create();
    const city = generateCity();
    addCityColliders(physics, city);
    const world = new World(physics, city);
    physics.step();
    return world;
  }

  private callbacks(peer: () => Peer) {
    return { chat: (from: number, text: string) => void peer().chat.push([from, text]), roster: () => undefined, out: (...o: [number, number, string]) => void peer().out.push(o), result: (r: JobResult) => void peer().results.push(r) };
  }

  async host(bustle?: Bustle): Promise<Peer> {
    const world = await NetSim.world();
    const me = world.add(1, false);
    const peer: Peer = { id: 1, world, role: null as never, input: {}, chat: [], out: [], results: [], online: true, owed: 0 };
    peer.role = new HostRole(world, me, 'Host', 1, this.sender(1), this.callbacks(() => peer), () => this.now, undefined, bustle);
    this.peers.push(peer);
    return peer;
  }

  async join(id: number, epoch = 1): Promise<Peer> {
    const world = await NetSim.world();
    const me = world.add(id, false);
    const peer: Peer = { id, world, role: null as never, input: {}, chat: [], out: [], results: [], online: true, owed: 0 };
    const role = new ClientRole(world, me, `P${id}`, 1, epoch, this.sender(id), this.callbacks(() => peer), () => this.now);
    peer.role = role;
    this.peers.push(peer);
    role.hello();
    return peer;
  }

  promote(peer: Peer, epoch: number, bustle?: Bustle): void {
    const old = (peer.role as ClientRole).handover();
    peer.role = new HostRole(peer.world, peer.role.me, `P${peer.id}`, epoch, this.sender(peer.id), this.callbacks(() => peer), () => this.now, old, bustle);
  }
  follow(peer: Peer, host: number, epoch: number): void {
    const role = new ClientRole(peer.world, peer.role.me, `P${peer.id}`, host, epoch, this.sender(peer.id), this.callbacks(() => peer), () => this.now);
    peer.role = role;
    role.hello();
  }

  run(seconds: number, each?: () => void, watched?: Peer): void {
    if (watched) watched.watch = each;
    for (let i = 0; i < Math.round(seconds * TICK_RATE); i++) {
      this.now += 1000 / TICK_RATE;
      const due = this.queue.filter((m) => m.at <= this.now).sort((a, b) => a.at - b.at || a.order - b.order);
      this.queue = this.queue.filter((m) => m.at > this.now);
      for (const m of due) {
        const to = this.peers.find((p) => p.id === m.to);
        if (to?.online && this.peers.find((p) => p.id === m.from)?.online !== false) to.role.receive(m.from, m.data);
      }
      for (const p of this.peers) {
        if (!p.online) continue;
        p.owed += p.role.rate;
        while (p.owed >= 1) {
          p.owed--;
          p.role.tick({ ...emptyInput(), ...p.input });
          p.watch?.();
          p.input = { ...p.input, use: false, kick: false, reload: false, slot: 0 };
        }
      }
      if (!watched) each?.();
    }
    if (watched) watched.watch = undefined;
  }
}
export const roster = (r: Role): RosterEntry[] => [...r.roster].sort((a, b) => a.id - b.id);
