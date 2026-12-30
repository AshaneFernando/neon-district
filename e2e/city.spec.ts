import { expect, test, type Page } from '@playwright/test';

interface Vec { x: number; y: number; z: number }
interface Vehicle { body: { position: Vec; speed: number; spec: { name: string } } }
interface DebugGame {
  presetName: string;
  driving: Vehicle | null;
  avatar: { clip: string };
  camera: { yaw: number };
  city: { loaded: number };
  fleet: { vehicles: Vehicle[] };
  view: { drawCalls: number; triangles: number; renderer: { getContext(): WebGL2RenderingContext; info: { memory: { geometries: number } } } };
  player: { position: Vec; state: { grounded: boolean; vx: number; vz: number }; teleport(to: Vec, facing: number): void };
  setTime(hours: number): void;
}
declare global { interface Window { calder: DebugGame } }

async function open(page: Page, quality = 'low'): Promise<string[]> {
  const problems: string[] = [];
  // X3595 is compiler advice about a loop inside the ambient occlusion library, not a failure.
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => { if ((m.type() === 'error' || /THREE|WebGL.*(error|invalid)/i.test(m.text())) && !/warning X3595/.test(m.text())) problems.push(m.text()); });
  // Only one window on the machine can hold the pointer, so parallel tests would pause each other.
  await page.addInitScript(() => { HTMLCanvasElement.prototype.requestPointerLock = () => Promise.resolve(); });
  await page.addInitScript((q) => localStorage.setItem('calder.settings', JSON.stringify({ quality: q })), quality);
  await page.goto('/?debug');
  await page.getByRole('button', { name: 'Play', exact: true }).click({ timeout: 30_000 });
  return problems;
}
const player = (page: Page) => page.evaluate(() => ({ ...window.calder.player.position, grounded: window.calder.player.state.grounded, clip: window.calder.avatar.clip, speed: Math.hypot(window.calder.player.state.vx, window.calder.player.state.vz) }));
const car = (page: Page) => page.evaluate(() => { const b = window.calder.driving?.body; return b ? { ...b.position, speed: b.speed, name: b.spec.name } : null; });
const besideCar = (page: Page) => page.evaluate(() => { const w = window.calder.world, p = w.cars[w.city.parking.length - 3]!.position; window.calder.player.teleport({ x: p.x, y: 0.2, z: p.z - 1.7 }, 0); });

test('walks, jumps, pauses, then drives a car and gets out @smoke', async ({ page }) => {
  const problems = await open(page);
  await expect.poll(async () => (await player(page)).grounded).toBe(true);
  const start = await player(page);
  await page.keyboard.down('KeyD');
  await expect.poll(async () => Math.abs((await player(page)).x - start.x), { timeout: 10_000 }).toBeGreaterThan(2);
  await page.keyboard.up('KeyD');
  await page.keyboard.press('Space');
  await expect.poll(async () => (await player(page)).y, { intervals: [20] }).toBeGreaterThan(0.5);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Paused' })).toBeVisible();
  await page.getByRole('button', { name: 'Resume' }).click();

  await besideCar(page);
  await expect(page.getByText('Drive the Vesper GT')).toBeVisible();
  await page.keyboard.press('KeyF');
  await expect.poll(async () => (await car(page))?.name).toBe('Vesper GT');
  await page.keyboard.down('KeyW');
  await expect.poll(async () => (await car(page))!.speed, { timeout: 15_000 }).toBeGreaterThan(8);
  await page.keyboard.up('KeyW');
  await page.keyboard.down('KeyS');
  await expect.poll(async () => (await car(page))!.speed, { timeout: 15_000, intervals: [30] }).toBeLessThan(3);
  await page.keyboard.up('KeyS');
  await page.keyboard.press('KeyF');
  await expect.poll(() => car(page)).toBeNull();
  await expect.poll(async () => (await player(page)).grounded).toBe(true);
  expect(problems).toEqual([]);
});

test('streams the city without leaking or going over budget', async ({ page }) => {
  const problems = await open(page, 'medium');
  const visit = async (x: number, y: number, z: number) => {
    await page.evaluate(([x, y, z]) => window.calder.player.teleport({ x: x!, y: y!, z: z! }, 0), [x, y, z]);
    // One chunk is built per frame, so wait for the count to settle.
    let last = -1;
    await expect.poll(async () => { const n = await page.evaluate(() => window.calder.city.loaded); const same = n === last; last = n; return same; }, { intervals: [250], timeout: 10_000 }).toBe(true);
    return page.evaluate(() => ({ loaded: window.calder.city.loaded, geometries: window.calder.view.renderer.info.memory.geometries, draws: window.calder.view.drawCalls, triangles: window.calder.view.triangles }));
  };
  const first = await visit(-440, 34.3, -472);
  for (const [x, y, z] of [[440, 0.3, 380], [1, 0.3, 94.5], [440, 34.3, -472], [-300, 0.3, 390]] as const) {
    const s = await visit(x, y, z);
    expect(s.draws).toBeLessThan(500);
    expect(s.triangles).toBeLessThan(900_000);
  }
  const back = await visit(-440, 34.3, -472);
  expect(back.loaded).toBe(first.loaded);
  expect(Math.abs(back.geometries - first.geometries)).toBeLessThan(25);
  expect(problems).toEqual([]);
});

test('switches quality at day and night while running', async ({ page }) => {
  const problems = await open(page, 'high');
  for (const [name, hour] of [['medium', 22], ['low', 6.5], ['high', 12]] as const) {
    await page.keyboard.press('Escape');
    await page.getByLabel('Graphics quality').selectOption(name);
    await page.evaluate((h) => window.calder.setTime(h), hour);
    await page.getByRole('button', { name: 'Resume' }).click();
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => window.calder.presetName)).toBe(name);
    expect(await page.evaluate(() => window.calder.view.renderer.getContext().getError())).toBe(0);
  }
  expect(problems).toEqual([]);
});

test('driving into the harbour puts you back on land', async ({ page }) => {
  const problems = await open(page);
  await page.evaluate(() => window.calder.player.teleport({ x: -300, y: 0.3, z: 404 }, 0));
  await expect.poll(async () => { const p = await player(page); return p.grounded && p.z < 400; }, { timeout: 10_000 }).toBe(true);
  expect(problems).toEqual([]);
});

test('touch controls walk and drive @touch', async ({ page }) => {
  const problems = await open(page);
  await expect(page.getByRole('button', { name: 'Jump' })).toBeVisible();
  const start = await player(page);
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: { x: number; y: number; id: number }[]) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });
  const stick = async (x: number, y: number) => { await touch('touchStart', [{ x: 150, y: 250, id: 1 }]); await touch('touchMove', [{ x: 150 + x, y: 250 + y, id: 1 }]); };
  await stick(60, 0);
  await expect.poll(async () => Math.abs((await player(page)).x - start.x), { timeout: 10_000 }).toBeGreaterThan(1.5);
  await touch('touchEnd', []);
  await besideCar(page);
  await page.getByRole('button', { name: 'Drive', exact: true }).tap();
  await expect.poll(async () => (await car(page))?.name).toBe('Vesper GT');
  await stick(0, -60);
  await expect.poll(async () => (await car(page))!.speed, { timeout: 15_000 }).toBeGreaterThan(5);
  await touch('touchEnd', []);
  await expect(page.getByRole('button', { name: 'Exit' })).toBeVisible();
  expect(problems).toEqual([]);
});

test('touch aim help, firing and the weapon wheel @touch', async ({ page }) => {
  const problems = await open(page);
  type Fight = { world: { place(p: unknown, at: Vec & { yaw: number }): void; muzzleLine(p: unknown, yaw: number): Vec }; fights: { targets: { position: Vec }[] }; online: { me: { combat: { weapon: string; pistolAmmo: number; owned: number } }; role: { targets: number } }; camera: { yaw: number; pitch: number } };
  const start = () => page.evaluate(() => { const g = window.calder as unknown as Fight, t = g.fights.targets[0]!.position; g.world.place(g.online.me, { x: t.x, y: t.y, z: t.z + 9, yaw: Math.PI }); });
  await start();
  await page.getByRole('button', { name: 'Weapon', exact: true }).tap();
  await page.getByRole('menuitem', { name: /Pistol/ }).tap();
  await expect(page.locator('.held')).toHaveText('Pistol');
  // Four degrees off, the view should settle on the target.
  const off = () => page.evaluate(() => { const g = window.calder as unknown as Fight, t = g.fights.targets[0]!.position, f = g.world.muzzleLine(g.online.me, g.camera.yaw); return Math.atan2(f.x - t.x, f.z - t.z) - g.camera.yaw; });
  await page.evaluate((d) => { const g = window.calder as unknown as Fight; g.camera.yaw += d - 0.07; g.camera.pitch = 0.03; }, await off());
  await page.getByRole('button', { name: 'Aim' }).tap();
  await expect.poll(async () => Math.abs(await off()), { timeout: 10_000 }).toBeLessThan(0.01);
  await page.getByRole('button', { name: 'Fire' }).tap();
  await expect(page.locator('.ammo b')).toHaveText('11');
  await expect.poll(() => page.evaluate(() => (window.calder as unknown as Fight).online.role.targets & 1), { intervals: [50] }).toBe(0);
  expect(problems).toEqual([]);
});
