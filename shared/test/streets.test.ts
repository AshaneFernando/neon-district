import { describe, expect, test } from 'vitest';
import { deliveryPay, drivePath, generateCity, groundHeight, jobPlaces, lane, MISSIONS, nearestRoad, parseJobs, parseResult, route, streets, type Delivery, type Job } from '../src/index.ts';

const city = generateCity(), net = streets();
const onRoad = (p: { x: number; z: number }, slack = 0): boolean => city.roads.some((r) => (r.along === 'x' ? Math.abs(p.z - r.at) < r.width / 2 && p.x > r.from - slack && p.x < r.to + slack : Math.abs(p.x - r.at) < r.width / 2 && p.z > r.from - slack && p.z < r.to + slack));

describe('streets', () => {
  test('every junction is connected both ways, and every pavement can be reached', () => {
    for (const n of net.junctions) n.arms.forEach((m, d) => { if (m >= 0) expect(net.junctions[m]!.arms[(d + 2) % 4]).toBe(n.id); });
    const seen = new Set([0]), queue = [0];
    for (let c; (c = queue.pop()) !== undefined; ) for (const w of net.walksAt[c]!) {
      const { a, b } = net.walks[w]!, to = a === c ? b : a;
      if (!seen.has(to)) queue.push(to);
      seen.add(to);
    }
    expect(seen.size).toBe(net.corners.length);
  });
  test('lanes stay on the road, keep right, and clear every parked car', () => {
    for (const n of net.junctions) for (const m of n.arms) {
      if (m < 0) continue;
      const to = net.junctions[m]!, dx = Math.sign(to.x - n.x), dz = Math.sign(to.z - n.z);
      for (const p of lane(n.id, m)) {
        expect(onRoad(p, 5)).toBe(true);
        expect((p.x - n.x) * -dz + (p.z - n.z) * dx).toBeGreaterThan(1);
        for (const c of city.parking) if (Math.hypot(c.x - p.x, c.z - p.z) < 3) expect(dx ? Math.abs(c.z - p.z) : Math.abs(c.x - p.x)).toBeGreaterThan(1.95);
      }
    }
  });
  test('people keep to pavements and never walk through buildings, lamps or trees', () => {
    for (const w of net.walks) {
      const a = net.corners[w.a]!, b = net.corners[w.b]!;
      for (let t = 0; t <= 1; t += 1.5 / w.length) {
        const x = a.x + (b.x - a.x) * t, z = a.z + (b.z - a.z) * t;
        if (!w.crossing) expect(onRoad({ x, z })).toBe(false);
        expect(city.buildings.some((q) => x > q.x0 - 0.5 && x < q.x1 + 0.5 && z > q.z0 - 0.5 && z < q.z1 + 0.5)).toBe(false);
        expect(city.props.filter((p) => p.kind !== 'crane' && Math.abs(p.x - x) < 1 && Math.hypot(p.x - x, p.z - z) < (p.kind === 'bench' ? 0.8 : 0.55))).toEqual([]);
      }
    }
  });
  test('routes follow roads, are never shorter than possible, and need not turn round', () => {
    const from = { x: 1, z: 94 }, to = { x: -300, z: -270 }, r = route(from, to);
    expect(r.length).toBeGreaterThanOrEqual(Math.abs(to.x - from.x) + Math.abs(to.z - from.z) - 25);
    r.points.forEach((p) => expect(nearestRoad(p).distance).toBeLessThan(0.01));
    const { a, b } = nearestRoad(from);
    for (const ahead of [a, b]) expect(route(from, to, ahead).via[0]).toBe(ahead);
    expect(route(from, { x: 40, z: 104 }).via).toEqual([]);
  });
});

describe('missions', () => {
  test('there are six deliveries and four races, on level ground, apart from each other', () => {
    expect(MISSIONS.filter((m) => m.kind === 'delivery')).toHaveLength(6);
    expect(MISSIONS.filter((m) => m.kind === 'race')).toHaveLength(4);
    const places = jobPlaces();
    places.forEach((p, i) => {
      for (const s of [p.start, ...p.stops]) expect(groundHeight(s.z - 4)).toBe(groundHeight(s.z + 4));
      expect(p.limit).toBeGreaterThan(20);
      places.slice(i + 1).forEach((q) => expect(Math.hypot(p.start.x - q.start.x, p.start.z - q.start.z)).toBeGreaterThan(20));
      expect(city.parking.some((c) => c.kind === MISSIONS[i]!.car && Math.hypot(c.x - p.start.x, c.z - p.start.z) < 15)).toBe(true);
    });
  });
  test('race routes join up and pass every checkpoint in order', () => {
    jobPlaces().forEach((p, i) => {
      if (MISSIONS[i]!.kind !== 'race') return;
      for (let k = 0; k + 1 < p.via.length; k++) expect(net.junctions[p.via[k]!]!.arms).toContain(p.via[k + 1]);
      const path = drivePath(p.via);
      let at = 0;
      for (const c of p.checkpoints) {
        at = path.findIndex((q, k) => k >= at && Math.hypot(q.x - c.x, q.z - c.z) < 12);
        expect(at).toBeGreaterThanOrEqual(0);
      }
    });
  });
  test('pay rewards speed and care', () => {
    const m = MISSIONS[2] as Delivery;
    expect(deliveryPay(m, 0, 60, 1)).toBe(m.pay);
    expect(deliveryPay(m, 30, 60, 1)).toBeGreaterThan(m.pay);
    expect(deliveryPay(m, 0, 60, 0.5)).toBeLessThan(m.pay);
    expect(deliveryPay(m, 999, 60, 1)).toBeLessThanOrEqual(m.pay * 1.5 + 5);
  });
  test('job messages are checked', () => {
    const job: Job = { n: 1, owner: 2, phase: 'run', end: 900, stage: 0, cargo: 1, racers: [{ id: 2, car: -1, next: 0, place: 0 }] };
    expect(parseJobs([job])).toEqual([job]);
    for (const bad of [{ n: 99 }, { owner: -1 }, { phase: 'x' }, { cargo: 2 }, { racers: [{ id: 1 }] }, { end: 'x' }]) expect(parseJobs([{ ...job, ...bad }])).toBeNull();
    expect(parseJobs('x')).toBeNull();
    const result = { n: 0, who: 1, end: 'done', pay: 100, place: 0, seconds: 40 };
    expect(parseResult(result)).toEqual(result);
    expect(parseResult({ ...result, pay: 1e9 })).toBeNull();
    expect(parseResult(null)).toBeNull();
  });
});
