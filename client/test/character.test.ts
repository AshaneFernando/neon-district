import { beforeEach, describe, expect, test } from 'vitest';
import { emptyInput, LOCOMOTION, type InputFrame } from '@calder/shared';
import { CharacterBody, Physics } from '../src/physics/physics.ts';

let physics: Physics;
beforeEach(async () => {
  physics = await Physics.create();
  physics.addStaticBox({ x: 0, y: -0.5, z: 0 }, { x: 100, y: 0.5, z: 100 });
});

function spawn(x = 0, y = 0.05, z = 0): CharacterBody {
  physics.step();
  const c = new CharacterBody(physics, { x, y, z }, 0);
  go(c, {}, 30);
  return c;
}
/** Yaw 0 with moveY 1 walks toward -Z. */
function go(c: CharacterBody, input: Partial<InputFrame>, ticks: number, each?: () => void): void {
  for (let i = 0; i < ticks; i++) {
    c.tick({ ...emptyInput(), ...input });
    physics.step();
    each?.();
  }
}
const speed = (c: CharacterBody) => Math.hypot(c.state.vx, c.state.vz);

test('running on flat ground is smooth', () => {
  const c = spawn();
  go(c, { moveY: 1 }, 30);
  let slowest = Infinity, low = Infinity, high = -Infinity, airborne = 0;
  go(c, { moveY: 1 }, 600, () => {
    slowest = Math.min(slowest, Math.hypot(c.position.x - c.previous.x, c.position.z - c.previous.z) * 60);
    low = Math.min(low, c.position.y); high = Math.max(high, c.position.y);
    if (!c.state.grounded) airborne++;
  });
  expect(slowest).toBeGreaterThan(LOCOMOTION.runSpeed * 0.98);
  expect(high - low).toBeLessThan(0.01);
  expect(airborne).toBe(0);
});

describe('slopes', () => {
  const ramp = (deg: number) => {
    const a = (deg * Math.PI) / 180, length = 3 / Math.sin(a), run = Math.cos(a) * length, t = 0.4;
    physics.addStaticBox({ x: 0, y: 1.5 - (Math.cos(a) * t) / 2, z: -3 - run / 2 - (Math.sin(a) * t) / 2 }, { x: 2, y: t / 2, z: length / 2 }, { x: Math.sin(a / 2), y: 0, z: 0, w: Math.cos(a / 2) });
    physics.addStaticBox({ x: 0, y: 1.5, z: -3 - run - 2 }, { x: 2, y: 1.5, z: 2 });
    return -3 - run;
  };
  test.each([15, 30, 45])('climbs %i degrees', (deg) => {
    const top = ramp(deg);
    const c = spawn();
    let peak = 0;
    go(c, { moveY: 1 }, 400, () => { if (c.position.z < top) peak = Math.max(peak, c.position.y); });
    expect(peak).toBeGreaterThan(2.9);
  });
  test('cannot climb 60 degrees', () => {
    ramp(60);
    const c = spawn();
    let peak = 0;
    go(c, { moveY: 1, sprint: true }, 400, () => (peak = Math.max(peak, c.position.y)));
    expect(peak).toBeLessThan(0.8);
  });
  test('stays on the ground going down', () => {
    const top = ramp(30);
    const c = spawn(0, 3.05, top - 1);
    let airborne = 0;
    go(c, { moveY: -1 }, 150, () => { if (!c.state.grounded) airborne++; });
    expect(c.position.y).toBeLessThan(0.1);
    expect(airborne).toBeLessThan(4);
  });
});

test('climbs stairs without stopping', () => {
  for (let i = 0; i < 15; i++) physics.addStaticBox({ x: 0, y: (0.18 * (i + 1)) / 2, z: -3 - 0.32 * (i + 0.5) }, { x: 2, y: (0.18 * (i + 1)) / 2, z: 0.16 });
  physics.addStaticBox({ x: 0, y: 1.35, z: -10.8 }, { x: 2, y: 1.35, z: 3 });
  const c = spawn();
  go(c, { moveY: 1 }, 160);
  expect(c.position.y).toBeGreaterThan(2.65);
});

test('walls block, and sliding along them still works', () => {
  physics.addStaticBox({ x: 0, y: 2, z: -5 }, { x: 50, y: 2, z: 0.2 });
  const c = spawn();
  go(c, { moveY: 1, sprint: true }, 200);
  expect(c.position.z).toBeGreaterThan(-4.8 + 0.32);
  expect(speed(c)).toBeLessThan(0.2);
  const x = c.position.x;
  go(c, { moveY: 1, moveX: 1 }, 60);
  expect(c.position.x - x).toBeGreaterThan(2);
});

test('jumps onto 0.9 m but not 1.4 m', () => {
  physics.addStaticBox({ x: 0, y: 0.45, z: -4 }, { x: 2, y: 0.45, z: 1.5 });
  physics.addStaticBox({ x: 20, y: 0.7, z: -4 }, { x: 2, y: 0.7, z: 1.5 });
  for (const [x, reached] of [[0, true], [20, false]] as const) {
    const c = spawn(x);
    let peak = 0;
    for (let i = 0; i < 6; i++) {
      go(c, { moveY: 1, jump: true }, 40, () => { if (c.state.grounded) peak = Math.max(peak, c.position.y); });
      go(c, { moveY: 1 }, 5);
    }
    expect(peak > 0.85).toBe(reached);
  }
});

test('pushes a crate', () => {
  const crate = physics.addDynamicBox({ x: 0, y: 0.4, z: -2 }, { x: 0.4, y: 0.4, z: 0.4 }, 45);
  const c = spawn();
  go(c, { moveY: 1 }, 120);
  expect(crate.translation().z).toBeLessThan(-2.5);
});

test('finds standing room beside a wall but not inside it', () => {
  physics.addStaticBox({ x: 5, y: 2, z: 0 }, { x: 1, y: 2, z: 3 });
  const c = spawn();
  expect(c.standingRoom({ x: 5, y: 0, z: 0 }, c.body)).toBeNull();
  expect(c.standingRoom({ x: 3, y: 0, z: 0 }, c.body)?.y).toBeCloseTo(0.03, 1);
});
