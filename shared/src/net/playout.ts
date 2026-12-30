import { TICK_RATE } from '../clock.ts';
import { SNAPSHOT_EVERY } from './packets.ts';

const TICK_MS = 1000 / TICK_RATE;
const WINDOW = 40;

/** Decides how far in the past to show other players, so late packets are rarely noticed. */
export class PlayoutClock {
  private readonly offsets: number[] = [];
  private at = 0;
  private started = false;
  delayMs = 100;

  /** Records that the state for a host tick arrived now. */
  arrived(tick: number, nowMs: number): void {
    this.offsets.push(tick * TICK_MS - nowMs);
    if (this.offsets.length > WINDOW) this.offsets.shift();
    const best = Math.max(...this.offsets);
    const late = this.offsets.map((o) => best - o).sort((a, b) => a - b)[Math.floor(this.offsets.length * 0.9)]!;
    const wanted = Math.min(300, Math.max(80, SNAPSHOT_EVERY * TICK_MS * 1.3 + late));
    // Grow quickly when the network gets worse, shrink slowly when it recovers.
    this.delayMs += (wanted - this.delayMs) * (wanted > this.delayMs ? 0.3 : 0.02);
  }

  /** Moves one tick forward and returns the host tick to show, with a fraction. */
  advance(nowMs: number): number {
    if (this.offsets.length === 0) return 0;
    const target = (nowMs + Math.max(...this.offsets) - this.delayMs) / TICK_MS;
    if (!this.started || Math.abs(target - this.at) > TICK_RATE / 2) {
      this.started = true;
      return (this.at = target);
    }
    this.at += 1 + Math.max(-0.25, Math.min(0.25, (target - this.at - 1) * 0.1));
    return this.at;
  }
}

/** Recent timed states of one remote thing. */
export class Track<T> {
  private readonly items: { tick: number; value: T }[] = [];

  add(tick: number, value: T): void {
    const last = this.items.at(-1);
    if (last && tick <= last.tick) return;
    this.items.push({ tick, value });
    if (this.items.length > 24) this.items.shift();
  }

  get latest(): T | undefined {
    return this.items.at(-1)?.value;
  }

  clear(): void {
    this.items.length = 0;
  }

  /** The states around a moment. `t` runs from 0 at `a` to 1 at `b`; `ahead` is ticks past the newest one. */
  around(tick: number): { a: T; b: T; t: number; ahead: number } | null {
    const { items } = this;
    const newest = items.at(-1);
    if (!newest) return null;
    if (tick >= newest.tick) return { a: newest.value, b: newest.value, t: 0, ahead: tick - newest.tick };
    for (let i = items.length - 2; i >= 0; i--) {
      const a = items[i]!, b = items[i + 1]!;
      if (tick >= a.tick) return { a: a.value, b: b.value, t: (tick - a.tick) / (b.tick - a.tick), ahead: 0 };
    }
    return { a: items[0]!.value, b: items[0]!.value, t: 0, ahead: 0 };
  }
}
