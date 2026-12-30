import { describe, expect, test } from 'vitest';
import { groundHeight, isRival, jobPlaces, RIVAL_ID } from '@calder/shared';
import type { HostRole } from '../src/net/host.ts';
import { Bot } from './bot.ts';
import { NetSim, type Peer } from './netsim.ts';

const BUSY = { cars: 14, people: 24 };
const GOOD = { delay: 40, jitter: 10, loss: 0.01 };
const toStart = (host: Peer, id: number, n: number): void => {
  const { start, yaw } = jobPlaces()[n]!, side = id * 0.7;
  host.world.place(host.world.players.get(id)!, { x: start.x + side, y: groundHeight(start.z) + 0.2, z: start.z, yaw });
};

describe('job rules', () => {
  test('nobody can start a job from elsewhere, start two, or be paid for asking', async () => {
    const sim = new NetSim(), host = await sim.host(), guest = await sim.join(2);
    sim.run(0.5);
    guest.role.startJob(false);
    guest.role.startJob(true);
    host.role.receive(2, JSON.stringify({ t: 'result', result: { n: 9, who: 2, end: 'done', pay: 9999, place: 1, seconds: 1 } }));
    host.role.receive(2, JSON.stringify({ t: 'jobs', tick: 1, jobs: [] }));
    sim.run(0.5);
    expect(host.role.jobs).toEqual([]);
    expect(host.world.players.get(2)!.combat.cash).toBe(100);
    toStart(host, 2, 0);
    sim.run(0.5);
    for (let i = 0; i < 2; i++) guest.role.startJob(false);
    sim.run(2);
    sim.run(0.5);
    expect(host.role.jobs).toHaveLength(1);
    guest.role.quitJob();
    sim.run(0.5);
    expect(guest.role.jobs).toEqual([]);
    expect(guest.results).toMatchObject([{ who: 2, end: 'quit', pay: 0 }]);
  });
  test('running out of time fails the job, and it can be tried again at once', async () => {
    const sim = new NetSim(), host = await sim.host();
    toStart(host, 1, 1);
    host.role.startJob(false);
    sim.run(jobPlaces()[1]!.limit + 1);
    expect(host.results).toMatchObject([{ end: 'late', pay: 0 }]);
    host.world.place(host.role.me, { x: 1, y: 0.3, z: 94, yaw: 0 });
    host.role.startJob(true);
    expect(host.role.jobs).toHaveLength(1);
    const { start } = jobPlaces()[1]!, at = host.role.me.body.position;
    expect(Math.hypot(at.x - start.x, at.z - start.z)).toBeLessThan(6);
  }, 20_000);
  test('knocks break fragile goods', async () => {
    const sim = new NetSim(), host = await sim.host();
    toStart(host, 1, 2);
    host.role.startJob(false);
    const i = host.world.nearestCar(host.world.cars.reduce((a, b) => (Math.hypot(b.position.x - jobPlaces()[2]!.start.x, b.position.z - jobPlaces()[2]!.start.z) < Math.hypot(a.position.x - jobPlaces()[2]!.start.x, a.position.z - jobPlaces()[2]!.start.z) ? b : a)).position);
    host.world.seat(host.role.me, i);
    sim.run(0.5);
    host.world.cars[i]!.body.setLinvel({ x: 0, y: 0, z: -18 }, true);
    sim.run(3);
    expect(host.role.jobs[0]?.cargo ?? 0).toBeLessThan(0.9);
  });
  test('a race waits for friends, holds everyone on the grid, and carries on when one leaves', async () => {
    const sim = new NetSim(), host = await sim.host(), guest = await sim.join(2);
    sim.run(0.5);
    for (const id of [1, 2]) toStart(host, id, 6);
    sim.run(0.3);
    host.role.startJob(false);
    sim.run(3);
    guest.role.startJob(false);
    sim.run(0.3);
    expect(guest.role.jobs[0]).toMatchObject({ phase: 'gather', racers: [{ id: 1 }, { id: 2 }] });
    sim.run(10);
    expect(guest.role.jobs[0]).toMatchObject({ phase: 'count' });
    expect(guest.role.jobs[0]!.racers).toHaveLength(4);
    const x = guest.world.where(guest.role.me).x;
    sim.run(1, () => (guest.input = { moveY: 1 }));
    expect(Math.abs(guest.world.where(guest.role.me).x - x)).toBeLessThan(0.5);
    host.role.quitJob();
    sim.run(5, () => (guest.input = { moveY: 1 }));
    expect(guest.role.jobs[0]).toMatchObject({ phase: 'run', owner: 2 });
    expect(Math.abs(guest.world.where(guest.role.me).x - x)).toBeGreaterThan(8);
  });
  test('jobs, traffic and rival racers survive losing the host', async () => {
    const sim = new NetSim(GOOD), host = await sim.host(BUSY), two = await sim.join(2), three = await sim.join(3);
    sim.run(1);
    toStart(host, 2, 7);
    toStart(host, 3, 0);
    sim.run(1);
    two.role.startJob(false);
    three.role.startJob(false);
    sim.run(26);
    expect(two.role.jobs).toHaveLength(2);
    const race = structuredClone(two.role.jobs.find((j) => j.n === 7)!), left = race.end - two.role.time;
    const cars = race.racers.filter((r) => !r.id).map((r) => two.world.cars[r.car]!.position.clone());
    host.online = false;
    sim.promote(two, 2, BUSY);
    sim.follow(three, 2, 2);
    sim.run(3);
    const now = three.role.jobs.find((j) => j.n === 7)!;
    expect(now).toMatchObject({ phase: 'run', owner: 2 });
    expect(Math.abs(now.end - three.role.time - (left - 180))).toBeLessThan(90);
    expect(three.role.jobs.some((j) => j.n === 0 && j.owner === 3)).toBe(true);
    race.racers.filter((r) => !r.id).forEach((r, i) => {
      const p = two.world.cars[r.car]!.position;
      expect(p.distanceTo(cars[i]!)).toBeGreaterThan(5);
      expect(p.distanceTo(cars[i]!)).toBeLessThan(90);
    });
    expect([...two.role.walkers].length).toBeGreaterThan(5);
  }, 60_000);
});

describe('the living city', () => {
  test('guests see the same traffic and people as the host', async () => {
    const sim = new NetSim(GOOD), host = await sim.host(BUSY), guest = await sim.join(2);
    sim.run(25);
    const near = host.world.cars.flatMap((c, i) => (c.npc && Math.hypot(c.position.x, c.position.z - 94) < 110 ? [i] : []));
    expect(near.length).toBeGreaterThan(1);
    for (const i of near) expect(guest.world.cars[i]!.position.distanceTo(host.world.cars[i]!.position)).toBeLessThan(5);
    host.world.cars.forEach((c, i) => { if (c.spare && c.gone) expect(guest.world.cars[i]!.gone).toBe(true); });
    const people = new Map([...host.role.walkers].map((w) => [w.n, w]));
    const seen = [...guest.role.walkers];
    expect(seen.length).toBeGreaterThan(5);
    for (const w of seen) if (people.has(w.n)) expect(Math.hypot(w.x - people.get(w.n)!.x, w.z - people.get(w.n)!.z)).toBeLessThan(1.5);
    expect(sim.bytes / 26 / 1000).toBeLessThan(40);
  }, 30_000);
  test('people flee shots, fall when hit, and always get up again', async () => {
    const sim = new NetSim(), host = await sim.host({ cars: 0, people: 24 });
    host.world.place(host.role.me, { x: -200, y: 0.3, z: 206, yaw: 0 });
    sim.run(8);
    const w = [...host.role.walkers].sort((a, b) => Math.hypot(a.x + 200, a.z - 206) - Math.hypot(b.x + 200, b.z - 206))[0]!;
    host.world.place(host.role.me, { x: w.x + 1.1, y: w.y + 0.2, z: w.z, yaw: 0 });
    sim.run(0.1);
    host.input = { kick: true, yaw: Math.PI / 2 };
    sim.run(0.6, () => (host.input = { ...host.input, yaw: Math.atan2(host.role.me.body.position.x - w.x, host.role.me.body.position.z - w.z) }));
    expect(w.state).toBe('down');
    expect([...host.role.walkers].some((o) => o !== w && o.state === 'run') || [...host.role.walkers].every((o) => o === w || Math.hypot(o.x - w.x, o.z - w.z) > 30)).toBe(true);
    sim.run(5);
    expect(w.state).not.toBe('down');
  }, 30_000);
  test('taking a car from traffic leaves its driver on the pavement', async () => {
    const sim = new NetSim(GOOD), host = await sim.host({ cars: 14, people: 6 }), guest = await sim.join(2);
    sim.run(6);
    const i = host.world.cars.findIndex((c) => c.npc), car = host.world.cars[i]!;
    car.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    const side = car.toWorld(car.spec.width / 2 + 0.7, 0.1, 0);
    host.world.place(host.world.players.get(2)!, { x: side.x, y: side.y, z: side.z, yaw: car.yaw });
    sim.run(0.15, () => car.body.setLinvel({ x: 0, y: 0, z: 0 }, true));
    guest.input = { use: true };
    sim.run(0.4, () => { if (car.npc) car.body.setLinvel({ x: 0, y: 0, z: 0 }, true); });
    expect(host.world.players.get(2)!.car).toBe(i);
    expect(car.npc).toBe(false);
    sim.run(3, () => (guest.input = { moveY: 0.7 }));
    expect(guest.world.players.get(2)!.car).toBe(i);
    expect(guest.world.cars[i]!.remote).toBe(false);
    expect(guest.world.cars[i]!.position.distanceTo(car.position)).toBeLessThan(6);
    expect(Math.abs(car.speed)).toBeGreaterThan(2);
  }, 30_000);
  test('rival couriers fight back, can be beaten with player fights off, and leave cash', async () => {
    const sim = new NetSim(), host = await sim.host();
    (host.role as HostRole).setPvp(false);
    const place = jobPlaces()[4]!, stop = place.stops[0]!;
    toStart(host, 1, 4);
    host.role.startJob(false);
    host.world.place(host.role.me, { x: stop.x - 20, y: 0.2, z: stop.z, yaw: 0 });
    sim.run(1.5);
    const rivals = [...host.world.players.values()].filter((p) => isRival(p.id));
    expect(rivals).toHaveLength(2);
    expect(rivals[0]!.id).toBeGreaterThanOrEqual(RIVAL_ID);
    sim.run(6);
    // Standing in the open hurts, but leaves time to react.
    expect(host.role.me.combat.health).toBeLessThan(100);
    expect(host.role.me.combat.health).toBeGreaterThan(20);
    expect(host.role.scoreList).toHaveLength(1);
    Object.assign(host.role.me.combat, { owned: 15, weapon: 'rifle', rifleAmmo: 30, rifleSpare: 120 });
    sim.run(25, () => {
      const me = host.role.me, foe = [...host.world.players.values()].find((p) => isRival(p.id) && !p.combat.knockedOut);
      me.combat.health = 100;
      if (!foe) return void (host.input = {});
      const a = host.world.muzzleLine(me, me.body.state.facing + Math.PI), b = foe.body.position;
      const far = Math.hypot(b.x - a.x, b.z - a.z);
      host.input = { yaw: Math.atan2(a.x - b.x, a.z - b.z), pitch: Math.atan2(b.y + 1.1 - a.y, far), aim: true, fire: true, moveY: far > 15 ? 1 : 0 };
    });
    expect([...host.world.players.keys()]).toEqual([1]);
    expect(host.out.filter((o) => isRival(o[0]))).toHaveLength(2);
    expect(host.results).toEqual([]);
    expect(host.role.me.combat.cash + host.role.drops.reduce((s, d) => s + d.amount, 0)).toBeGreaterThan(150);
    expect(host.role.scoreList[0]!.knockouts).toBe(2);
  }, 30_000);
});

describe('race starts', () => {
  test.each([6, 7, 8, 9])('race %i gets away without a jam, even with a car waiting by the line', async (n) => {
    const sim = new NetSim(), host = await sim.host(BUSY);
    toStart(host, 1, n);
    sim.run(1);
    host.role.startJob(false);
    const bot = new Bot(host, n), fastest = new Map<number, number>();
    sim.run(8, () => {
      bot.act();
      for (const r of host.role.jobs[0]?.racers ?? []) { const car = r.id ? host.role.me.car : r.car; fastest.set(car, Math.max(fastest.get(car) ?? 0, host.world.cars[car]?.speed ?? 0)); }
    });
    fastest.delete(-1);
    expect(fastest.size).toBe(4);
    for (const v of fastest.values()) expect(v).toBeGreaterThan(12);
  }, 30_000);
  test('eight players each get their own place on the grid', async () => {
    const sim = new NetSim(), host = await sim.host(BUSY), guests: Peer[] = [];
    for (let id = 2; id <= 8; id++) guests.push(await sim.join(id));
    sim.run(1);
    for (let id = 1; id <= 8; id++) toStart(host, id, 6);
    sim.run(0.5);
    for (const g of [host, ...guests]) g.role.startJob(false);
    // Everyone has twelve seconds to join, then waits on the grid.
    sim.run(13.5);
    expect(host.role.jobs[0]).toMatchObject({ n: 6, phase: 'count' });
    const cars = [...host.world.players.values()].filter((p) => !isRival(p.id)).map((p) => p.car);
    expect(new Set(cars).size).toBe(8);
    expect(cars).not.toContain(-1);
    for (const a of cars) for (const b of cars) if (a < b) expect(Math.hypot(host.world.cars[a]!.position.x - host.world.cars[b]!.position.x, host.world.cars[a]!.position.z - host.world.cars[b]!.position.z)).toBeGreaterThan(4);
  }, 60_000);
});
