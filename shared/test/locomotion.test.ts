import { describe, expect, test } from 'vitest';
import { applyMove, createLocomotion, emptyInput, LOCOMOTION as L, planMove, sanitizeInput, TICK_DT, wrapAngle, type InputFrame, type LocomotionState } from '../src/index.ts';

/** Runs on an infinite flat floor at y = 0. */
function run(s: LocomotionState, input: Partial<InputFrame>, ticks: number, pos = { x: 0, y: 0, z: 0 }) {
  let peak = pos.y;
  let jumps = 0;
  for (let i = 0; i < ticks; i++) {
    const p = planMove(s, { ...emptyInput(), ...input }, TICK_DT);
    if (p.jumped) jumps++;
    const y = Math.max(0, pos.y + p.y);
    applyMove(s, p, { x: p.x, y: y - pos.y, z: p.z }, y === 0, TICK_DT);
    pos.x += p.x; pos.y = y; pos.z += p.z;
    peak = Math.max(peak, y);
  }
  return { pos, peak, jumps };
}
const standing = () => { const s = createLocomotion(); run(s, {}, 5); return s; };
const speed = (s: LocomotionState) => Math.hypot(s.vx, s.vz);

describe('movement', () => {
  test('reaches walk, run and sprint speeds', () => {
    for (const [input, want] of [[{ walk: true }, L.walkSpeed], [{}, L.runSpeed], [{ sprint: true }, L.sprintSpeed]] as const) {
      const s = standing();
      run(s, { moveY: 1, ...input }, 60);
      expect(speed(s)).toBeCloseTo(want, 3);
    }
  });
  test('forward follows the camera', () => {
    const a = run(standing(), { moveY: 1, yaw: 0 }, 60).pos;
    expect(a.z).toBeLessThan(-3); expect(a.x).toBeCloseTo(0, 5);
    const b = run(standing(), { moveY: 1, yaw: Math.PI / 2 }, 60).pos;
    expect(b.x).toBeLessThan(-3); expect(b.z).toBeCloseTo(0, 5);
    const c = run(standing(), { moveX: 1, yaw: 0 }, 60).pos;
    expect(c.x).toBeGreaterThan(3);
  });
  test('diagonals are not faster', () => {
    const s = standing();
    run(s, { moveX: 1, moveY: 1 }, 60);
    expect(speed(s)).toBeCloseTo(L.runSpeed, 3);
  });
  test('stops quickly', () => {
    const s = standing();
    run(s, { moveY: 1, sprint: true }, 60);
    run(s, {}, 15);
    expect(speed(s)).toBe(0);
  });
  test('hitting a wall removes speed', () => {
    const s = standing();
    run(s, { moveY: 1 }, 60);
    const p = planMove(s, { ...emptyInput(), moveY: 1 }, TICK_DT);
    applyMove(s, p, { x: 0, y: 0, z: 0 }, true, TICK_DT);
    expect(speed(s)).toBe(0);
  });
});

describe('jumping', () => {
  test('clears about a metre, once per press', () => {
    const r = run(standing(), { jump: true }, 120);
    expect(r.peak).toBeGreaterThan(0.95);
    expect(r.peak).toBeLessThan(1.15);
    expect(r.jumps).toBe(1);
  });
  test('works just after leaving a ledge, not later', () => {
    for (const [ticks, jumps] of [[4, 1], [12, 0]] as const) {
      const s = standing();
      const pos = { x: 0, y: 50, z: 0 };
      run(s, {}, ticks, pos);
      expect(run(s, { jump: true }, 1, pos).jumps).toBe(jumps);
    }
  });
  test('remembers a press just before landing', () => {
    const s = createLocomotion();
    s.vy = -3;
    const pos = { x: 0, y: 0.15, z: 0 };
    let n = run(s, { jump: true }, 1, pos).jumps;
    n += run(s, {}, 6, pos).jumps;
    expect(n).toBe(1);
  });
});

test('hostile input cannot break the simulation', () => {
  expect(sanitizeInput({ moveX: NaN, moveY: 1e9, yaw: Infinity, sprint: 1 as never, walk: false, jump: 'x' as never, use: 2 as never, pitch: 9, fire: 'y' as never, aim: null as never, kick: 1 as never, reload: {} as never, slot: 2.5 }))
    .toEqual({ moveX: 0, moveY: 1, yaw: 0, sprint: false, walk: false, jump: false, use: false, pitch: 1.4, fire: false, aim: false, kick: false, reload: false, slot: 0 });
});

test('same inputs give the same result', () => {
  const go = () => { const s = standing(); const r = run(s, { moveY: 1, moveX: 0.3, yaw: 1.1, sprint: true }, 200); return [s, r]; };
  expect(go()).toEqual(go());
});

test('wrapAngle stays in range', () => {
  for (const a of [-20, -Math.PI, 0, 3, 7, 100]) {
    const w = wrapAngle(a);
    expect(Math.abs(w)).toBeLessThanOrEqual(Math.PI);
    expect(Math.cos(w)).toBeCloseTo(Math.cos(a), 6);
  }
});
