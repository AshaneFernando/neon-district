import { describe, expect, test } from 'vitest';
import { createCombat, emptyInput, encodeInput, encodeSnapshot, LOCOMOTION } from '@calder/shared';
import type { ClientRole } from '../src/net/client.ts';
import type { World } from '../src/sim/world.ts';
import { NetSim, roster, type Peer } from './netsim.ts';

const GOOD = { delay: 15, jitter: 5, loss: 0 };
/** 150 ms round trip with 3% loss: the target in PLAN.md. */
const POOR = { delay: 65, jitter: 20, loss: 0.03 };
type P3 = { x: number; y: number; z: number };
const gap = (a: P3, b: P3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const feet = (w: World, id: number) => ({ ...w.players.get(id)!.body.position });
const shown = (w: World, id: number) => { const b = w.players.get(id)!.body; return { x: b.position.x + b.offset.x, y: b.position.y + b.offset.y, z: b.position.z + b.offset.z }; };
const byCar = (w: World, id: number, car: number) => { const c = w.cars[car]!.position; w.place(w.players.get(id)!, { x: c.x, y: 0.2, z: c.z - 1.7, yaw: 0 }); };
/** The coupe beside the first spawn point. */
const COUPE = -3;
async function room(net = GOOD, guests = 1): Promise<{ sim: NetSim; host: Peer; guest: Peer; all: Peer[]; coupe: number }> {
  const sim = new NetSim(net);
  const host = await sim.host();
  const all = [host];
  for (let i = 0; i < guests; i++) all.push(await sim.join(i + 2));
  sim.run(1.5);
  return { sim, host, guest: all[1]!, all, coupe: host.world.city.parking.length + COUPE };
}

describe.each([['good', GOOD], ['poor', POOR]])('on a %s connection', (_, net) => {
  test('walking and jumping feel instant, look smooth, and agree with the host', async () => {
    const { sim, host, guest } = await room(net);
    const start = feet(guest.world, 2);
    guest.input = { moveY: 1, yaw: Math.PI / 2 };
    sim.run(1 / 30);
    expect(gap(feet(guest.world, 2), start)).toBeGreaterThan(0.001);
    let last = shown(guest.world, 2), biggest = 0, n = 0;
    sim.run(4, () => {
      if (n++ === 60) guest.input = { moveY: 1, yaw: Math.PI, jump: true };
      if (n === 70) guest.input = { moveX: 1, yaw: Math.PI };
      const at = shown(guest.world, 2);
      biggest = Math.max(biggest, gap(at, last));
      last = at;
    }, guest);
    expect(biggest).toBeLessThan(0.13);
    guest.input = {};
    sim.run(1.5);
    expect(gap(feet(guest.world, 2), feet(host.world, 2))).toBeLessThan(0.03);
    expect(gap(feet(host.world, 2), start)).toBeGreaterThan(4);
  });
  test('driving stays close to the host and never jumps', async () => {
    const { sim, host, guest, coupe } = await room(net);
    byCar(host.world, 2, coupe);
    sim.run(0.5);
    guest.input = { use: true };
    sim.run(1);
    expect(guest.role.me.car).toBe(coupe);
    expect(host.world.players.get(2)!.car).toBe(coupe);
    const mine = guest.world.cars[coupe]!, theirs = host.world.cars[coupe]!;
    const start = mine.position.clone();
    let n = 0, jump = 0, worst = 0;
    const at = () => mine.position.clone().add(mine.offset);
    let last = at();
    guest.input = { moveY: 1 };
    sim.run(6, () => {
      if (++n === 150) guest.input = { moveY: 1, moveX: 0.12 };
      if (n === 190) guest.input = { moveY: 0.6, moveX: -0.12 };
      if (n === 230) guest.input = { moveY: -1 };
      const now = at();
      jump = Math.max(jump, Math.abs(now.distanceTo(last) - Math.abs(mine.speed) / 60));
      worst = Math.max(worst, (guest.role as ClientRole).correction);
      last = now;
    }, guest);
    expect(theirs.position.distanceTo(start)).toBeGreaterThan(20);
    console.log('own car: jump', jump.toFixed(3), 'correction', worst.toFixed(3));
    expect(jump).toBeLessThan(0.2);
    expect(worst).toBeLessThan(1.5);
    guest.input = {};
    sim.run(4);
    expect(mine.position.distanceTo(theirs.position)).toBeLessThan(0.15);
    guest.input = { use: true };
    sim.run(1);
    expect(guest.role.me.car).toBe(-1);
    expect(gap(feet(guest.world, 2), feet(host.world, 2))).toBeLessThan(0.05);
  });
  test('another player and their car are seen moving smoothly', async () => {
    const { sim, host, guest, coupe } = await room(net);
    host.input = { moveY: 1, yaw: Math.PI / 2 };
    let last = feet(guest.world, 1), biggest = 0;
    sim.run(3, () => { const at = feet(guest.world, 1); biggest = Math.max(biggest, gap(at, last)); last = at; }, guest);
    expect(biggest).toBeLessThan((LOCOMOTION.runSpeed / 60) * 1.4);
    host.input = {};
    sim.run(1);
    expect(gap(feet(guest.world, 1), feet(host.world, 1))).toBeLessThan(0.05);

    byCar(host.world, 1, coupe);
    sim.run(0.5);
    host.input = { use: true };
    sim.run(1);
    expect(guest.world.players.get(1)!.car).toBe(coupe);
    const seen = guest.world.cars[coupe]!;
    host.input = { moveY: 1 };
    let from = seen.position.clone(), jerk = 0;
    sim.run(3, () => { jerk = Math.max(jerk, Math.abs(seen.position.distanceTo(from) - Math.abs(seen.speed) / 60)); from = seen.position.clone(); }, guest);
    console.log('remote car jerk', jerk.toFixed(3));
    expect(jerk).toBeLessThan(0.3);
    const real = host.world.cars[coupe]!;
    host.input = { moveY: -1 };
    for (let i = 0; i < 200 && real.speed > 0.5; i++) sim.run(1 / 60);
    host.input = {};
    sim.run(0.5);
    host.input = { use: true };
    sim.run(3);
    expect(seen.remote).toBe(false);
    expect(seen.position.distanceTo(host.world.cars[coupe]!.position)).toBeLessThan(0.15);
  });
});

test('two players reaching for one car: only one gets it, on every screen', async () => {
  const { sim, host, all, coupe } = await room(POOR, 2);
  for (const id of [2, 3]) byCar(host.world, id, coupe);
  sim.run(0.5);
  all[1]!.input = { use: true };
  all[2]!.input = { use: true };
  sim.run(1.5);
  const drivers = all.map((p) => p.world.driverOf(coupe)?.id);
  expect(drivers[0]).toBeDefined();
  expect(new Set(drivers).size).toBe(1);
  expect([2, 3].filter((id) => host.world.players.get(id)!.car === coupe)).toHaveLength(1);
});

test('a car knocks people aside instead of stopping dead or passing through', async () => {
  const { sim, host, guest, coupe } = await room();
  byCar(host.world, 1, coupe);
  host.input = { use: true };
  sim.run(0.5);
  const car = host.world.cars[coupe]!;
  host.world.place(host.world.players.get(2)!, { x: car.position.x - 14, y: 0.05, z: car.position.z + 0.3, yaw: 0 });
  const z = car.position.z;
  host.input = { moveY: 1 };
  sim.run(3);
  expect(Math.abs(car.speed)).toBeGreaterThan(10);
  expect(Math.abs(feet(host.world, 2).z - z)).toBeGreaterThan(1);
  expect(feet(host.world, 2).y).toBeLessThan(0.5);
  host.input = {};
  sim.run(1);
  expect(gap(feet(guest.world, 2), feet(host.world, 2))).toBeLessThan(0.05);
});

describe('a dishonest player', () => {
  test('cannot move faster by sending more', async () => {
    const { sim, host, guest } = await room();
    guest.online = false;
    const start = feet(host.world, 2);
    let n = 1000;
    const frame = { ...emptyInput(), moveY: 1, moveX: 1, yaw: Math.PI / 2, sprint: true };
    sim.run(2, () => { for (let i = 0; i < 10; i++) host.role.receive(2, encodeInput({ epoch: 1, last: (n += 8), view: 0, frames: Array(8).fill(frame) })); });
    expect(gap(feet(host.world, 2), start)).toBeLessThan(LOCOMOTION.sprintSpeed * 2 * 1.02);
  });
  test('cannot move by sending positions, impersonate anyone, or act before joining', async () => {
    const { sim, host, guest } = await room(GOOD, 2);
    const third = sim.peers[2]!;
    const fake = encodeSnapshot({ epoch: 1, tick: 1e6, ack: 0, slack: 0, hours: 1, self: { id: 3, car: -1, x: 400, y: 0, z: 0, vx: 0, vy: 0, vz: 0, facing: 0, grounded: true, sinceGrounded: 0, jumpQueued: 0, jumpHeld: false, weapon: 'fists', health: 100, pitch: 0, aiming: false, reloading: false, down: false, knockedOut: false, passive: false, protected: false, combat: createCombat() }, pvp: true, pickups: 0, targets: 0, drops: [], effects: [], fighters: [], folk: null, players: [], cars: [] });
    host.role.receive(2, fake);
    third.role.receive(2, fake);
    sim.run(0.3);
    expect(feet(host.world, 2).x).toBeLessThan(100);
    expect(feet(third.world, 3).x).toBeLessThan(100);
    host.role.receive(2, JSON.stringify({ t: 'chat', from: 1, text: 'I am the host' }));
    sim.run(0.3);
    expect(third.chat).toEqual([[2, 'I am the host']]);
    host.role.receive(9, encodeInput({ epoch: 1, last: 1, view: 0, frames: [emptyInput()] }));
    host.role.receive(9, '{"t":"chat","from":1,"text":"hi"}');
    expect(host.world.players.has(9)).toBe(false);
    for (let i = 0; i < 50; i++) host.role.receive(2, JSON.stringify({ t: 'chat', from: 0, text: `spam ${i}` }));
    sim.run(0.3);
    expect(third.chat.length).toBeLessThan(7);
    expect(guest.role.kind).toBe('client');
  });
});

test('chat reaches everyone, filtered', async () => {
  const { sim, all } = await room(GOOD, 2);
  all[1]!.role.say('hello fuck');
  all[0]!.role.say('welcome');
  sim.run(0.5);
  for (const p of all) expect([...p.chat].sort()).toEqual([[1, 'welcome'], [2, 'hello ***']]);
});

test('a player stuck on a frozen connection stops, then recovers', async () => {
  const { sim, host, guest } = await room();
  guest.input = { moveY: 1, yaw: Math.PI / 2 };
  sim.run(1);
  guest.online = false;
  sim.run(2);
  const stopped = feet(host.world, 2);
  sim.run(1);
  expect(gap(feet(host.world, 2), stopped)).toBeLessThan(0.01);
  guest.online = true;
  sim.run(1);
  guest.input = {};
  sim.run(1);
  expect(gap(feet(guest.world, 2), feet(host.world, 2))).toBeLessThan(0.03);
});

test('the room survives losing its host, with everyone and every car in place', async () => {
  const { sim, host, all, coupe } = await room(POOR, 3);
  byCar(host.world, 3, coupe);
  sim.run(0.5);
  all[2]!.input = { use: true };
  sim.run(1);
  all[2]!.input = { moveY: 0.5 };
  sim.run(2);
  host.online = false;
  sim.run(1);
  const before = all[2]!.world.cars[coupe]!.position.clone(), walker = feet(all[3]!.world, 4);
  const next = all[1]!;
  sim.promote(next, 2);
  (next.role as unknown as { removeGuest(id: number): void }).removeGuest(1);
  for (const p of [all[2]!, all[3]!]) sim.follow(p, 2, 2);
  all[2]!.input = {};
  sim.run(3);
  expect(roster(next.role).map((r) => r.id)).toEqual([2, 3, 4]);
  for (const p of all.slice(1)) {
    expect([...p.world.players.keys()].sort()).toEqual([2, 3, 4]);
    expect(p.world.players.get(3)!.car).toBe(coupe);
    expect(p.world.cars[coupe]!.position.distanceTo(next.world.cars[coupe]!.position)).toBeLessThan(0.3);
    expect(gap(feet(p.world, 4), walker)).toBeLessThan(0.1);
  }
  expect(next.world.cars[coupe]!.position.distanceTo(before)).toBeLessThan(30);
  all[2]!.input = { use: true };
  sim.run(1);
  expect(next.world.players.get(3)!.car).toBe(-1);
});

test('eight players driving stay under 1 Mbps of host upload', async () => {
  const { sim, host, all } = await room(GOOD, 7);
  const cars = host.world.cars;
  all.forEach((p, i) => { const c = cars[i]!; host.world.place(host.world.players.get(p.id)!, { x: c.position.x, y: 0.2, z: c.position.z, yaw: 0 }); host.world.seat(host.world.players.get(p.id)!, i); });
  sim.run(1);
  all.forEach((p) => (p.input = { moveY: 0.6, moveX: 0.3 }));
  const before = (host.role as unknown as { sent: number }).sent;
  sim.run(3);
  const mbps = (((host.role as unknown as { sent: number }).sent - before) * 8) / 3 / 1e6;
  console.log(`host upload with 8 drivers: ${mbps.toFixed(2)} Mbps`);
  expect(mbps).toBeLessThan(1);
  for (const p of all) expect(p.role.me.car).toBeGreaterThanOrEqual(0);
}, 30_000);
