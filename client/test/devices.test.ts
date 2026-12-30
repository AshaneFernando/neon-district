import { describe, expect, test } from 'vitest';
import { AIM, nearestAim } from '../src/input/aim.ts';
import { SpeedTest } from '../src/core/speedTest.ts';

describe('aim help', () => {
  const from = { x: 0, y: 1.5, z: 0 }, clear = () => true;
  test('turns towards the target nearest the crosshair', () => {
    // Yaw 0 looks along -Z.
    const near = { x: 0.4, y: 1.5, z: -10 }, off = { x: -0.8, y: 1.5, z: -10 };
    const found = nearestAim(from, 0, 0, [off, near], clear)!;
    expect(found.turn).toBeCloseTo(Math.atan2(-0.4, 10));
    expect(found.lift).toBeCloseTo(0);
  });
  test('looks up at someone higher', () => {
    expect(nearestAim(from, 0, 0, [{ x: 0, y: 2.3, z: -10 }], clear)!.lift).toBeGreaterThan(0.07);
  });
  test('leaves out what is far off the crosshair, too far away, or behind something', () => {
    expect(nearestAim(from, 0, 0, [{ x: 3, y: 1.5, z: -10 }], clear)).toBeNull();
    expect(nearestAim(from, 0, 0, [{ x: 0, y: 1.5, z: -AIM.range - 1 }], clear)).toBeNull();
    expect(nearestAim(from, 0, 0, [{ x: 0, y: 1.5, z: 10 }], clear)).toBeNull();
    expect(nearestAim(from, 0, 0, [{ x: 0, y: 1.5, z: -10 }], () => false)).toBeNull();
  });
  test('works across the point where angles wrap round', () => {
    expect(Math.abs(nearestAim(from, Math.PI - 0.01, 0, [{ x: 0.2, y: 1.5, z: 10 }], clear)!.turn)).toBeLessThan(0.05);
  });
});

describe('speed test', () => {
  const device = { gpu: 'Some GPU', screen: '100x50', browser: 'Some browser' };
  const run = (t: SpeedTest, ms: (n: number) => number) => {
    const seen = new Set<string>();
    for (let n = 0; n < 100_000; n++) { const at = t.frame(ms(n)); if (!at) return seen; seen.add(at.name); }
    throw new Error('The test never ended');
  };
  test('visits every place and says whether the goal was met', () => {
    const t = new SpeedTest();
    expect(t.secondsLeft).toBe(36);
    expect(run(t, () => 20).size).toBe(6);
    expect(t.report(30, 'low', device)).toMatch(/^Fast enough: 50 fps on average, 50 in the slowest moments\. The goal is 30\.\nPark 50, .*\nlow, 100x50\nSome GPU\nSome browser$/);
    expect(t.report(60, 'high', device)).toMatch(/^Too slow/);
  });
  test('shows stutter that the average hides', () => {
    const t = new SpeedTest();
    run(t, (n) => (n % 15 ? 16 : 80));
    expect(t.report(30, 'low', device)).toMatch(/49 fps on average, 1[23] in the slowest/);
  });
  test('ignores time spent away from the game', () => {
    const t = new SpeedTest();
    run(t, (n) => (n === 500 ? 60_000 : 20));
    expect(t.report(30, 'low', device)).toContain('50 fps on average, 50');
  });
  test('compares the first and last rounds of a long run', () => {
    const t = new SpeedTest(9);
    let spent = 0;
    run(t, () => { const ms = spent > t.length / 2 ? 40 : 20; spent += ms; return ms; });
    expect(t.report(30, 'low', device)).toContain('First round 50, last round 25');
  });
});
