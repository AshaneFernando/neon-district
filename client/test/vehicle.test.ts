import { beforeEach, describe, expect, test } from 'vitest';
import { VEHICLES, type DriveInput, type VehicleKind } from '@calder/shared';
import { Physics } from '../src/physics/physics.ts';
import { RIDE_HEIGHT, VehicleBody } from '../src/physics/vehicleBody.ts';

const KINDS: VehicleKind[] = ['hatchback', 'coupe', 'van'];
let physics: Physics;
beforeEach(async () => {
  physics = await Physics.create();
  physics.addStaticBox({ x: 0, y: -1, z: 0 }, { x: 3000, y: 1, z: 3000 });
  physics.step();
});
function go(car: VehicleBody, input: Partial<DriveInput> | null, seconds: number, each?: () => void): void {
  for (let i = 0; i < seconds * 60; i++) {
    car.tick(input && { throttle: 0, steer: 0, handbrake: false, ...input });
    physics.step();
    car.capture();
    each?.();
  }
}
const make = (kind: VehicleKind) => { const c = new VehicleBody(physics, kind, { x: 0, y: 0, z: 0 }, 0); go(c, null, 1.5); return c; };
const lean = (c: VehicleBody) => 1 - 2 * (c.rotation.x ** 2 + c.rotation.z ** 2);

describe.each(KINDS)('%s', (kind) => {
  test('rests level on its wheels and falls asleep', () => {
    const c = make(kind);
    expect(Math.abs(c.position.y - RIDE_HEIGHT)).toBeLessThan(0.03);
    expect(lean(c)).toBeGreaterThan(0.999);
    go(c, null, 4);
    expect(c.body.isSleeping()).toBe(true);
    expect(Math.hypot(c.position.x, c.position.z)).toBeLessThan(0.05);
  });
  test('accelerates straight to near its top speed', () => {
    const c = make(kind);
    go(c, { throttle: 1 }, 3);
    expect(c.speed).toBeGreaterThan(9);
    go(c, { throttle: 1 }, 40);
    const top = VEHICLES[kind].topSpeed;
    expect(c.speed).toBeGreaterThan(top * 0.88);
    expect(c.speed).toBeLessThan(top * 1.05);
    expect(Math.abs(c.position.x)).toBeLessThan(1);
  });
  test('brakes to a stop, then reverses', () => {
    const c = make(kind);
    go(c, { throttle: 1 }, 5);
    const z = c.position.z;
    let t = 0;
    while (c.speed > 0.5 && t < 6) { go(c, { throttle: -1 }, 1 / 60); t += 1 / 60; }
    expect(t).toBeLessThan(3.5);
    expect(c.position.z - z).toBeLessThan(45);
    go(c, { throttle: -1 }, 3);
    expect(c.speed).toBeLessThan(-4);
    expect(c.speed).toBeGreaterThan(-12);
  });
  test('turns the way it is steered and never rolls over', () => {
    for (const steer of [1, -1]) {
      const c = new VehicleBody(physics, kind, { x: steer * 500, y: 0, z: 0 }, 0);
      let flattest = 1;
      go(c, { throttle: 1 }, 4);
      go(c, { throttle: 1, steer }, 1);
      // Facing +Z, right is -X.
      expect(Math.sign(c.position.x - steer * 500)).toBe(-steer);
      go(c, { throttle: 1, steer }, 4, () => (flattest = Math.min(flattest, lean(c))));
      go(c, { throttle: 1, steer: -steer }, 2, () => (flattest = Math.min(flattest, lean(c))));
      expect(flattest).toBeGreaterThan(0.85);
    }
  });
  test('handbrake makes the back slide', () => {
    const angle = (handbrake: boolean, x: number) => {
      const c = new VehicleBody(physics, kind, { x, y: 0, z: 0 }, 0);
      go(c, { throttle: 1 }, 5);
      let most = 0;
      go(c, { throttle: 0.5, steer: 1, handbrake }, 1.2, () => {
        const v = c.body.linvel();
        const d = Math.atan2(v.x, v.z) - c.yaw;
        most = Math.max(most, Math.abs(Math.atan2(Math.sin(d), Math.cos(d))));
      });
      return most;
    };
    expect(angle(true, 800)).toBeGreaterThan(angle(false, 900) + 0.12);
  });
});

test('drives over a kerb', () => {
  physics.addStaticBox({ x: 0, y: 0.07, z: 40 }, { x: 20, y: 0.07, z: 20 });
  const c = make('hatchback');
  go(c, { throttle: 0.6 }, 5);
  expect(c.position.z).toBeGreaterThan(30);
  expect(lean(c)).toBeGreaterThan(0.98);
});
test('a wall stops it without passing through at top speed', () => {
  physics.addStaticBox({ x: 0, y: 3, z: 900 }, { x: 50, y: 3, z: 0.3 });
  const c = make('coupe');
  let hit = 0;
  go(c, { throttle: 1 }, 25, () => (hit = Math.max(hit, c.impact)));
  expect(c.position.z).toBeLessThan(900);
  expect(hit).toBeGreaterThan(10);
});
test('rights itself after landing on its roof', () => {
  const c = make('hatchback');
  c.body.setRotation({ x: 0, y: 0, z: 1, w: 0 }, true);
  c.body.setTranslation({ x: 0, y: 1.2, z: 0 }, true);
  go(c, null, 5);
  expect(lean(c)).toBeGreaterThan(0.95);
});
test('can be moved elsewhere and drive off normally', () => {
  const c = make('coupe');
  c.place({ x: 400, y: RIDE_HEIGHT + 0.05, z: 50 }, -Math.PI / 2);
  let highest = 0;
  go(c, { throttle: 1 }, 4, () => (highest = Math.max(highest, c.position.y)));
  expect(highest).toBeLessThan(RIDE_HEIGHT + 0.15);
  expect(c.position.x).toBeLessThan(380);
  expect(Math.abs(c.position.z - 50)).toBeLessThan(0.5);
});
