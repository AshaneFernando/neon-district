import { expect, test, type Page } from '@playwright/test';

interface DebugGame {
  presetName: string;
  avatar: { clip: string };
  camera: { yaw: number };
  view: { drawCalls: number; renderer: { getContext(): WebGL2RenderingContext } };
  player: { position: { x: number; y: number; z: number }; previous: { x: number; y: number; z: number }; state: { grounded: boolean; vx: number; vz: number }; body: { setTranslation(v: object, wake: boolean): void } };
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
  await page.getByRole('button', { name: 'Play' }).click({ timeout: 25_000 });
  return problems;
}
const player = (page: Page) => page.evaluate(() => ({ ...window.calder.player.position, grounded: window.calder.player.state.grounded, clip: window.calder.avatar.clip, speed: Math.hypot(window.calder.player.state.vx, window.calder.player.state.vz) }));
const place = (page: Page, x: number, y: number, z: number, yaw = 0) => page.evaluate(([x, y, z, yaw]) => {
  const { player, camera } = window.calder;
  Object.assign(player.position, { x, y, z });
  Object.assign(player.previous, { x, y, z });
  player.body.setTranslation({ x, y: y! + 0.92, z }, true);
  camera.yaw = yaw!;
}, [x, y, z, yaw]);

test('loads, walks, jumps and pauses without errors @smoke', async ({ page }) => {
  const problems = await open(page);
  await expect.poll(async () => (await player(page)).grounded).toBe(true);
  const start = await player(page);
  await page.keyboard.down('KeyW');
  await expect.poll(async () => (await player(page)).z, { timeout: 8_000 }).toBeLessThan(start.z - 2);
  expect((await player(page)).clip).toBe('Jog_Fwd_Loop');
  await page.keyboard.up('KeyW');
  await page.keyboard.press('Space');
  await expect.poll(async () => (await player(page)).y, { intervals: [20] }).toBeGreaterThan(0.4);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Paused' })).toBeVisible();
  await page.getByRole('button', { name: 'Resume' }).click();
  await expect(page.getByRole('dialog', { name: 'Paused' })).toBeHidden();
  expect(problems).toEqual([]);
});

test('climbs stairs', async ({ page }) => {
  await open(page);
  await place(page, 0, 0.05, -6);
  await page.keyboard.down('KeyW');
  await expect.poll(async () => (await player(page)).y, { timeout: 8_000 }).toBeGreaterThan(2.6);
});

test('climbs a 45 degree slope but not a 60 degree one', async ({ page }) => {
  await open(page);
  await place(page, -18, 0.05, -8.5);
  await page.keyboard.down('KeyW');
  await expect.poll(async () => (await player(page)).y, { timeout: 8_000 }).toBeGreaterThan(2.9);
  await place(page, -12, 0.05, -8.5);
  await page.waitForTimeout(3000);
  expect((await player(page)).y).toBeLessThan(0.8);
});

test('walls stop the player', async ({ page }) => {
  await open(page);
  await place(page, 0, 0.05, 56, Math.PI);
  await page.keyboard.down('KeyW');
  await page.keyboard.down('ShiftLeft');
  await page.waitForTimeout(3000);
  const p = await player(page);
  expect(p.z).toBeLessThan(59.4);
  expect(p.speed).toBeLessThan(0.5);
});

test('switches between every quality preset while running', async ({ page }) => {
  const problems = await open(page, 'high');
  for (const name of ['medium', 'low', 'high', 'low', 'medium', 'high']) {
    await page.keyboard.press('Escape');
    await page.getByLabel('Graphics quality').selectOption(name);
    await page.getByRole('button', { name: 'Resume' }).click();
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => window.calder.presetName)).toBe(name);
    expect(await page.evaluate(() => window.calder.view.renderer.getContext().getError())).toBe(0);
  }
  expect(problems).toEqual([]);
});

test('touch joystick moves the player @touch', async ({ page }) => {
  const problems = await open(page);
  await expect(page.getByRole('button', { name: 'Jump' })).toBeVisible();
  const start = await player(page);
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: { x: number; y: number; id: number }[]) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });
  await touch('touchStart', [{ x: 150, y: 250, id: 1 }]);
  await touch('touchMove', [{ x: 150, y: 190, id: 1 }]);
  await expect.poll(async () => (await player(page)).z, { timeout: 8_000 }).toBeLessThan(start.z - 2);
  await touch('touchEnd', []);
  await expect.poll(async () => (await player(page)).speed).toBeLessThan(0.1);
  expect(problems).toEqual([]);
});
