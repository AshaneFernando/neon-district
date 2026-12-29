import { expect, test } from 'vitest';
import { FixedClock, TICK_DT } from '../src/index.ts';

test('runs one step per 60 Hz frame', () => {
  const c = new FixedClock();
  let n = 0;
  for (let i = 0; i < 600; i++) c.advance(TICK_DT, () => n++);
  expect(n).toBe(600);
});

test('simulates the same amount of time at any frame rate', () => {
  for (const fps of [30, 50, 75, 144, 240]) {
    const c = new FixedClock();
    let n = 0;
    for (let i = 0; i < fps * 10; i++) c.advance(1 / fps, () => n++);
    expect(Math.abs(n - 600)).toBeLessThanOrEqual(1);
  }
});

test('drops excess time after a long stall', () => {
  const c = new FixedClock();
  let n = 0;
  const alpha = c.advance(10, () => n++);
  expect(n).toBe(5);
  expect(alpha).toBe(0);
});

test('ignores negative elapsed time', () => {
  const c = new FixedClock();
  let n = 0;
  c.advance(-1, () => n++);
  c.advance(TICK_DT, () => n++);
  expect(n).toBe(1);
});
