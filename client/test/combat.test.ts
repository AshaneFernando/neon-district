import { describe, expect, test } from 'vitest';
import { COMBAT, combatPlaces, emptyInput, encodeInput, GUNS, isSafe, TARGET, type CombatState, type InputFrame } from '@calder/shared';
import type { HostRole } from '../src/net/host.ts';
import type { World } from '../src/sim/world.ts';
import { NetSim, type Peer } from './netsim.ts';

const GOOD = { delay: 15, jitter: 5, loss: 0 };
const POOR = { delay: 65, jitter: 20, loss: 0.03 };
type P3 = { x: number; y: number; z: number };

/** A stretch of road with nothing in the way: 50 m west to east, outside the safe zones. */
let arena: P3 | null = null;
function open(w: World): P3 {
  if (arena) return arena;
  for (let z = -300; z < 300; z += 3) for (let x = -300; x < 300; x += 10) {
    const at = { x, y: 1, z };
    if (isSafe(w.city, at) || isSafe(w.city, { x: x + 25, z }) || isSafe(w.city, { x: x + 50, z })) continue;
    if (![0, 10, 20, 30, 40, 50].every((d) => Math.abs(w.physics.ray({ ...at, x: x + d }, { x: 0, y: -1, z: 0 }, 5, true) - 1) < 0.02)) continue;
    if ([-1.5, 0, 1.5].every((s) => w.physics.ray({ ...at, z: z + s }, { x: 1, y: 0, z: 0 }, 50, false) === 50) && combatPlaces().pickups.every((p) => Math.abs(p.z - z) > 4)) return (arena = { x: x + 5, y: 0.02, z });
  }
  throw new Error('no open road');
}
const player = (w: World, id: number) => w.players.get(id)!;
const put = (w: World, id: number, dx: number, dz = 0) => { const a = open(w); w.place(player(w, id), { x: a.x + dx, y: a.y, z: a.z + dz, yaw: 0 }); };
const arm = (w: World, id: number, over: Partial<CombatState> = {}) => Object.assign(player(w, id).combat, { owned: 15, weapon: 'rifle', rifleAmmo: 30, rifleSpare: 60, ...over });
/** Turns to put the crosshair on a point, as a careful player would. */
function aimAt(w: World, id: number, to: P3): { yaw: number; pitch: number } {
  let yaw = 0, pitch = 0;
  for (let i = 0; i < 6; i++) {
    const from = w.muzzleLine(player(w, id), yaw), x = to.x - from.x, y = to.y - from.y, z = to.z - from.z;
    yaw = Math.atan2(-x, -z);
    pitch = Math.atan2(y, Math.hypot(x, z));
  }
  return { yaw, pitch };
}
const chest = (w: World, id: number): P3 => { const p = player(w, id).body.position; return { x: p.x, y: p.y + 1.1, z: p.z }; };

async function fight(net = GOOD, guests = 1): Promise<{ sim: NetSim; host: Peer; guest: Peer; all: Peer[]; role: HostRole }> {
  const sim = new NetSim(net), host = await sim.host(), all = [host];
  for (let i = 0; i < guests; i++) all.push(await sim.join(2 + i));
  sim.run(0.5);
  return { sim, host, guest: all[1]!, all, role: host.role as HostRole };
}
const health = (w: World, id: number) => player(w, id).combat.health;

describe('hits', () => {
  test('a guest hits what is under their crosshair, and everyone agrees on the result', async () => {
    const { sim, host, guest } = await fight();
    put(host.world, 1, 20);
    put(host.world, 2, 0);
    arm(host.world, 2);
    sim.run(0.5);
    guest.input = { aim: true, ...aimAt(guest.world, 2, chest(guest.world, 1)) };
    sim.run(0.3);
    guest.input = { ...guest.input, fire: true };
    sim.run(0.5);
    guest.input = {};
    sim.run(0.5);
    expect(health(host.world, 1)).toBeLessThan(75);
    expect(Math.abs(player(guest.world, 1).combat.health - health(host.world, 1))).toBeLessThan(1.1);
    expect(player(guest.world, 2).combat.rifleAmmo).toBe(player(host.world, 2).combat.rifleAmmo);
    const fx = guest.role.takeEffects();
    expect(fx.filter((e) => e.kind === 'shot' && e.by === 2)).toHaveLength(30 - player(host.world, 2).combat.rifleAmmo);
    expect(fx.filter((e) => e.kind === 'hurt' && e.by === 2 && e.target === 1).length).toBeGreaterThan(2);
  });

  test('aiming at a running player where they are shown still hits, 150 ms away', async () => {
    const { sim, host, guest, all } = await fight(POOR, 2);
    put(host.world, 3, 24, -4);
    put(host.world, 2, 0);
    arm(host.world, 2);
    sim.run(1);
    const start = health(host.world, 3);
    all[2]!.input = { moveY: -1, yaw: 0 };
    sim.run(0.6, () => (guest.input = { aim: true, ...aimAt(guest.world, 2, chest(guest.world, 3)) }));
    const ammo = player(host.world, 2).combat.rifleAmmo;
    sim.run(0.7, () => (guest.input = { aim: true, fire: true, ...aimAt(guest.world, 2, chest(guest.world, 3)) }), guest);
    guest.input = {};
    all[2]!.input = {};
    sim.run(0.5);
    const fired = ammo - player(host.world, 2).combat.rifleAmmo, hits = (start - health(host.world, 3)) / GUNS.rifle.damage;
    expect(fired).toBeGreaterThan(4);
    expect(hits / fired).toBeGreaterThan(0.6);
  });

  test('walls stop bullets and fists', async () => {
    const { sim, host, role } = await fight();
    const { world } = host, b = world.city.buildings.find((x) => x.x1 - x.x0 > 8 && x.x1 - x.x0 < 40 && x.base < 0.3 && !isSafe(world.city, { x: x.x0 - 2, z: x.z0 }) && !isSafe(world.city, { x: x.x1 + 2, z: x.z0 }))!;
    const z = (b.z0 + b.z1) / 2;
    world.place(player(world, 1), { x: b.x0 - 1.5, y: 0.2, z, yaw: 0 });
    world.place(player(world, 2), { x: b.x1 + 1.5, y: 0.2, z, yaw: 0 });
    arm(world, 1);
    host.input = { fire: true, aim: true, ...aimAt(world, 1, chest(world, 2)) };
    sim.run(1);
    expect(player(world, 1).combat.rifleAmmo).toBeLessThan(25);
    expect(health(world, 2)).toBe(100);
    expect(role.takeEffects().filter((e) => e.kind === 'shot').every((e) => e.target === 0)).toBe(true);
  });

  test('nothing is hit beyond the range', async () => {
    const { sim, host } = await fight();
    put(host.world, 1, 0);
    put(host.world, 2, 44);
    arm(host.world, 1, { weapon: 'pistol' });
    const range = GUNS.pistol.range;
    Object.assign(GUNS.pistol, { range: 40 });
    host.input = { aim: true, fire: true, ...aimAt(host.world, 1, chest(host.world, 2)) };
    sim.run(0.5);
    Object.assign(GUNS.pistol, { range });
    expect(player(host.world, 1).combat.pistolAmmo).toBe(11);
    expect(health(host.world, 2)).toBe(100);
  });

  test('kicks knock down, push back and end in a knockout with a respawn', async () => {
    const { sim, host, guest, role } = await fight();
    put(host.world, 1, 0);
    put(host.world, 2, 1.1);
    player(host.world, 2).combat.cash = 1000;
    const yaw = -Math.PI / 2;
    host.input = { yaw, aim: true };
    sim.run(0.3);
    const x = player(host.world, 2).body.position.x;
    for (let i = 0; i < 2; i++) { host.input = { yaw, aim: true, kick: true }; sim.run(0.85); }
    expect(health(host.world, 2)).toBeLessThan(90);
    expect(player(host.world, 2).body.position.x).toBeGreaterThan(x + 0.1);
    expect(player(guest.world, 2).combat.down).toBeGreaterThan(0);
    player(host.world, 2).combat.health = 3;
    put(host.world, 2, 1.1);
    host.input = { yaw, aim: true, kick: true };
    sim.run(0.6);
    expect(player(host.world, 2).combat.knockedOut).toBeGreaterThan(0);
    expect(guest.out).toEqual([[2, 1, 'kick']]);
    expect(role.drops).toMatchObject([{ amount: 200 }]);
    guest.input = { moveY: 1 };
    const lay = { ...player(host.world, 2).body.position };
    sim.run(1);
    expect(Math.hypot(player(host.world, 2).body.position.x - lay.x, player(host.world, 2).body.position.z - lay.z)).toBeLessThan(1.5);
    guest.input = {};
    host.input = {};
    sim.run(4);
    const p = player(host.world, 2);
    expect(p.combat).toMatchObject({ knockedOut: 0, health: 100, cash: 800 });
    expect(p.combat.protection).toBeGreaterThan(0);
    expect(isSafe(host.world.city, p.body.position)).toBe(true);
    expect(Math.hypot(player(guest.world, 2).body.position.x - p.body.position.x, player(guest.world, 2).body.position.z - p.body.position.z)).toBeLessThan(0.1);
    // The cash is there for whoever walks over it.
    host.world.place(player(host.world, 1), { ...role.drops[0]!, yaw: 0 });
    sim.run(0.3);
    expect(player(host.world, 1).combat.cash).toBe(COMBAT.startCash + 200);
    expect(role.drops).toHaveLength(0);
    sim.run(2.5);
    expect(guest.role.scoreList).toContainEqual({ id: 1, knockouts: 1, times: 0, cash: COMBAT.startCash + 200 });
  });

  test('being run over hurts, and the driver gets the blame', async () => {
    const { sim, host, guest } = await fight();
    const { world } = host, a = open(world), car = world.cars[0]!;
    put(world, 2, 30);
    car.place({ x: a.x, y: 0.7, z: a.z }, Math.PI / 2);
    world.seat(player(world, 1), 0);
    host.input = { moveY: 1 };
    sim.run(4);
    expect(health(world, 2)).toBeLessThan(70);
    expect(guest.role.takeEffects().some((e) => e.kind === 'hurt' && e.by === 1 && e.target === 2 && e.strike === 9)).toBe(true);
  });

  test('bullets wear a car out, hurt the driver through the cabin, and a dead engine does not pull', async () => {
    const { sim, host } = await fight();
    const { world } = host, a = open(world), car = world.cars[0]!;
    put(world, 1, 0);
    car.place({ x: a.x + 12, y: 0.7, z: a.z }, 0);
    sim.run(0.5);
    world.seat(player(world, 2), 0);
    arm(world, 1);
    host.input = { fire: true, aim: true, ...aimAt(world, 1, { x: car.position.x, y: 1.15, z: car.position.z - 0.2 }) };
    sim.run(1.5);
    expect(car.health).toBeLessThan(0.75);
    expect(health(world, 2)).toBeLessThan(85);
    car.health = 0;
    host.input = {};
    sim.peers[1]!.input = { moveY: 1 };
    const { x, z } = car.position;
    sim.run(2);
    expect(Math.hypot(car.position.x - x, car.position.z - z)).toBeLessThan(0.3);
    expect(sim.peers[1]!.world.cars[0]!.health).toBe(0);
  });
});

describe('protection', () => {
  const shootAt = async (prepare: (w: World, role: HostRole) => void, spawn = false) => {
    const { sim, host, role } = await fight();
    if (!spawn) {
      put(host.world, 1, 0);
      put(host.world, 2, 10);
    }
    arm(host.world, 1);
    prepare(host.world, role);
    host.input = { fire: true, aim: true, ...aimAt(host.world, 1, chest(host.world, 2)) };
    sim.run(0.6);
    expect(player(host.world, 1).combat.rifleAmmo).toBeLessThan(30);
    return health(host.world, 2);
  };
  test('without any, shots hurt', async () => expect(await shootAt(() => undefined)).toBeLessThan(80));
  test('PvP off', async () => expect(await shootAt((_, r) => r.setPvp(false))).toBe(100));
  test('passive mode', async () => expect(await shootAt((w) => { player(w, 2).combat.passive = true; })).toBe(100));
  test('just back on your feet', async () => expect(await shootAt((w) => { player(w, 2).combat.protection = 180; })).toBe(100));
  test('safe zones', async () => expect(await shootAt(() => undefined, true)).toBe(100));
});

describe('a dishonest player in a fight', () => {
  /** Sends whatever it likes as player 2, once per tick or more. */
  const cheat = async (frame: Partial<InputFrame>, prepare: (w: World) => void, seconds = 1, each = 1, view = 0) => {
    const { sim, host, guest, role } = await fight();
    guest.online = false;
    put(host.world, 1, 15);
    put(host.world, 2, 0);
    prepare(host.world);
    const aim = aimAt(host.world, 2, chest(host.world, 1));
    let n = 1000;
    sim.run(seconds, () => { for (let i = 0; i < each; i++) host.role.receive(2, encodeInput({ epoch: 1, last: (n += 8), view, frames: Array.from({ length: 8 }, (_, k) => ({ ...emptyInput(), ...aim, fire: k % 2 === 0, ...frame })) })); });
    return { host, role };
  };
  test('cannot fire faster by sending more', async () => {
    const { host } = await cheat({ fire: true }, (w) => arm(w, 2), 1, 10);
    expect(30 - player(host.world, 2).combat.rifleAmmo).toBeLessThanOrEqual(Math.ceil(66 / GUNS.rifle.every));
    expect(player(host.world, 2).combat.rifleAmmo).toBeLessThan(28);
  });
  test('cannot fire without ammunition or with a weapon they do not have', async () => {
    const empty = await cheat({}, (w) => arm(w, 2, { rifleAmmo: 0, rifleSpare: 0 }));
    expect(health(empty.host.world, 1)).toBe(100);
    const none = await cheat({ slot: 4 }, () => undefined);
    expect(player(none.host.world, 2).combat.weapon).toBe('fists');
    expect(health(none.host.world, 1)).toBe(100);
  });
  test('cannot shoot at a place someone left long ago by claiming an old view', async () => {
    const { sim, host, guest } = await fight();
    guest.online = false;
    put(host.world, 2, 0);
    put(host.world, 1, 15);
    arm(host.world, 2);
    sim.run(1);
    const aim = aimAt(host.world, 2, chest(host.world, 1)), old = (host.role as HostRole).ticks;
    put(host.world, 1, 15, 4);
    sim.run(1);
    let n = 1000;
    sim.run(0.5, () => host.role.receive(2, encodeInput({ epoch: 1, last: (n += 1), view: old, frames: [{ ...emptyInput(), ...aim, aim: true, fire: true }] })));
    expect(player(host.world, 2).combat.rifleAmmo).toBeLessThan(30);
    expect(health(host.world, 1)).toBe(100);
  });
  test('cannot send damage, knockouts, scores or effects', async () => {
    const { sim, host, guest, all, role } = await fight(GOOD, 2);
    for (const m of [{ t: 'out', who: 1, by: 2, cause: 'rifle' }, { t: 'scores', scores: [{ id: 2, knockouts: 99, times: 0, cash: 1e6 }] }, { t: 'hurt', who: 1, amount: 100 }]) {
      host.role.receive(2, JSON.stringify(m));
      all[2]!.role.receive(2, JSON.stringify(m));
    }
    sim.run(2.2);
    expect(health(host.world, 1)).toBe(100);
    expect(role.scoreList.every((s) => s.knockouts === 0 && s.cash === COMBAT.startCash)).toBe(true);
    expect(all[2]!.role.scoreList.every((s) => s.knockouts === 0)).toBe(true);
    expect([host.out, all[2]!.out]).toEqual([[], []]);
    expect(guest.role.kind).toBe('client');
  });
  test('cannot get out of a fight by going back to the start or turning passive', async () => {
    const { sim, host } = await fight();
    put(host.world, 2, 0);
    player(host.world, 2).combat.calm = 0;
    host.role.receive(2, '{"t":"respawn"}');
    host.role.receive(2, '{"t":"passive","on":true}');
    sim.run(6);
    expect(player(host.world, 2).combat.passive).toBe(false);
    expect(player(host.world, 2).body.position.x).toBeCloseTo(open(host.world).x, 0);
  });
});

test('pickups and practice targets are shared, and come back', async () => {
  const { sim, host, guest, role } = await fight();
  const { pickups, targets } = combatPlaces(), i = pickups.findIndex((p) => p.kind === 'rifle');
  host.world.place(player(host.world, 2), { ...pickups[i]!, yaw: 0 });
  sim.run(0.4);
  expect(player(guest.world, 2).combat).toMatchObject({ rifleAmmo: 30, rifleSpare: 30 });
  for (const r of [role, guest.role]) expect((r.pickups >>> i) & 1).toBe(0);
  const t = targets[0]!;
  host.world.place(player(host.world, 1), { x: t.x, y: t.y, z: t.z + 8, yaw: 0 });
  arm(host.world, 1);
  sim.run(0.1);
  host.input = { aim: true, fire: true, ...aimAt(host.world, 1, { x: t.x, y: t.y + TARGET.y, z: t.z }) };
  sim.run(0.2);
  host.input = {};
  sim.run(0.2);
  expect(guest.role.targets & 1).toBe(0);
  sim.run(3.2);
  expect(guest.role.targets & 1).toBe(1);
  host.world.place(player(host.world, 2), { ...open(host.world), yaw: 0 });
  sim.run(27);
  expect((guest.role.pickups >>> i) & 1).toBe(1);
}, 30_000);

test('a fight carries on after the host leaves', async () => {
  const { sim, host, all, role } = await fight(POOR, 2);
  put(host.world, 2, 0);
  put(host.world, 3, 10);
  role.setPvp(true);
  Object.assign(arm(host.world, 3, { rifleAmmo: 11, armor: 40, health: 55 }), { cash: 750, calm: 0 });
  role.setPvp(false);
  sim.run(3);
  host.online = false;
  sim.run(0.5);
  sim.promote(all[1]!, 2);
  const next = all[1]!.role as HostRole;
  next.removeGuest(1);
  sim.follow(all[2]!, 2, 2);
  sim.run(1);
  expect(next.pvp).toBe(false);
  expect(all[2]!.role.pvp).toBe(false);
  expect(player(all[1]!.world, 3).combat).toMatchObject({ rifleAmmo: 11, armor: 40, cash: 750, weapon: 'rifle' });
  expect(player(all[2]!.world, 3).combat).toMatchObject({ rifleAmmo: 11, armor: 40, cash: 750, weapon: 'rifle' });
});
