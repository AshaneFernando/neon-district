import {
  deliveryPay, groundHeight, inJob, isRival, JOB, jobPlaces, MISSIONS, type Flat, type InputFrame, type Job, type JobEnd, type JobResult, type Racer,
} from '@calder/shared';
import type { Rivals } from './rivals.ts';
import type { Traffic } from './traffic.ts';
import type { Player, World } from './world.ts';

const MAX_JOBS = 8;
const SHAKE = 3.2;

/** Someone waiting on the grid may look round, but their car stays put. */
export function holdStill(jobs: readonly Job[], id: number, input: InputFrame): InputFrame {
  return jobs.some((j) => j.phase === 'count' && inJob(j, id)) ? { ...input, moveX: 0, moveY: 0, jump: true, use: false, fire: false } : input;
}
/** The mission whose start someone is standing or parked at, or -1. */
export function startNear(at: Flat): number {
  return jobPlaces().findIndex((p) => Math.hypot(p.start.x - at.x, p.start.z - at.z) < JOB.startRadius);
}
/** Where a job leads next for someone, or null when there is nowhere left to go. */
export function goalOf(job: Job, id: number): (Flat & { y: number }) | null {
  const place = jobPlaces()[job.n]!, r = job.racers.find((o) => o.id === id);
  return (r ? place.checkpoints[r.next] : place.stops[job.stage]) ?? null;
}
/** Order in a race: finishers first, then by checkpoints passed and distance to the next. */
export function standings(job: Job, where: (r: Racer) => Flat): Racer[] {
  const { checkpoints } = jobPlaces()[job.n]!, left = (r: Racer): number => { const c = checkpoints[r.next], p = where(r); return c ? Math.hypot(c.x - p.x, c.z - p.z) : 0; };
  return [...job.racers].sort((a, b) => (a.place || 99) - (b.place || 99) || b.next - a.next || left(a) - left(b));
}

/** Runs every job in progress. Only the host has one. Players ask to start, and everything after that is decided here. */
export class Jobs {
  list: Job[];
  changed = false;
  private readonly began = new Map<Job, number>();
  /** Jobs that can be tried again, by player. */
  private readonly again = new Map<number, { n: number; until: number }>();
  private readonly keys = new Map<Job, number>();
  private readonly shaken = new Map<number, number>();
  private count = 0;

  constructor(private readonly world: World, private readonly traffic: Traffic, private readonly rivals: Rivals, private readonly result: (r: JobResult) => void, from?: { jobs: Job[]; tick: number }) {
    // The new host counts time from zero.
    this.list = (from?.jobs ?? []).map((j) => ({ ...j, end: j.end - from!.tick, racers: j.racers.map((r) => ({ ...r })) }));
    for (const j of this.list) {
      const m = MISSIONS[j.n]!, place = jobPlaces()[j.n]!;
      this.keys.set(j, this.count++);
      this.began.set(j, m.kind === 'race' ? -(place.limit * 60 - j.end) : j.end - place.limit * 60);
      if (m.kind === 'race') for (const r of j.racers) if (r.id === 0 && !r.place) {
        traffic.release(r.car);
        if (j.phase === 'count') this.holdCar(r.car);
        else traffic.race(r.car, j.n, m, place.via, place.checkpoints.slice(0, r.next));
      }
    }
  }

  of(id: number): Job | undefined {
    return this.list.find((j) => inJob(j, id));
  }

  /** @param again Try the last failed job once more, from its start. */
  start(p: Player, tick: number, again: boolean): boolean {
    const at = this.world.where(p), last = this.again.get(p.id);
    if (p.combat.knockedOut || isRival(p.id) || this.of(p.id)) return false;
    const n = again ? (last && last.until > tick ? last.n : -1) : startNear(at);
    const m = MISSIONS[n], place = jobPlaces()[n];
    if (!m || !place) return false;
    const open = this.list.find((j) => j.n === n && m.kind === 'race');
    if (open && open.phase !== 'gather') return false;
    if (!open && this.list.length >= MAX_JOBS) return false;
    if (again) {
      if (p.car >= 0) this.world.exit(p, true);
      this.world.place(p, this.world.freeSpawn({ ...place.start, y: place.start.y + 0.2, yaw: place.yaw }));
      this.freshCar(n);
    }
    this.again.delete(p.id);
    this.changed = true;
    const racer: Racer = { id: p.id, car: -1, next: 0, place: 0 };
    if (open) {
      open.racers.push(racer);
      return true;
    }
    const job: Job = { n, owner: p.id, phase: 'run', end: tick + place.limit * 60, stage: 0, cargo: 1, racers: [] };
    this.keys.set(job, this.count++);
    this.began.set(job, tick);
    if (m.kind === 'race') {
      const alone = this.world.people.length < 2;
      Object.assign(job, { phase: 'gather', end: tick + (alone ? 0 : JOB.gather), racers: [racer] });
    }
    this.list.push(job);
    return true;
  }

  /** Puts the job's own car back where it waits, unless someone is using it. */
  private freshCar(n: number): void {
    const i = this.world.city.parking.length - 3 - MISSIONS.length + n;
    if (!this.world.driverOf(i)) this.world.cars[i]!.returnHome();
  }

  quit(id: number, end: JobEnd = 'quit', tick = 0): void {
    const j = this.of(id);
    if (!j) return;
    const m = MISSIONS[j.n]!, racer = j.racers.find((r) => r.id === id);
    this.changed = true;
    if (m.kind === 'delivery' || (racer && !racer.place)) this.result({ n: j.n, who: id, end, pay: 0, place: 0, seconds: this.seconds(j, tick) });
    if (end !== 'quit') this.again.set(id, { n: j.n, until: tick + JOB.retry });
    j.racers = j.racers.filter((r) => r.id !== id);
    if (m.kind === 'race' && j.racers.some((r) => r.id > 0)) {
      if (j.owner === id) j.owner = j.racers.find((r) => r.id > 0)!.id;
    } else this.close(j);
  }

  private seconds(j: Job, tick: number): number {
    return Math.max(0, Math.round((tick - (this.began.get(j) ?? tick)) / 60));
  }

  private close(j: Job): void {
    this.list = this.list.filter((o) => o !== j);
    this.changed = true;
    for (let s = 0; s < 6; s++) this.rivals.recall(this.keys.get(j)! * 6 + s);
    this.traffic.racers(this.list);
  }

  /** Call after the world has moved. */
  update(tick: number): void {
    for (const j of [...this.list]) {
      const m = MISSIONS[j.n]!;
      for (const id of m.kind === 'race' ? j.racers.map((r) => r.id).filter(Boolean) : [j.owner]) {
        const p = this.world.players.get(id);
        if (!p) this.quit(id, 'quit', tick);
        else if (p.combat.knockedOut && !j.racers.find((r) => r.id === id)?.place) this.quit(id, 'out', tick);
      }
      if (!this.list.includes(j)) continue;
      if (m.kind === 'delivery') this.deliver(j, tick);
      else this.race(j, tick);
    }
    if (this.again.size) for (const [id, a] of this.again) if (a.until < tick) this.again.delete(id);
  }

  private deliver(j: Job, tick: number): void {
    const m = MISSIONS[j.n]!;
    if (m.kind !== 'delivery') return;
    const p = this.world.players.get(j.owner)!, car = this.world.cars[p.car], at = this.world.where(p), place = jobPlaces()[j.n]!, stop = place.stops[j.stage]!, info = m.stops[j.stage]!;
    if (m.fragile && car && car.impact > SHAKE && tick - (this.shaken.get(p.id) ?? -99) > 12) {
      this.shaken.set(p.id, tick);
      j.cargo = Math.max(0, Math.round((j.cargo - (car.impact - SHAKE) * 0.045 - 0.02) * 100) / 100);
      this.changed = true;
      if (j.cargo <= 0) return this.quit(p.id, 'broken', tick);
    }
    if (tick >= j.end) return this.quit(p.id, 'late', tick);
    if (info.rivals) this.rivals.send(this.keys.get(j)! * 6 + j.stage, stop, info.rivals);
    if (Math.hypot(at.x - stop.x, at.z - stop.z) > JOB.stopRadius || Math.abs(car?.speed ?? 0) > JOB.stopSpeed || (m.needs && car?.kind !== m.needs)) return;
    j.stage++;
    this.changed = true;
    if (j.stage < m.stops.length) return;
    const pay = deliveryPay(m, (j.end - tick) / 60, place.limit, j.cargo);
    p.combat.cash += pay;
    this.result({ n: j.n, who: p.id, end: 'done', pay, place: 0, seconds: this.seconds(j, tick) });
    this.close(j);
  }

  private race(j: Job, tick: number): void {
    const m = MISSIONS[j.n]!, place = jobPlaces()[j.n]!;
    if (m.kind !== 'race') return;
    if (j.phase === 'gather') {
      if (tick >= j.end) this.grid(j, tick);
      return;
    }
    if (j.phase === 'count') {
      if (tick < j.end) return;
      for (const r of j.racers) if (r.id === 0) this.traffic.race(r.car, j.n, m, place.via);
      Object.assign(j, { phase: 'run', end: tick + place.limit * 60 });
      this.began.set(j, tick);
      this.changed = true;
      return;
    }
    for (const r of j.racers) {
      const goal = place.checkpoints[r.next], player = this.world.players.get(r.id), at = r.id ? player && this.world.where(player) : this.world.cars[r.car]!.position;
      if (!goal || !at || Math.hypot(at.x - goal.x, at.z - goal.z) > JOB.checkpointRadius) continue;
      r.next++;
      this.changed = true;
      if (r.next < place.checkpoints.length) continue;
      r.place = 1 + Math.max(0, ...j.racers.map((o) => o.place));
      if (r.place === 1) j.end = Math.min(j.end, tick + JOB.tail);
      if (!player) {
        this.traffic.finish(r.car);
        continue;
      }
      const pay = m.prizes[r.place - 1] ?? 0;
      player.combat.cash += pay;
      this.result({ n: j.n, who: r.id, end: 'done', pay, place: r.place, seconds: this.seconds(j, tick) });
    }
    if (j.racers.every((r) => r.place || r.id === 0)) this.close(j);
    else if (tick >= j.end) for (const r of j.racers.filter((o) => o.id && !o.place)) this.quit(r.id, 'late', tick);
  }

  private holdCar(car: number): void {
    this.world.cars[car]!.npc = true;
    this.world.autopilot.set(car, { throttle: 0, steer: 0, handbrake: true });
  }

  /** Lines everyone up behind the start, staggered so that two lanes can merge without a jam. */
  private grid(j: Job, tick: number): void {
    const { world, traffic } = this, { start, yaw } = jobPlaces()[j.n]!, fx = Math.sin(yaw), fz = Math.cos(yaw);
    traffic.makeRoom(start, 60);
    for (let n = j.racers.length; n < 1 + JOB.rivalCars; n++) j.racers.push({ id: 0, car: -1, next: 0, place: 0 });
    // Rival drivers take the front, which gives everyone else something to chase.
    const order = [...j.racers].sort((a, b) => a.id - b.id), used = new Set<number>();
    const own = (r: Racer): number => { const c = world.players.get(r.id)?.car ?? -1; return c >= 0 && world.cars[c]!.health > 0.5 ? c : -1; };
    // The car waiting by the start always races, for whoever came on foot or else a rival, so it is never in the way.
    const waiting = world.cars.findIndex((c, k) => !c.gone && !c.npc && !c.spare && !world.driverOf(k) && Math.hypot(c.position.x - start.x, c.position.z - start.z) < 16);
    const taker = waiting < 0 ? undefined : order.find((r) => r.id && own(r) < 0) ?? order.find((r) => !r.id);
    order.forEach((r, i) => {
      const player = world.players.get(r.id);
      let car = r === taker ? waiting : own(r);
      if (car < 0) car = traffic.borrow();
      if (car < 0) car = world.cars.findIndex((c, k) => !c.gone && !c.npc && !used.has(k) && !world.driverOf(k));
      used.add(car);
      r.car = car;
      const back = 5 + i * 4.3, side = i % 2 ? -3 : 0;
      const x = start.x - fx * back - fz * side, z = start.z - fz * back + fx * side;
      const body = world.cars[car]!;
      // Anything left standing on the grid is moved out of the way.
      world.cars.forEach((c, k) => {
        if (k === car || k === waiting || used.has(k) || c.gone || Math.hypot(c.position.x - x, c.position.z - z) > 5) return;
        const d = world.driverOf(k);
        if (!d) c.returnHome();
      });
      body.appear({ x, y: groundHeight(z), z }, yaw);
      if (player) {
        if (player.car !== car) world.seat(player, car);
        r.car = -1;
      } else {
        this.holdCar(car);
      }
    });
    Object.assign(j, { phase: 'count', end: tick + JOB.countdown });
    this.changed = true;
  }
}
