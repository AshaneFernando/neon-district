import { expect, test } from 'vitest';
import { CITY, generateCity, groundHeight, type Rect } from '../src/index.ts';

const city = generateCity();
const overlap = (a: Rect, b: Rect) => a.x0 < b.x1 - 1e-6 && b.x0 < a.x1 - 1e-6 && a.z0 < b.z1 - 1e-6 && b.z0 < a.z1 - 1e-6;
const roadRect = (r: (typeof city.roads)[number]): Rect => r.along === 'x' ? { x0: r.from, x1: r.to, z0: r.at - r.width / 2, z1: r.at + r.width / 2 } : { x0: r.at - r.width / 2, x1: r.at + r.width / 2, z0: r.from, z1: r.to };
const contains = (r: Rect, x: number, z: number, m = 0) => x > r.x0 - m && x < r.x1 + m && z > r.z0 - m && z < r.z1 + m;

test('is a full district of about one square kilometre', () => {
  expect(city.buildings.length).toBeGreaterThan(300);
  expect(city.parking.length).toBeGreaterThan(20);
  for (const kind of ['hatchback', 'coupe', 'van']) expect(city.parking.some((p) => p.kind === kind)).toBe(true);
});
test('buildings stay off the roads and off each other', () => {
  const roads = city.roads.map(roadRect);
  for (const [i, b] of city.buildings.entries()) {
    expect(roads.some((r) => overlap(b, r))).toBe(false);
    for (let j = i + 1; j < city.buildings.length; j++) expect(overlap(b, city.buildings[j]!)).toBe(false);
  }
});
test('blocks never cover a road', () => {
  const roads = city.roads.map(roadRect);
  for (const b of city.blocks) for (const r of roads) expect(overlap(b, r)).toBe(false);
});
test('spawns, parked cars and lamps are clear of buildings', () => {
  for (const p of [...city.spawns, ...city.parking, ...city.props.filter((q) => q.kind === 'lamp')]) expect(city.buildings.some((b) => contains(b, p.x, p.z, 0.6))).toBe(false);
});
test('parked cars are on a road and spaced apart', () => {
  const roads = city.roads.map(roadRect);
  for (const [i, p] of city.parking.entries()) {
    expect(roads.some((r) => contains(r, p.x, p.z))).toBe(true);
    for (const q of city.parking.slice(i + 1)) expect(Math.hypot(p.x - q.x, p.z - q.z)).toBeGreaterThan(6);
  }
});
test('every road can be reached from every other', () => {
  const rects = city.roads.map(roadRect);
  const seen = new Set([0]);
  for (const i of seen) rects.forEach((r, j) => { if (overlap(rects[i]!, { x0: r.x0 - 0.1, x1: r.x1 + 0.1, z0: r.z0 - 0.1, z1: r.z1 + 0.1 })) seen.add(j); });
  expect(seen.size).toBe(rects.length);
});
test('hills are drivable and level at every crossing', () => {
  for (let z = -CITY.half; z < CITY.quay; z += 1) expect(Math.abs(groundHeight(z + 1) - groundHeight(z))).toBeLessThan(0.22);
  for (const r of city.roads.filter((r) => r.along === 'x')) expect(groundHeight(r.at - r.width / 2)).toBe(groundHeight(r.at + r.width / 2));
});
