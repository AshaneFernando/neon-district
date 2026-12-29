import { expect, test } from 'vitest';
import { CITY, emptyInput, generateCity, groundHeight } from '@calder/shared';
import { addCityColliders } from '../src/city/cityView.ts';
import { CharacterBody, Physics } from '../src/physics/physics.ts';
import { VehicleBody } from '../src/physics/vehicleBody.ts';

const city = generateCity();
const physics = await Physics.create();
addCityColliders(physics, city);
physics.step();

/** Drives along a road by steering at a point ahead, like a careful player. */
function drive(axis: 'x' | 'z', at: number, from: number, to: number) {
  const dir = Math.sign(to - from), lane = axis === 'x' ? at + dir * 2.2 : at - dir * 2.2;
  const start = axis === 'x' ? { x: from, y: groundHeight(lane), z: lane } : { x: lane, y: groundHeight(from), z: from };
  const car = new VehicleBody(physics, 'hatchback', start, axis === 'x' ? (dir * Math.PI) / 2 : dir > 0 ? 0 : Math.PI);
  let lowest = Infinity, t = 0;
  const along = () => (axis === 'x' ? car.position.x : car.position.z);
  for (; t < 90 * 60 && (to - along()) * dir > 0; t++) {
    const target = axis === 'x' ? Math.atan2(dir * 12, lane - car.position.z) : Math.atan2(lane - car.position.x, dir * 12);
    const error = Math.atan2(Math.sin(target - car.yaw), Math.cos(target - car.yaw));
    car.tick({ throttle: car.speed < 20 ? 0.8 : 0, steer: Math.max(-1, Math.min(1, -error * 3)), handbrake: false });
    physics.step();
    car.capture();
    lowest = Math.min(lowest, car.position.y - groundHeight(car.position.z));
  }
  physics.world.removeRigidBody(car.body);
  return { arrived: (to - along()) * dir <= 0, lowest };
}

// Each drive simulates up to a minute and a half, which needs longer than the default limit on slow machines.
test.each([['x', 104, -450, 440], ['z', 84, -455, 380], ['z', 196, 295, -455], ['x', -462, 440, -450]] as const)('drives along %s at %i from %i to %i without falling through', (axis, at, from, to) => {
  const r = drive(axis, at, from, to);
  expect(r.arrived).toBe(true);
  expect(r.lowest).toBeGreaterThan(0.2);
}, 60_000);

test('every spawn point stands on solid ground', () => {
  for (const s of city.spawns) {
    const c = new CharacterBody(physics, s, s.yaw);
    for (let i = 0; i < 40; i++) { c.tick(emptyInput()); physics.step(); }
    expect(c.state.grounded).toBe(true);
    expect(Math.abs(c.position.y - s.y)).toBeLessThan(0.2);
    physics.world.removeRigidBody(c.body);
  }
});

test('the whole district has solid ground', () => {
  const down = { x: 0, y: -1, z: 0 };
  const probe = new CharacterBody(physics, { x: 0, y: 200, z: 0 }, 0);
  for (let x = -CITY.half + 2; x < CITY.half; x += 9) {
    for (let z = -CITY.half + 2; z < CITY.quay; z += 9) expect(physics.sweep({ x, y: 120, z }, down, 200, 0.1, probe.body)).toBeLessThan(121);
  }
});
