/** A place beside a west-east road, between junction `col` and the next one. Side 1 is the southern kerb, where traffic heads east. */
export interface Spot { row: number; col: number; side: 1 | -1; /** Share of the way to the next junction. */ along?: number }
export type JobVehicle = 'hatchback' | 'coupe' | 'van';

interface Base {
  title: string;
  /** What the player is asked to do. */
  brief: string;
  start: Spot;
  /** Car left waiting beside the start. */
  car: JobVehicle;
}
export interface Delivery extends Base {
  kind: 'delivery';
  /** Visited in order. `collect` picks the goods up; every other stop hands some over. */
  stops: { at: Spot; name: string; collect?: boolean; /** Armed rivals waiting there. */ rivals?: number }[];
  pay: number;
  /** Average speed in m/s that just beats the clock, and spare seconds on top. */
  pace: number; spare: number;
  /** Hard knocks break the goods. */
  fragile?: boolean;
  /** Only this vehicle can carry the load. */
  needs?: JobVehicle;
}
export interface Race extends Base {
  kind: 'race';
  /** Corner junctions in order, as [column, row]. The race starts and ends at `start`. */
  corners: readonly (readonly [number, number])[];
  laps: number;
  /** Cash for first, second, third and fourth place. */
  prizes: readonly number[];
  /** How hard the rival drivers push, around 1. */
  skill: number;
}
export type Mission = Delivery | Race;

export const MISSIONS: readonly Mission[] = [
  {
    kind: 'delivery', title: 'First Round', brief: 'Take the morning post to the clerks on Tiller Street.', car: 'hatchback',
    start: { row: 6, col: 4, side: 1, along: 0.75 }, stops: [{ at: { row: 4, col: 5, side: -1 }, name: 'Tiller Street' }], pay: 120, pace: 6, spare: 25,
  },
  {
    kind: 'delivery', title: 'Hot Lunch', brief: 'The dock crew wants its noodles while they still steam. Be quick.', car: 'coupe',
    start: { row: 6, col: 1, side: 1 }, stops: [{ at: { row: 8, col: 4, side: 1 }, name: 'Quayside' }], pay: 240, pace: 11.5, spare: 14,
  },
  {
    kind: 'delivery', title: 'Glass Act', brief: 'Hand-blown lamps for a house on the hill. Every knock costs you.', car: 'hatchback', fragile: true,
    start: { row: 4, col: 3, side: 1 }, stops: [{ at: { row: 1, col: 4, side: -1 }, name: 'Lantern Row' }], pay: 320, pace: 7, spare: 25,
  },
  {
    kind: 'delivery', title: 'Three Doors', brief: 'Three parcels, three doors, one clock.', car: 'hatchback',
    start: { row: 5, col: 6, side: 1 },
    stops: [{ at: { row: 7, col: 7, side: 1 }, name: 'the chandler' }, { at: { row: 8, col: 5, side: -1 }, name: 'the net loft' }, { at: { row: 6, col: 5, side: -1 }, name: 'the tailor' }],
    pay: 380, pace: 9, spare: 25,
  },
  {
    kind: 'delivery', title: 'Contested Goods', brief: 'Rival couriers are sitting on our crate by the docks. Get it back.', car: 'coupe',
    start: { row: 7, col: 3, side: 1 },
    stops: [{ at: { row: 8, col: 1, side: 1 }, name: 'the crate', collect: true, rivals: 2 }, { at: { row: 5, col: 2, side: -1 }, name: 'the depot' }],
    pay: 520, pace: 7, spare: 70,
  },
  {
    kind: 'delivery', title: 'Top of the Hill', brief: 'A piano in two halves. It needs the van, soft hands, and nerves at the last door.', car: 'van', needs: 'van', fragile: true,
    start: { row: 3, col: 5, side: 1 }, stops: [{ at: { row: 0, col: 6, side: -1 }, name: 'Summit House' }, { at: { row: 1, col: 1, side: -1 }, name: 'the music room', rivals: 2 }],
    pay: 700, pace: 7, spare: 60,
  },
  {
    kind: 'race', title: 'Park Loop', brief: 'Two quick laps around the park.', car: 'coupe', start: { row: 4, col: 4, side: 1 },
    corners: [[5, 4], [5, 6], [3, 6], [3, 4]], laps: 2, prizes: [300, 160, 80, 40], skill: 0.86,
  },
  {
    kind: 'race', title: 'Harbour Run', brief: 'Flat out past the cranes and back through the market.', car: 'coupe', start: { row: 8, col: 2, side: -1 },
    corners: [[1, 8], [1, 6], [4, 6], [4, 8]], laps: 2, prizes: [400, 220, 110, 50], skill: 0.92,
  },
  {
    kind: 'race', title: 'Hill Climb', brief: 'Up to the terraces, along the ridge, and down again.', car: 'coupe', start: { row: 3, col: 4, side: 1 },
    corners: [[5, 3], [5, 0], [1, 0], [1, 3]], laps: 1, prizes: [450, 250, 120, 60], skill: 0.95,
  },
  {
    kind: 'race', title: 'Grand Tour', brief: 'All the way around Port Calder.', car: 'coupe', start: { row: 6, col: 6, side: 1 },
    corners: [[8, 6], [8, 8], [0, 8], [0, 0], [8, 0], [8, 4], [6, 4]], laps: 1, prizes: [700, 380, 190, 90], skill: 1,
  },
];

export const JOB = {
  /** How near counts as arriving, in metres, and how slowly you must be going, in m/s. */
  startRadius: 7, stopRadius: 8.5, stopSpeed: 5, checkpointRadius: 13,
  /** Ticks to join a race in a room, and the countdown. */
  gather: 12 * 60, countdown: 4 * 60,
  /** Ticks others have to finish once a race has a winner. */
  tail: 75 * 60,
  /** Ticks in which a failed job can be started again from anywhere. */
  retry: 20 * 60,
  rivalCars: 3,
} as const;

export interface Racer {
  /** Player, or 0 for a rival driver. */
  id: number;
  /** Car, for rival drivers. */
  car: number;
  /** Checkpoints passed. */
  next: number;
  /** Finishing place from 1, or 0 while racing. */
  place: number;
}
/** One job in progress. The host owns it and tells everyone whenever it changes. */
export interface Job {
  /** Position in MISSIONS. */
  n: number;
  /** Player who started it. */
  owner: number;
  phase: 'gather' | 'count' | 'run';
  /** Host tick at which this phase runs out. */
  end: number;
  /** Stops already made, for deliveries. */
  stage: number;
  /** State of the goods, 1 is perfect. */
  cargo: number;
  racers: Racer[];
}
export type JobEnd = 'done' | 'late' | 'broken' | 'out' | 'quit';
export interface JobResult { n: number; who: number; end: JobEnd; pay: number; /** Place in a race, or 0. */ place: number; seconds: number }

/** Rival couriers are players without a person behind them, numbered from here. */
export const RIVAL_ID = 240;
export const MAX_RIVALS = 4;
export const isRival = (id: number): boolean => id >= RIVAL_ID;

export const inJob = (j: Job, id: number): boolean => j.owner === id || j.racers.some((r) => r.id === id);

/** Pay for a delivery: the fee, plus up to half again for time left, less breakages. */
export const deliveryPay = (m: Delivery, left: number, limit: number, cargo: number): number =>
  Math.round((m.pay * (m.fragile ? 0.4 + 0.6 * cargo : 1) + m.pay * 0.5 * Math.max(0, Math.min(1, left / limit))) / 5) * 5;

const count = (v: unknown, top: number): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= top;
const PHASES = ['gather', 'count', 'run'], ENDS = ['done', 'late', 'broken', 'out', 'quit'];
export function parseJobs(raw: unknown): Job[] | null {
  if (!Array.isArray(raw) || raw.length > 8) return null;
  const jobs: Job[] = [];
  for (const j of raw as Partial<Job>[]) {
    if (!j || !count(j.n, MISSIONS.length - 1) || !count(j.owner, 255) || !PHASES.includes(j.phase!) || !Number.isInteger(j.end) || !count(j.stage, 20)) return null;
    if (!(typeof j.cargo === 'number' && j.cargo >= 0 && j.cargo <= 1) || !Array.isArray(j.racers) || j.racers.length > 12) return null;
    const racers: Racer[] = [];
    for (const r of j.racers as Partial<Racer>[]) {
      if (!r || !count(r.id, 255) || !Number.isInteger(r.car) || r.car! < -1 || r.car! > 254 || !count(r.next, 500) || !count(r.place, 12)) return null;
      racers.push({ id: r.id, car: r.car!, next: r.next, place: r.place });
    }
    jobs.push({ n: j.n, owner: j.owner, phase: j.phase!, end: j.end!, stage: j.stage, cargo: j.cargo, racers });
  }
  return jobs;
}
export function parseResult(raw: unknown): JobResult | null {
  const r = raw as Partial<JobResult> | null;
  if (!r || !count(r.n, MISSIONS.length - 1) || !count(r.who, 255) || !ENDS.includes(r.end!) || !count(r.pay, 100_000) || !count(r.place, 12) || !count(r.seconds, 100_000)) return null;
  return { n: r.n, who: r.who, end: r.end!, pay: r.pay, place: r.place, seconds: r.seconds };
}
