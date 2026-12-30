import { describe, expect, test } from 'vitest';
import { groundHeight, jobPlaces, MISSIONS } from '@calder/shared';
import { Bot } from './bot.ts';
import { NetSim, type Peer } from './netsim.ts';

const BUSY = { cars: 14, people: 24 };
const GOOD = { delay: 40, jitter: 10, loss: 0.01 };
const toStart = (host: Peer, id: number, n: number): void => {
  const { start, yaw } = jobPlaces()[n]!, side = id * 0.9;
  host.world.place(host.world.players.get(id)!, { x: start.x + side, y: groundHeight(start.z) + 0.2, z: start.z, yaw });
};
/** Runs until a job ends, and says how it went. */
function play(sim: NetSim, bots: Bot[], seconds: number): void {
  for (let s = 0; s < seconds && bots.some((b) => !b.peer.results.some((r) => r.who === b.peer.id)); s++) sim.run(1, () => bots.forEach((b) => b.act()));
}

/** Every mission of one kind is played to the end. Each kind has its own test file, so that they run side by side. */
export const playInRoom = (kind: 'delivery' | 'race'): unknown => describe('every mission can be completed in a room', () => {
  test.each(MISSIONS.map((m, n) => [m.title, n] as const).filter(([, n]) => MISSIONS[n]!.kind === kind))('%s, in a room', async (_, n) => {
    const sim = new NetSim(GOOD), host = await sim.host({ cars: 8, people: 10 }), guest = await sim.join(2);
    sim.run(1);
    toStart(host, 2, n);
    toStart(host, 1, n);
    sim.run(1);
    guest.role.startJob(false);
    sim.run(1);
    const race = MISSIONS[n]!.kind === 'race';
    if (race) host.role.startJob(false);
    sim.run(0.5);
    expect(guest.role.jobs).toHaveLength(1);
    const bots = race ? [new Bot(guest, n), new Bot(host, n)] : [new Bot(guest, n)];
    play(sim, bots, jobPlaces()[n]!.limit + 40);
    // The last result may still be on its way.
    sim.run(0.5);
    // Everyone hears how it went.
    for (const p of [host, guest]) for (const b of bots) expect(p.results).toContainEqual(expect.objectContaining({ n, who: b.peer.id, end: 'done' }));
    sim.run(1);
    expect(guest.role.jobs).toEqual([]);
    expect(guest.role.me.combat.cash).toBeGreaterThan(100);
  }, 110_000);
});

export const playAlone = (kind: 'delivery' | 'race'): unknown => describe('every mission can be completed alone', () => {
  test.each(MISSIONS.map((m, n) => [m.title, n] as const).filter(([, n]) => MISSIONS[n]!.kind === kind))('%s, solo', async (_, n) => {
    const sim = new NetSim(), host = await sim.host(BUSY);
    toStart(host, 1, n);
    sim.run(0.5);
    host.role.startJob(false);
    expect(host.role.jobs).toHaveLength(1);
    const before = host.role.me.combat.cash;
    play(sim, [new Bot(host, n)], jobPlaces()[n]!.limit + 20);
    expect(host.results).toMatchObject([{ n, who: 1, end: 'done' }]);
    expect(host.results[0]!.pay).toBeGreaterThan(0);
    expect(host.role.me.combat.cash).toBeGreaterThanOrEqual(before + host.results[0]!.pay);
    expect(host.role.jobs).toEqual([]);
  }, 90_000);
});
