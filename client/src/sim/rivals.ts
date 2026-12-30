import { ammoOf, emptyInput, groundHeight, isRival, MAX_RIVALS, RIVAL_ID, Rng, spotAt, wrapAngle, type Flat, type InputFrame, type WeaponName } from '@calder/shared';
import type { Player, World } from './world.ts';

interface Mind {
  post: number;
  home: Flat;
  target: number;
  /** Ticks the target has been in view, or out of it when negative. */
  seen: number;
  last: Flat | null;
  strafe: number;
  yaw: number; pitch: number;
  health: number;
  angry: number;
  burst: number;
}
interface Post { key: number; at: Flat; count: number; /** Attack on sight, instead of only when bothered. */ hostile: boolean; back: number }

/** Lots where rival couriers hang about when no job has sent them anywhere. */
const HAUNTS = [{ row: 8, col: 6, side: -1 as const, along: 0.4 }, { row: 7, col: 0, side: -1 as const, along: 0.6 }];
const HAUNT_BACK = 120 * 60;
const SIGHT = 46, WAKE = 75, SLEEP = 140;

/** Armed rival couriers. They are players in every rule of combat, but the host presses their buttons. */
export class Rivals {
  enabled = true;
  private readonly minds = new Map<number, Mind>();
  private readonly posts: Post[] = HAUNTS.map((h, i) => ({ key: -1 - i, at: spotAt(h, 'kerb'), count: 2, hostile: false, back: 0 }));
  private readonly rng = new Rng(909);
  private count = 0;

  constructor(private readonly world: World) {}

  /** Sends rivals to a place for a job. The same key never sends them twice. */
  send(key: number, at: Flat, count: number): void {
    if (this.posts.some((p) => p.key === key)) return;
    // A job matters more than the regulars.
    for (const [id, m] of [...this.minds]) if (m.post < 0 && this.minds.size + count > MAX_RIVALS) this.remove(id);
    this.posts.unshift({ key, at, count, hostile: true, back: 0 });
  }
  /** Sends a job's rivals home. */
  recall(key: number): void {
    const i = this.posts.findIndex((p) => p.key === key);
    if (i >= 0) this.posts.splice(i, 1);
    for (const [id, m] of [...this.minds]) if (m.post === key) this.remove(id);
  }

  remove(id: number): void {
    this.minds.delete(id);
    this.world.remove(id);
  }

  /** Decides what every rival does this tick. */
  think(tick: number, people: Player[]): { player: Player; input: InputFrame }[] {
    for (const id of [...this.minds.keys()]) if (!this.world.players.has(id)) this.minds.delete(id);
    if (tick % 30 === 0) this.muster(tick, people);
    return [...this.minds].flatMap(([id, m]) => {
      const player = this.world.players.get(id);
      return player ? [{ player, input: this.act(player, m, people, tick) }] : [];
    });
  }

  private muster(tick: number, people: Player[]): void {
    const near = (at: Flat): number => Math.min(Infinity, ...people.map((p) => { const w = this.world.where(p); return Math.hypot(w.x - at.x, w.z - at.z); }));
    for (const post of [...this.posts]) {
      const here = [...this.minds].filter(([, m]) => m.post === post.key), d = near(post.at);
      if (here.length) {
        if (d > SLEEP && post.key < 0) for (const [id] of here) this.remove(id);
        continue;
      }
      // A job's rivals come once. The regulars drift back after a while.
      if (post.count === 0 || tick < post.back || !this.enabled && post.key < 0 || d > (post.key < 0 ? SLEEP - 30 : WAKE) || (post.key < 0 && d < 45)) continue;
      for (let i = 0; i < post.count && this.minds.size < MAX_RIVALS; i++) this.arrive(post, i);
      if (post.key >= 0) post.count = 0;
      else post.back = tick + HAUNT_BACK;
    }
  }

  private arrive(post: Post, i: number): void {
    let id = RIVAL_ID;
    while (this.world.players.has(id)) id++;
    if (id >= RIVAL_ID + 15) return;
    const out = Math.sign(post.at.z - this.roadNear(post.at)) || 1, home = { x: post.at.x + (i ? 3.4 : -3), z: post.at.z + out * (2 + i * 0.4) };
    const p = this.world.add(id, false, { ...home, y: groundHeight(home.z) + 0.2, yaw: out > 0 ? Math.PI : 0 });
    const weapon: WeaponName = this.count++ % 3 === 2 ? 'rifle' : 'pistol';
    Object.assign(p.combat, { weapon, owned: 0b1111, health: 70, cash: 40 + this.rng.int(0, 6) * 10, rifleAmmo: 30, rifleSpare: 60 });
    this.minds.set(id, { post: post.key, home, target: 0, seen: 0, last: null, strafe: 1, yaw: p.body.state.facing + Math.PI, pitch: 0, health: 70, angry: post.hostile ? 1e9 : 0, burst: 0 });
  }
  private roadNear(p: Flat): number {
    return this.world.city.roads.filter((r) => r.along === 'x').reduce((a, b) => (Math.abs(b.at - p.z) < Math.abs(a.at - p.z) ? b : a)).at;
  }

  private act(p: Player, m: Mind, people: Player[], tick: number): InputFrame {
    const at = p.body.position, c = p.combat, input = emptyInput();
    const ammo = ammoOf(c);
    if (ammo && ammo.spare < 12) c[c.weapon === 'rifle' ? 'rifleSpare' : 'pistolSpare'] = 36;
    if (c.health < m.health - 0.5) m.angry = Math.max(m.angry, tick + 1200);
    m.health = c.health;
    if ((tick + p.id * 7) % 12 === 0) this.watch(p, m, people, tick);
    const foe = people.find((o) => o.id === m.target), there = foe ? this.world.where(foe) : null;
    input.yaw = m.yaw;
    if (foe && there && m.seen > 0) {
      const x = there.x - at.x, z = there.z - at.z, far = Math.hypot(x, z), v = foe.car >= 0 ? this.world.cars[foe.car]!.body.linvel() : { x: foe.body.state.vx, z: foe.body.state.vz };
      // They aim at where someone was a moment ago, so moving helps.
      const wobble = 0.075 + Math.hypot(v.x, v.z) * 0.006, wave = tick / 23 + p.id;
      const yaw = Math.atan2(-(x - v.x * 0.15), -(z - v.z * 0.15)) + Math.sin(wave) * wobble, pitch = Math.atan2(there.y + (foe.car >= 0 ? 0.3 : 1.15) - at.y - 1.55, far) + Math.sin(wave * 1.37) * wobble * 0.5;
      m.yaw += Math.max(-0.07, Math.min(0.07, wrapAngle(yaw - m.yaw)));
      m.pitch = pitch;
      input.aim = true;
      if (tick % 75 === (p.id * 13) % 75) m.strafe = this.rng.pick([-1, 1, 0]);
      input.moveX = m.strafe * 0.7;
      input.moveY = far > 20 ? 0.9 : far < 7 ? -0.8 : 0;
      const facing = Math.abs(wrapAngle(yaw - m.yaw)) < 0.12;
      if (m.burst < -45 - (p.id % 3) * 12) m.burst = c.weapon === 'rifle' ? 24 : 50;
      m.burst--;
      if (m.seen > 60 && facing && far < SIGHT && m.burst > 0) input.fire = c.weapon === 'rifle' || tick % 22 < 3;
    } else if (m.last) {
      this.walk(at, m.last, m, input, 4);
      if (Math.hypot(m.last.x - at.x, m.last.z - at.z) < 2 || m.seen < -480) m.last = null;
    } else if (Math.hypot(m.home.x - at.x, m.home.z - at.z) > 1.5) {
      this.walk(at, m.home, m, input, 1);
      input.walk = true;
    }
    input.yaw = m.yaw;
    input.pitch = m.pitch;
    if (ammo?.loaded === 0) input.reload = true;
    return input;
  }

  private walk(at: Flat, to: Flat, m: Mind, input: InputFrame, urgency: number): void {
    m.yaw += Math.max(-0.12, Math.min(0.12, wrapAngle(Math.atan2(at.x - to.x, at.z - to.z) - m.yaw)));
    m.pitch = 0;
    input.moveY = 1;
    input.sprint = urgency > 3;
  }

  /** Picks whom to fight, by what can really be seen. */
  private watch(p: Player, m: Mind, people: Player[], tick: number): void {
    const { x, y, z } = p.body.position, eye = { x, y: y + 1.55, z };
    let best: Player | null = null, near = SIGHT;
    for (const o of people) {
      const w = this.world.where(o), far = Math.hypot(w.x - x, w.z - z), c = o.combat;
      if (far > near || c.knockedOut || c.passive || c.protection > 0) continue;
      if (m.angry < tick && (o.car >= 0 || far > 7)) continue;
      const to = { x: w.x - eye.x, y: w.y + (o.car >= 0 ? 0.4 : 1.3) - eye.y, z: w.z - eye.z }, d = Math.hypot(to.x, to.y, to.z);
      if (this.world.physics.ray(eye, { x: to.x / d, y: to.y / d, z: to.z / d }, d, true) < d - 0.4) continue;
      best = o;
      near = far;
    }
    if (best) {
      if (m.angry < tick) m.angry = tick + 900;
      m.seen = m.target === best.id && m.seen > 0 ? m.seen + 12 : 1;
      m.target = best.id;
      const w = this.world.where(best);
      m.last = { x: w.x, z: w.z };
    } else m.seen = m.seen > 0 ? -1 : m.seen - 12;
  }

  /** Everyone still standing for a job. */
  standing(key: number): number {
    return [...this.minds].filter(([id, m]) => m.post === key && !this.world.players.get(id)?.combat.knockedOut).length;
  }
  clear(): void {
    for (const id of [...this.world.players.keys()]) if (isRival(id)) this.world.remove(id);
    this.minds.clear();
  }
}
