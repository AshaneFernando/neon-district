import { describe, expect, test } from 'vitest';
import {
  askPassive, canHurt, collect, COMBAT, combatPlaces, createCombat, direction, emptyInput, generateCity, gunDamage, GUNS, hurt, inReach, isSafe, limitInput,
  parseEvent, rayBox, rayPerson, revive, scatter, stepCombat, STRIKES, TICK_RATE, type Attack, type CombatState, type InputFrame,
} from '../src/index.ts';

function run(s: CombatState, input: Partial<InputFrame>, ticks: number, driving = false): Attack[] {
  const out: Attack[] = [];
  for (let i = 0; i < ticks; i++) {
    const a = stepCombat(s, limitInput(s, { ...emptyInput(), ...input }), driving);
    if (a) out.push(a);
  }
  return out;
}
const armed = (over: Partial<CombatState> = {}): CombatState => ({ ...createCombat(), owned: 15, rifleAmmo: 30, rifleSpare: 60, ...over });
const shots = (a: Attack[]) => a.filter((x) => x.kind === 'shot').length;

describe('weapons', () => {
  test('a rifle fires at its own rate and stops when empty', () => {
    const s = armed({ weapon: 'rifle' });
    expect(shots(run(s, { fire: true }, 60))).toBe(Math.ceil(60 / GUNS.rifle.every));
    run(s, { fire: true }, 600);
    expect(s.rifleAmmo).toBe(0);
    expect(shots(run(s, { fire: true }, 600))).toBe(0);
  });
  test('a pistol needs a new press for each shot, and pressing faster does not help', () => {
    const s = armed({ weapon: 'pistol' });
    expect(shots(run(s, { fire: true }, 120))).toBe(1);
    let n = 0;
    for (let i = 0; i < 120; i++) n += shots(run(s, { fire: i % 2 === 0 }, 1));
    expect(n).toBeLessThanOrEqual(Math.ceil(120 / GUNS.pistol.every));
    expect(n).toBeGreaterThan(5);
  });
  test('reloading takes time and only moves rounds that exist', () => {
    const s = armed({ weapon: 'pistol', pistolAmmo: 2, pistolSpare: 5 });
    run(s, { reload: true }, 1);
    expect(shots(run(s, { fire: true }, GUNS.pistol.reload - 1))).toBe(0);
    run(s, {}, 2);
    expect([s.pistolAmmo, s.pistolSpare]).toEqual([7, 0]);
    run(s, { reload: true }, 200);
    expect([s.pistolAmmo, s.pistolSpare]).toEqual([7, 0]);
  });
  test('firing an empty gun starts a reload', () => {
    const s = armed({ weapon: 'pistol', pistolAmmo: 0, pistolSpare: 12 });
    run(s, { fire: true }, 1);
    expect(s.reload).toBeGreaterThan(0);
  });
  test('cannot select a weapon that is not owned', () => {
    const s = createCombat();
    run(s, { slot: 4 }, 1);
    expect(s.weapon).toBe('fists');
    run(s, { slot: 3 }, 1);
    expect(s.weapon).toBe('pistol');
  });
  test('a blow lands after its windup, once, and cannot be hurried', () => {
    const s = createCombat();
    const a = run(s, { kick: true }, STRIKES.kick.every);
    expect(a).toEqual([{ kind: 'start', strike: 'kick' }, { kind: 'land', strike: 'kick' }]);
  });
  test('no attacks while driving, down, knocked out or passive', () => {
    expect(run(armed({ weapon: 'rifle' }), { fire: true, kick: true }, 60, true)).toEqual([]);
    expect(run(armed({ weapon: 'rifle', down: 200 }), { fire: true, kick: true }, 60)).toEqual([]);
    expect(run(armed({ weapon: 'rifle', knockedOut: 200 }), { fire: true, kick: true }, 60)).toEqual([]);
    expect(run(armed({ weapon: 'rifle', passive: true }), { fire: true, kick: true }, 60)).toEqual([]);
  });
  test('damage falls with distance and ends at the range', () => {
    expect(gunDamage(GUNS.pistol, 10, false)).toBe(18);
    expect(gunDamage(GUNS.pistol, 60, false)).toBeCloseTo(9);
    expect(gunDamage(GUNS.pistol, 60.1, true)).toBe(0);
    expect(gunDamage(GUNS.pistol, 10, true)).toBeGreaterThan(25);
  });
});

describe('health', () => {
  test('armour is used first, then health, then a knockout that needs the host to end it', () => {
    const s = armed({ armor: 30 });
    hurt(s, 50, 0);
    expect([s.armor, s.health]).toEqual([0, 80]);
    expect(hurt(s, 500, 0).knockedOut).toBe(true);
    expect(hurt(s, 500, 0).taken).toBe(0);
    run(s, {}, 1000);
    expect([s.health, s.knockedOut]).toEqual([0, 1]);
    revive(s);
    expect(s).toMatchObject({ health: 100, knockedOut: 0, protection: COMBAT.protected });
  });
  test('comes back slowly after rest, and only to half', () => {
    const s = armed({ health: 100 });
    hurt(s, 80, 0);
    run(s, {}, COMBAT.regenAfter - 1);
    expect(s.health).toBeCloseTo(20);
    run(s, {}, 5 * TICK_RATE);
    expect(s.health).toBeCloseTo(40, 0);
    run(s, {}, 60 * TICK_RATE);
    expect(s.health).toBe(50);
  });
  test('two kicks knock someone down, and they cannot move until they are up', () => {
    const s = armed();
    expect(hurt(s, 1, 60).knockedDown).toBe(false);
    expect(hurt(s, 1, 60).knockedDown).toBe(true);
    expect(limitInput(s, { ...emptyInput(), moveY: 1, use: true })).toMatchObject({ moveY: 0, use: false });
    run(s, {}, COMBAT.down);
    expect(limitInput(s, { ...emptyInput(), moveY: 1 }).moveY).toBe(1);
  });
  test('damage that is not a real number does nothing', () => {
    const s = armed();
    for (const d of [NaN, -5, 0]) hurt(s, d, 10);
    expect(s.health).toBe(100);
  });
  test('attacking gives up protection', () => {
    const s = armed({ weapon: 'rifle', protection: 100 });
    run(s, { fire: true }, 1);
    expect(s.protection).toBe(0);
  });
});

describe('who may be hurt', () => {
  const who = (over: Partial<CombatState> = {}, safe = false) => ({ combat: armed(over), safe });
  test('only with PvP on, outside safe zones, with neither passive nor protected', () => {
    expect(canHurt(who(), who(), true)).toBe(true);
    expect(canHurt(who(), who(), false)).toBe(false);
    expect(canHurt(who({ passive: true }), who(), true)).toBe(false);
    expect(canHurt(who(), who({ passive: true }), true)).toBe(false);
    expect(canHurt(who({}, true), who(), true)).toBe(false);
    expect(canHurt(who(), who({}, true), true)).toBe(false);
    expect(canHurt(who(), who({ protection: 1 }), true)).toBe(false);
  });
  test('passive mode cannot be used to escape a fight, and takes time', () => {
    const s = armed({ calm: 0 });
    expect(askPassive(s, true)).toBe(false);
    run(s, {}, COMBAT.passiveCalm);
    expect(askPassive(s, true)).toBe(true);
    run(s, {}, COMBAT.passiveOn - 1);
    expect(s.passive).toBe(false);
    hurt(s, 1, 0);
    run(s, {}, 100);
    expect(s.passive).toBe(false);
    run(s, {}, COMBAT.passiveCalm);
    askPassive(s, true);
    run(s, {}, COMBAT.passiveOn);
    expect(s.passive).toBe(true);
    askPassive(s, false);
    run(s, {}, COMBAT.passiveOff);
    expect(s.passive).toBe(false);
  });
});

describe('pickups', () => {
  test('are refused when useless, and never exceed the limits', () => {
    const s = createCombat();
    expect(collect(s, 'health')).toBe(false);
    expect(collect(s, 'bat')).toBe(true);
    expect(collect(s, 'bat')).toBe(false);
    expect(collect(s, 'rifle')).toBe(true);
    expect([s.rifleAmmo, s.rifleSpare]).toEqual([30, 30]);
    for (let i = 0; i < 9; i++) collect(s, 'rifle');
    expect(s.rifleSpare).toBe(GUNS.rifle.spare);
    for (let i = 0; i < 9; i++) collect(s, 'armor');
    expect(s.armor).toBe(100);
  });
  test('stand in the open, outside safe zones, and fit in the packet', () => {
    const { pickups, targets } = combatPlaces(), city = generateCity();
    expect(pickups.length).toBeGreaterThan(20);
    expect(pickups.length).toBeLessThanOrEqual(32);
    expect(targets).toHaveLength(6);
    for (const p of pickups) expect(isSafe(city, p)).toBe(false);
    expect(new Set(pickups.map((p) => p.kind)).size).toBe(5);
  });
});

describe('aim', () => {
  const at = { x: 0, y: 1.5, z: 0 };
  test('yaw and pitch point where the camera does', () => {
    expect(direction(0, 0)).toMatchObject({ y: 0, z: -1 });
    expect(direction(Math.PI / 2, 0).x).toBeCloseTo(-1);
    expect(direction(0, 0.5).y).toBeGreaterThan(0.4);
  });
  test('scatter stays in its cone, is spread out, and is the same everywhere', () => {
    const d = direction(1, 0.2);
    let far = 0;
    for (let i = 0; i < 500; i++) {
      const s = scatter(d, 0.05, 3, i), angle = Math.acos(Math.min(1, s.x * d.x + s.y * d.y + s.z * d.z));
      expect(angle).toBeLessThanOrEqual(0.0501);
      far = Math.max(far, angle);
    }
    expect(far).toBeGreaterThan(0.045);
    expect(scatter(d, 0.05, 3, 7)).toEqual(scatter(d, 0.05, 3, 7));
  });
  test('hits bodies and heads, and misses beside and above them', () => {
    const f = { x: 0, y: 0, z: -10 }, d = { x: 0, y: 0, z: -1 };
    expect(rayPerson({ ...at, y: 1 }, d, f, false)).toMatchObject({ head: false });
    expect(rayPerson({ ...at, y: 1.64 }, d, f, false)).toMatchObject({ head: true });
    expect(rayPerson({ ...at, y: 1.9 }, d, f, false)).toBeNull();
    expect(rayPerson({ ...at, x: 0.4 }, d, f, false)).toBeNull();
    expect(rayPerson(at, { x: 0, y: 0, z: 1 }, f, false)).toBeNull();
    expect(rayPerson({ ...at, y: 1.2 }, d, f, true)).toBeNull();
  });
  test('meets a turned box at its side', () => {
    const turned = { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 };
    expect(rayBox({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 }, { x: 0, y: 0, z: -10 }, turned, { x: 1, y: 1, z: 3 }, 0)!.distance).toBeCloseTo(9);
    expect(rayBox({ x: 2, y: 0, z: 0 }, { x: 0, y: 0, z: -1 }, { x: 0, y: 0, z: -10 }, turned, { x: 1, y: 1, z: 3 }, 0)!.distance).toBeCloseTo(9);
    expect(rayBox({ x: 3.1, y: 0, z: 0 }, { x: 0, y: 0, z: -1 }, { x: 0, y: 0, z: -10 }, turned, { x: 1, y: 1, z: 3 }, 0)).toBeNull();
  });
  test('blows reach only what is close and in front', () => {
    const o = { x: 0, y: 0, z: 0 };
    expect(inReach(o, 0, { x: 0, y: 0, z: 1.5 }, 1.5, 0.9)).toBe(true);
    expect(inReach(o, 0, { x: 0, y: 0, z: 2 }, 1.5, 0.9)).toBe(false);
    expect(inReach(o, 0, { x: 0, y: 0, z: -1 }, 1.5, 0.9)).toBe(false);
    expect(inReach(o, 0, { x: 0, y: 2, z: 1 }, 1.5, 0.9)).toBe(false);
  });
});

test('combat messages are checked', () => {
  expect(parseEvent('{"t":"passive","on":true}')).toEqual({ t: 'passive', on: true });
  expect(parseEvent('{"t":"passive","on":1}')).toBeNull();
  expect(parseEvent('{"t":"out","who":2,"by":0,"cause":"car"}')).toEqual({ t: 'out', who: 2, by: 0, cause: 'car' });
  expect(parseEvent('{"t":"out","who":2,"by":1,"cause":"<b>"}')).toBeNull();
  expect(parseEvent('{"t":"scores","scores":[{"id":1,"knockouts":1,"times":2,"cash":-3}]}')).toBeNull();
  expect(parseEvent('{"t":"scores","scores":[{"id":1,"knockouts":1,"times":2,"cash":3}]}')).toEqual({ t: 'scores', scores: [{ id: 1, knockouts: 1, times: 2, cash: 3 }] });
});
