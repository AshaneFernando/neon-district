import { emptyInput, encodeInput, INPUT_EVERY, INPUT_REPEAT, type InputFrame } from '@calder/shared';
import type { Player, World } from '../sim/world.ts';
import { HostRole } from './host.ts';
import type { Walker } from './role.ts';

const GUESTS = 7;
const SETTLE_MS = 2000;
const LENGTH_MS = 20_000;

export interface HostResult { /** 0 to 100. */ score: number; summary: string; simulationMs: number; worstMs: number; fps: number; mbps: number }

/** Measures how this device copes with hosting a full room, using seven pretend drivers and the real host code. */
export class HostTest {
  result: HostResult | null = null;
  private readonly role: HostRole;
  private readonly ids: number[] = [];
  private ticks = 0;
  private elapsed = 0;
  private readonly simulation: number[] = [];
  private readonly frames: number[] = [];
  private sentAtStart = 0;
  private now = 0;

  constructor(private readonly world: World, me: Player) {
    this.role = new HostRole(world, me, 'Host', 0, () => undefined, { chat: () => undefined, roster: () => undefined, out: () => undefined, result: () => undefined }, () => this.now);
    const free = world.cars.map((c, i) => ({ i, d: Math.hypot(c.position.x - me.body.position.x, c.position.z - me.body.position.z) })).filter((c) => !world.driverOf(c.i)).sort((a, b) => a.d - b.d);
    for (let n = 0; n < GUESTS; n++) {
      const id = 200 + n;
      this.ids.push(id);
      this.role.receive(id, JSON.stringify({ t: 'hello', epoch: 0, name: 'Test' }));
      world.seat(world.players.get(id)!, free[n]!.i);
    }
  }

  /** Feeds the pretend drivers' inputs in, and builds the packets a real room would send. The game moves the world. */
  tick(walkers: Iterable<Walker>): void {
    this.ticks++;
    this.now += 1000 / 60;
    if (this.ticks % INPUT_EVERY === 0) {
      this.ids.forEach((id, n) => {
        const frames: InputFrame[] = Array.from({ length: INPUT_REPEAT }, () => ({ ...emptyInput(), moveY: Math.sin(this.ticks / 200 + n) > -0.6 ? 0.8 : -1, moveX: Math.sin(this.ticks / 70 + n * 2) * 0.7 }));
        this.role.receive(id, encodeInput({ epoch: 0, last: this.ticks + INPUT_REPEAT, view: this.ticks, frames }));
      });
    }
    this.role.serve(walkers);
  }

  /** Returns true when the test is over. */
  frame(simulationMs: number, frameMs: number): boolean {
    this.elapsed += frameMs;
    if (this.elapsed < SETTLE_MS) {
      this.sentAtStart = this.role.sent;
      return false;
    }
    this.simulation.push(simulationMs);
    this.frames.push(frameMs);
    return this.elapsed > LENGTH_MS;
  }

  finish(preset: string): HostResult {
    for (const id of this.ids) {
      const car = this.world.players.get(id)?.car ?? -1;
      this.world.remove(id);
      this.world.cars[car]?.returnHome();
    }
    const mean = (a: number[]): number => a.reduce((s, v) => s + v, 0) / Math.max(1, a.length);
    const worst = (a: number[]): number => [...a].sort((x, y) => x - y)[Math.floor(a.length * 0.95)] ?? 0;
    const fps = 1000 / mean(this.frames), simulationMs = mean(this.simulation), worstMs = worst(this.simulation);
    const mbps = ((this.role.sent - this.sentAtStart) * 8) / ((this.elapsed - SETTLE_MS) / 1000) / 1e6;
    // Below 20 fps the simulation can no longer keep up with real time.
    const score = Math.round(Math.max(0, Math.min(100, ((fps - 15) / 45) * 80 + Math.max(0, 20 - worstMs))));
    const verdict = score >= 60 ? 'Good for hosting 8 players.' : score >= 30 ? 'Fine for a small room. A faster device would host better.' : 'Better to join a room hosted on another device.';
    const summary = `${verdict} ${fps.toFixed(0)} fps on ${preset}, ${simulationMs.toFixed(1)} ms of simulation per frame (slowest 5%: ${worstMs.toFixed(1)} ms), ${mbps.toFixed(2)} Mbps upload. Score ${score}.`;
    this.result = { score, summary, simulationMs, worstMs, fps, mbps };
    return this.result;
  }
}
