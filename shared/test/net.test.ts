import { describe, expect, test } from 'vitest';
import {
  ByteReader, ByteWriter, cleanName, createCombat, decodePacket, emptyInput, encodeInput, encodeSnapshot, filterChat, InputQueue, parseCode, parseEvent, parseToServer,
  PlayoutClock, roomCode, roundInput, SNAPSHOT_LIMIT, TokenBucket, Track, type CarState, type PlayerState, type Snapshot,
} from '../src/index.ts';

const player = (id: number): PlayerState => ({ id, car: -1, x: 123.456, y: 34.2, z: -511.9, vx: 3.5, vy: -2, vz: 0.25, facing: -2.1, grounded: true, weapon: 'rifle', health: 63, pitch: -0.5, aiming: true, reloading: false, down: true, knockedOut: false, passive: true, protected: false });
const car = (i: number): CarState => ({ i, px: -400.123, py: 0.62, pz: 399.9, x: 0.1, y: -0.7, z: 0.05, w: 0.705, vx: 50, vy: -1, vz: -20, wx: 0.1, wy: 2.5, wz: -0.3, steer: -0.4, braking: true, awake: true, health: 0.4, npc: true });
const fight = { ...createCombat(), health: 41.5, armor: 12.25, weapon: 'pistol' as const, passive: true, strike: 'kick' as const, strikeIn: 7, calm: 60_000, cash: 123_456 };
const effect = { n: 65_535, kind: 'hurt' as const, by: 2, target: 3, weapon: 'bat' as const, strike: 2, amount: 25, x: 1, y: 2, z: 3 };
const snapshot = (over: Partial<Snapshot> = {}): Snapshot => ({ epoch: 3, tick: 99_999, ack: 4321, slack: 2, hours: 21.5, self: { ...player(1), sinceGrounded: Infinity, jumpQueued: 0.1, jumpHeld: true, combat: fight }, players: [player(2), player(3)], cars: [car(0), car(41)], pvp: true, pickups: 0xf0000001, targets: 0b101, drops: [{ id: 9, amount: 400, x: 5, y: 6, z: 7 }], effects: [effect], fighters: [{ id: 2, combat: fight }], folk: null, ...over });

describe('binary packets', () => {
  test('a snapshot survives the trip within its rounding', () => {
    const out = decodePacket(encodeSnapshot(snapshot()));
    if (out?.type !== 'snapshot') throw new Error('wrong type');
    const { data } = out;
    expect(data).toMatchObject({ epoch: 3, tick: 99_999, ack: 4321, slack: 2 });
    expect(data.hours).toBeCloseTo(21.5, 2);
    expect(data.self!.x).toBeCloseTo(123.456, 4);
    expect(data.self).toMatchObject({ sinceGrounded: Infinity, jumpHeld: true, car: -1 });
    expect(data.players[1]!.x).toBeCloseTo(123.456, 3);
    expect(data.players[1]!.facing).toBeCloseTo(-2.1, 3);
    expect(data).toMatchObject({ pvp: true, pickups: 0xf0000001, targets: 0b101, drops: [{ id: 9, amount: 400 }], effects: [{ n: 65_535, kind: 'hurt', by: 2, target: 3, weapon: 'bat', strike: 2, amount: 25 }] });
    expect(data.self!.combat).toEqual(fight);
    expect(data.fighters).toEqual([{ id: 2, combat: fight }]);
    expect(data.players[0]).toMatchObject({ weapon: 'rifle', health: 63, pitch: -0.5, aiming: true, down: true, passive: true, knockedOut: false });
    const c = data.cars[1]!;
    expect(c.health).toBeCloseTo(0.4, 2);
    expect(c.i).toBe(41);
    expect(c.pz).toBeCloseTo(399.9, 3);
    const n = Math.hypot(0.1, 0.7, 0.05, 0.705);
    const dot = Math.abs(c.x * 0.1 + c.y * -0.7 + c.z * 0.05 + c.w * 0.705) / n;
    expect(dot).toBeGreaterThan(0.99999);
    expect(c.steer).toBeCloseTo(-0.4, 1);
  });
  test('never exceeds the packet limit, keeping the first cars', () => {
    const big = encodeSnapshot(snapshot({ players: [2, 3, 4, 5, 6, 7, 8].map(player), cars: Array.from({ length: 60 }, (_, i) => car(i)) }));
    expect(big.byteLength).toBeLessThanOrEqual(SNAPSHOT_LIMIT);
    const out = decodePacket(big);
    if (out?.type !== 'snapshot') throw new Error('wrong type');
    expect(out.data.cars.length).toBeGreaterThan(25);
    expect(out.data.cars[0]!.i).toBe(0);
  });
  test('any rotation survives', () => {
    for (let i = 0; i < 200; i++) {
      const v = [0, 1, 2, 3].map((k) => Math.sin(i * 1.7 + k * 2.3 + (i % 7)));
      const n = Math.hypot(...v), [x, y, z, w] = v.map((a) => a / n) as [number, number, number, number];
      const r = new ByteReader(new ByteWriter().rotation({ x, y, z, w }).done()).rotation();
      expect(Math.abs(r.x * x + r.y * y + r.z * z + r.w * w)).toBeGreaterThan(0.99999);
    }
  });
  test('prediction uses the same rounded input as the host', () => {
    const input = roundInput({ ...emptyInput(), moveX: 0.333, moveY: 0.777, yaw: 2.2222, jump: true, pitch: 0.4321, fire: true, aim: true, kick: true, reload: true, slot: 3 });
    expect(roundInput(input)).toEqual(input);
    const out = decodePacket(encodeInput({ epoch: 1, last: 5, view: 77, frames: [input] }));
    expect(out).toEqual({ type: 'input', data: { epoch: 1, last: 5, view: 77, frames: [input] } });
  });
  test('damaged, cut short and random packets are refused without throwing', () => {
    const good = new Uint8Array(encodeSnapshot(snapshot()));
    for (let n = 0; n < good.length; n++) expect(decodePacket(good.slice(0, n).buffer)).toBeNull();
    expect(decodePacket(new Uint8Array([...good, 0]).buffer)).toBeNull();
    let seed = 7;
    for (let i = 0; i < 3000; i++) {
      const junk = Uint8Array.from({ length: i % 90 }, () => (seed = (seed * 48271) % 2147483647) & 255);
      if (junk.length) junk[0] = (i % 4) + 0;
      expect(() => decodePacket(junk.buffer)).not.toThrow();
    }
    expect(decodePacket(encodeInput({ epoch: 1, last: 900, view: 1, frames: Array.from({ length: 9 }, emptyInput) }))).toBeNull();
  });
});

describe('input queue', () => {
  const f = (moveX: number) => ({ ...emptyInput(), moveX });
  test('uses one input a tick, however fast they arrive', () => {
    const q = new InputQueue();
    q.push(8, Array.from({ length: 8 }, () => f(1)));
    q.push(16, Array.from({ length: 8 }, () => f(1)));
    for (let i = 1; i <= 5; i++) { q.next(); expect(q.ack).toBe(i); }
  });
  test('repeats and reordering change nothing', () => {
    const q = new InputQueue();
    q.push(2, [f(0.1), f(0.2)]);
    q.push(4, [f(0.1), f(0.2), f(0.3), f(0.4)]);
    q.push(3, [f(0.9), f(0.9), f(0.9)]);
    expect([1, 2, 3, 4].map(() => q.next().frame.moveX)).toEqual([0.1, 0.2, 0.3, 0.4]);
    q.push(4, [f(0.9)]);
    expect(q.next().fresh).toBe(false);
  });
  test('waits for late input, then gives up and stops', () => {
    const q = new InputQueue();
    q.push(1, [f(1)]);
    q.next();
    for (let i = 0; i < 15; i++) expect(q.next()).toMatchObject({ waiting: true, fresh: false });
    expect(q.next()).toMatchObject({ waiting: false, frame: { moveX: 0 } });
    expect(q.ack).toBe(1);
  });
  test('fills a lost input without repeating a button tap', () => {
    const q = new InputQueue();
    q.push(1, [{ ...f(1), use: true }]);
    q.push(3, [f(0.5)]);
    q.next();
    expect(q.next().frame).toMatchObject({ moveX: 1, use: false });
    expect(q.next().frame.moveX).toBe(0.5);
  });
  test('drops a long backlog and ignores absurd numbers', () => {
    const q = new InputQueue();
    for (let i = 8; i <= 80; i += 8) q.push(i, Array.from({ length: 8 }, () => f(1)));
    expect(80 - q.ack).toBeLessThan(31);
    const before = q.ack;
    q.push(4_000_000_000, [f(1)]);
    expect(q.ack).toBe(before);
  });
});

describe('playout', () => {
  test('follows the host smoothly through jitter and finds states around a moment', () => {
    const clock = new PlayoutClock();
    const arrivals = Array.from({ length: 200 }, (_, i) => ({ tick: i * 3, at: i * 50 + 80 + ((i * 37) % 40) }));
    const steps: number[] = [];
    let last = 0, late = 0, newest = 0;
    for (let n = 0; n < 580; n++) {
      const now = (n * 1000) / 60;
      while (arrivals[0] && arrivals[0].at <= now) { const a = arrivals.shift()!; clock.arrived(a.tick, now); newest = a.tick; }
      const at = clock.advance(now);
      if (n > 120) { steps.push(at - last); if (at > newest) late++; }
      last = at;
    }
    expect(Math.min(...steps)).toBeGreaterThan(0.7);
    expect(Math.max(...steps)).toBeLessThan(1.3);
    expect(late).toBeLessThan(steps.length * 0.05);
    expect(clock.delayMs).toBeLessThan(180);
  });
  test('track', () => {
    const t = new Track<number>();
    expect(t.around(1)).toBeNull();
    t.add(10, 1); t.add(13, 2); t.add(12, 99);
    expect(t.around(11.5)).toEqual({ a: 1, b: 2, t: 0.5, ahead: 0 });
    expect(t.around(15)).toMatchObject({ a: 2, ahead: 2 });
    expect(t.around(2)).toMatchObject({ a: 1, t: 0 });
  });
});

describe('text rules', () => {
  test('ordinary chat is untouched', () => {
    for (const s of ['meet at the docks!', 'Nice shot :)', 'I need assistance in Scunthorpe', 'classic bass player', 'the class assassin passed', 'dickens wrote it', 'grape and drapes', 'gg 10-4', 'see you at 10:30, bring 2 vans', 'it was 100% cooler!!!', 'héllo ça va', 'こんにちは', 'a b c d']) expect(filterChat(s)).toBe(s);
  });
  test('blocked words are starred, including common disguises', () => {
    for (const s of ['fuck', 'FUUUCK', 'f.u.c.k', 'f u c k', 'sh1t', '$hit', 'fucking', 'fück']) expect(filterChat(`you ${s} ok`)).toBe('you *** ok');
  });
  test('links and contact details are removed', () => {
    expect(filterChat('go to https://bad.example/x now')).toBe('go to [link removed] now');
    expect(filterChat('join discord.gg/abc')).toBe('join [link removed]');
    expect(filterChat('mail me@site.com')).toBe('mail [removed]');
    expect(filterChat('call +44 7700 900123 ok')).toBe('call [removed] ok');
  });
  test('hidden characters and length are handled', () => {
    expect(filterChat('a\u202eb\u0000c\n\nd')).toBe('a b c d');
    expect(filterChat('x'.repeat(5000)).length).toBe(160);
    expect(filterChat(42)).toBe('');
  });
  test('names', () => {
    expect(cleanName('  Ash  ')).toBe('Ash');
    for (const bad of ['', '   ', 'fuck', '<b>x</b>', null, 'www.x.com']) expect(cleanName(bad)).toBe('Courier');
    expect(cleanName('A name that is far too long').length).toBeLessThanOrEqual(16);
  });
  test('token bucket allows a burst, then a steady rate', () => {
    const b = new TokenBucket(3, 1);
    expect([0, 0, 0, 0].map((t) => b.take(t))).toEqual([true, true, true, false]);
    expect(b.take(1000)).toBe(true);
    expect(b.take(1100)).toBe(false);
  });
});

describe('messages', () => {
  test('room codes', () => {
    const code = roomCode(Uint8Array.from({ length: 24 }, (_, i) => i * 9))!;
    expect(parseCode(code)).toBe(code);
    expect(parseCode(` ${code.toLowerCase().slice(0, 3)}-${code.slice(3)} `)).toBe(code);
    for (const bad of ['', 'ABC', 'ABCDE0', 'ABCDEFG', '../../x']) expect(parseCode(bad)).toBeNull();
    expect(roomCode(new Uint8Array(24).fill(255))).toBeNull();
  });
  test('peer events are checked and cleaned', () => {
    expect(parseEvent('{"t":"chat","from":2,"text":"fuck off"}')).toEqual({ t: 'chat', from: 2, text: '*** off' });
    expect(parseEvent('{"t":"hello","epoch":1,"name":"<i>"}')).toEqual({ t: 'hello', epoch: 1, name: 'Courier' });
    for (const bad of ['', 'null', '[]', '{"t":"chat","from":-1,"text":"x"}', '{"t":"roster","epoch":1,"players":[{"id":0}]}', '{"t":"kill"}', `{"t":"chat","from":1,"text":"${'x'.repeat(5000)}"}`]) expect(parseEvent(bad)).toBeNull();
  });
  test('server messages are checked', () => {
    expect(parseToServer('{"t":"signal","to":2,"data":{"x":1}}')).toEqual({ t: 'signal', to: 2, data: { x: 1 } });
    for (const bad of [new ArrayBuffer(4), '{', '{"t":"signal","to":"2","data":{}}', '{"t":"fit","score":1000}', '{"t":"host"}', JSON.stringify({ t: 'signal', to: 2, data: { x: 'y'.repeat(20_000) } })]) expect(parseToServer(bad)).toBeNull();
  });
});
