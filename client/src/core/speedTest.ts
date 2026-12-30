import type { Flat } from '@calder/shared';

/** Places that are hard to draw, each in its own way. `move` is metres per second along +X, so that streets load while passing. */
const STOPS: (Flat & { name: string; hours: number; move?: number })[] = [
  { name: 'Park', x: 1, z: 94.5, hours: 10 }, { name: 'Shops', x: -200, z: 199, hours: 14 }, { name: 'Moving fast', x: -430, z: 112, hours: 17.5, move: 22 },
  { name: 'Harbour', x: -300, z: 390, hours: 18.8 }, { name: 'Night', x: -60, z: 112, hours: 22 }, { name: 'Hilltop', x: 120, z: -361.5, hours: 12 },
];
const STOP_MS = 6000;
/** Time to load the streets and fill them with traffic, which is not judged. */
const SETTLE_MS = 1800;
const PAN = 0.6;

export interface Device { gpu: string; screen: string; browser: string }
export interface SpeedPlace { x: number; z: number; hours: number; yaw: number; name: string }

const mean = (a: number[]): number => a.reduce((s, v) => s + v, 0) / Math.max(1, a.length);
const fps = (a: number[]): number => 1000 / mean(a);
/** Frame rate over the slowest twentieth of the frames. */
const slowest = (a: number[]): number => fps([...a].sort((x, y) => y - x).slice(0, Math.max(1, Math.ceil(a.length / 20))));

/** Shows the same places in the same way on every device and measures how fast they are drawn. */
export class SpeedTest {
  private elapsed = 0;
  private readonly times: number[][] = [];

  /** @param rounds How often to go round. Several minutes show whether a phone slows down as it warms up. */
  constructor(private readonly rounds = 1) {}

  get length(): number {
    return STOPS.length * STOP_MS * this.rounds;
  }
  get secondsLeft(): number {
    return Math.max(0, Math.ceil((this.length - this.elapsed) / 1000));
  }

  /** Counts a frame and says where the camera belongs next, or null when the test is over. */
  frame(ms: number): SpeedPlace | null {
    // Time spent in another app says nothing about speed.
    if (ms < 500) {
      const n = Math.floor(this.elapsed / STOP_MS);
      if (this.elapsed % STOP_MS >= SETTLE_MS) (this.times[n] ??= []).push(ms);
      this.elapsed += ms;
    }
    if (this.elapsed >= this.length) return null;
    const s = STOPS[Math.floor(this.elapsed / STOP_MS) % STOPS.length]!, t = (this.elapsed % STOP_MS) / 1000;
    return { name: s.name, x: s.x + (s.move ?? 0) * t, z: s.z, hours: s.hours, yaw: s.move ? -Math.PI / 2 : t * PAN };
  }

  report(target: number, quality: string, device: Device): string {
    const all = this.times.flat(), average = fps(all), low = slowest(all);
    const lines = [
      `${average >= target * 0.97 ? 'Fast enough' : 'Too slow'}: ${average.toFixed(0)} fps on average, ${low.toFixed(0)} in the slowest moments. The goal is ${target}.`,
      STOPS.map((s, i) => `${s.name} ${fps(this.times.filter((_, n) => n % STOPS.length === i).flat()).toFixed(0)}`).join(', '),
    ];
    if (this.rounds > 1) lines.push(`First round ${fps(this.times.slice(0, STOPS.length).flat()).toFixed(0)}, last round ${fps(this.times.slice(-STOPS.length).flat()).toFixed(0)}`);
    return [...lines, `${quality}, ${device.screen}`, device.gpu, device.browser].filter(Boolean).join('\n');
  }
}
