import { expect, test, type Browser, type Page } from '@playwright/test';

interface Vec { x: number; y: number; z: number }
interface Life {
  camera: { yaw: number };
  online: { me: { cash?: number; car: number; combat: { cash?: number } }; room: { code: string } | null; role: { kind: string; ready?: boolean; walkers: Iterable<{ n: number; x: number; z: number }>; jobs: { n: number; phase: string; racers: { id: number; car: number }[] }[] } };
  world: { cars: { npc: boolean; gone: boolean; position: Vec }[] };
  player: { position: Vec; teleport(to: Vec, facing: number): void };
  people: { mesh: { count: number } };
  view: { drawCalls: number; triangles: number };
}
declare const window: Window & { calder: Life; pad: { axes: number[]; buttons: { pressed: boolean; value: number }[] } };
/** Kerbs where Hot Lunch begins and ends, and the grid of Park Loop. */
const places = (page: Page) => page.evaluate(() => (window as unknown as { jobPlaces(): { start: Vec; stops: Vec[] }[] }).jobPlaces().map((p) => ({ start: { ...p.start }, stops: p.stops.map((s) => ({ ...s })) })));
const put = (page: Page, at: Vec) => page.evaluate((p) => window.calder.player.teleport({ x: p.x, y: p.y + 0.2, z: p.z }, 0), at);

function watch(page: Page): string[] {
  const found: string[] = [];
  page.on('pageerror', (e) => found.push(e.message));
  page.on('console', (m) => { if ((m.type() === 'error' || /THREE|WebGL.*(error|invalid)/i.test(m.text())) && !/warning X3595/.test(m.text())) found.push(m.text()); });
  return found;
}
async function open(page: Page, quality = 'low'): Promise<string[]> {
  const found = watch(page);
  await page.addInitScript((q) => {
    HTMLCanvasElement.prototype.requestPointerLock = () => Promise.resolve();
    if (!localStorage.getItem('calder.settings')) localStorage.setItem('calder.settings', JSON.stringify({ quality: q }));
  }, quality);
  await page.goto('/?debug');
  await page.getByRole('button', { name: 'Play', exact: true }).click({ timeout: 30_000 });
  return found;
}

// Games left running would slow down the tests after this one, and spoil the speed measurement.
test.afterEach(async ({ browser }) => { await Promise.all(browser.contexts().map((c) => c.close())); });

test('the city has traffic, people and a map, within the drawing budget', async ({ page }) => {
  const problems = await open(page, 'high');
  await put(page, { x: -200, y: 0, z: 200 });
  const life = () => page.evaluate(() => { const g = window.calder; return { cars: g.world.cars.filter((c) => c.npc && !c.gone).length, folk: [...g.online.role.walkers].length, drawn: g.people.mesh.count, draws: g.view.drawCalls, triangles: g.view.triangles }; });
  await expect.poll(async () => { const l = await life(); return l.cars >= 5 && l.folk >= 10 && l.drawn >= 5; }, { timeout: 15_000 }).toBe(true);
  const spots = await places(page);
  for (const p of [spots[0]!.start, spots[1]!.start, spots[6]!.start]) {
    await put(page, p);
    await page.waitForTimeout(1500);
    const l = await life();
    expect(l.draws).toBeLessThan(800);
    expect(l.triangles).toBeLessThan(1_500_000);
  }
  // The map has more than one colour on it.
  expect(await page.locator('canvas.map').evaluate((c: HTMLCanvasElement) => { const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data, seen = new Set<number>(); for (let i = 0; i < d.length; i += 4) seen.add((d[i]! << 16) | (d[i + 1]! << 8) | d[i + 2]!); return seen.size; })).toBeGreaterThan(5);
  expect(problems).toEqual([]);
});

test('a delivery is started, finished, paid and remembered @smoke', async ({ page }) => {
  const problems = await open(page);
  const { start, stops } = (await places(page))[1]!;
  await put(page, start);
  await expect(page.locator('.job-prompt')).toContainText('Start Hot Lunch');
  await page.keyboard.press('KeyE');
  await expect(page.locator('.task strong')).toHaveText('Hot Lunch');
  await expect(page.locator('.task b')).toHaveText(/^\d:\d\d$/);
  // Given up from the menu, then taken again.
  await page.keyboard.press('Escape');
  await page.locator('.jobs summary').click();
  await page.getByRole('button', { name: 'Give up this job' }).click();
  await expect(page.locator('.banner')).toContainText('Job given up');
  await page.keyboard.press('KeyE');
  await expect(page.locator('.task strong')).toBeVisible();
  const cash = async () => Number((await page.locator('.cash').innerText()).replace(/\D/g, '')), before = await cash();
  await put(page, stops[0]!);
  await expect(page.locator('.banner strong')).toBeVisible();
  await expect.poll(cash).toBeGreaterThan(before);
  await page.reload();
  await page.getByRole('button', { name: 'Play', exact: true }).click({ timeout: 30_000 });
  await page.keyboard.press('Escape');
  await expect(page.locator('.jobs summary')).toHaveText('Jobs: 1 of 10 done');
  expect(problems).toEqual([]);
});

test('a gamepad walks, drives, starts a job and works the menu', async ({ page }) => {
  await page.addInitScript(() => {
    const pad = { connected: true, mapping: 'standard', id: 'test', index: 0, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) };
    Object.assign(window, { pad });
    navigator.getGamepads = () => [pad] as unknown as (Gamepad | null)[];
  });
  const problems = await open(page);
  const axes = (...a: number[]) => page.evaluate((v) => { window.pad.axes = v; }, a);
  const hold = (n: number, value: number) => page.evaluate(([i, v]) => { window.pad.buttons[i!] = { pressed: v! > 0.5, value: v! }; }, [n, value]);
  const press = async (n: number) => { await hold(n, 1); await page.waitForTimeout(120); await hold(n, 0); await page.waitForTimeout(120); };
  const at = () => page.evaluate(() => ({ ...window.calder.player.position }));
  const from = await at();
  await axes(1, 0, 0, 0);
  await expect.poll(async () => Math.abs((await at()).x - from.x), { timeout: 10_000 }).toBeGreaterThan(2);
  const yaw = await page.evaluate(() => window.calder.camera.yaw);
  await axes(0, 0, 1, 0);
  await expect.poll(async () => Math.abs((await page.evaluate(() => window.calder.camera.yaw)) - yaw)).toBeGreaterThan(0.5);
  await axes(0, 0, 0, 0);
  await put(page, (await places(page))[1]!.start);
  await expect(page.locator('.job-prompt')).toContainText('D-pad up');
  await press(12);
  await expect(page.locator('.task strong')).toHaveText('Hot Lunch');
  // Start opens the menu, the direction pad moves through it, B closes it.
  await press(9);
  await expect(page.getByRole('dialog', { name: 'Paused' })).toBeVisible();
  await press(13);
  await press(13);
  expect(await page.evaluate(() => document.activeElement?.closest('.pause') !== null)).toBe(true);
  await press(1);
  await expect(page.getByRole('dialog', { name: 'Paused' })).toBeHidden();
  await page.evaluate(() => { const w = window.calder.world as unknown as { city: { parking: unknown[] }; cars: { position: Vec }[] }, p = w.cars[w.city.parking.length - 3]!.position; window.calder.player.teleport({ x: p.x, y: 0.2, z: p.z - 1.7 }, 0); });
  await expect(page.getByText('Drive the Vesper GT')).toBeVisible();
  await press(3);
  await expect.poll(() => page.evaluate(() => window.calder.online.me.car)).toBeGreaterThan(0);
  await hold(7, 1);
  await expect(page.locator('.speed b')).toHaveText(/[3-9]\d|\d{3}/, { timeout: 15_000 });
  expect(problems).toEqual([]);
});

test('a job is started with the on-screen button @touch', async ({ page }) => {
  const problems = await open(page);
  await put(page, (await places(page))[1]!.start);
  await expect(page.locator('.job-prompt')).toHaveText(/^Start Hot Lunch/);
  await page.getByRole('button', { name: 'Start', exact: true }).tap();
  await expect(page.locator('.task strong')).toHaveText('Hot Lunch');
  // Nothing important may sit on top of anything else.
  const boxes = await Promise.all(['.side .map', '.task', '.vitals', '.menu.touch-only', '.fire', '.jump'].map(async (s) => ({ s, b: await page.locator(s).first().boundingBox().catch(() => null) })));
  for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) if (a.b && b.b) expect(a.b.x + a.b.width <= b.b.x + 1 || b.b.x + b.b.width <= a.b.x + 1 || a.b.y + a.b.height <= b.b.y + 1 || b.b.y + b.b.height <= a.b.y + 1, `${a.s} covers ${b.s}`).toBe(true);
  expect(problems).toEqual([]);
});

test('friends join a race together and see the same traffic and people @crowd', async ({ browser }) => {
  test.setTimeout(120_000);
  const enter = async (b: Browser, name: string, code?: string): Promise<{ page: Page; found: string[] }> => {
    const page = await (await b.newContext({ viewport: { width: 640, height: 400 } })).newPage(), found = watch(page);
    await page.addInitScript(() => { HTMLCanvasElement.prototype.requestPointerLock = () => Promise.resolve(); localStorage.setItem('calder.settings', JSON.stringify({ quality: 'low' })); });
    await page.goto(`/?debug${code ? `#room=${code}` : ''}`);
    if (!code) await page.locator('.boot .with-friends').click({ timeout: 60_000 });
    await page.getByLabel('Your name').fill(name, { timeout: 60_000 });
    await page.getByRole('button', { name: code ? 'Join' : 'Create a room', exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.calder.online.room !== null && (window.calder.online.role.kind === 'host' || window.calder.online.role.ready)), { timeout: 30_000 }).toBe(true);
    return { page, found };
  };
  const a = await enter(browser, 'Ann'), b = await enter(browser, 'Bob', await a.page.evaluate(() => window.calder.online.room!.code));
  const { start } = (await places(a.page))[6]!;
  // The host decides where everyone is, so it moves both of them.
  await a.page.evaluate((p) => { for (const q of (window.calder.world as unknown as { players: Map<number, { body: { teleport(v: Vec, f: number): void } }> }).players.values()) q.body.teleport({ x: p.x, y: p.y + 0.2, z: p.z }, 0); }, start);
  await expect(b.page.locator('.job-prompt')).toContainText('Start Park Loop', { timeout: 10_000 });
  await b.page.keyboard.press('KeyE');
  await expect(b.page.locator('.task p')).toHaveText('Waiting for friends to join', { timeout: 10_000 });
  await expect(a.page.locator('.job-prompt')).toContainText('Join Park Loop', { timeout: 10_000 });
  await a.page.keyboard.press('KeyE');
  for (const p of [a.page, b.page]) {
    await expect(p.locator('.task p')).toHaveText(/^\d\w\w of \d/, { timeout: 30_000 });
    expect(await p.evaluate(() => window.calder.online.me.car)).toBeGreaterThanOrEqual(0);
  }
  const folk = (p: Page) => p.evaluate(() => [...window.calder.online.role.walkers].length), traffic = (p: Page) => p.evaluate(() => window.calder.world.cars.filter((c) => c.npc && !c.gone).length);
  await expect.poll(() => folk(b.page), { timeout: 10_000 }).toBeGreaterThan(3);
  await expect.poll(() => traffic(b.page), { timeout: 10_000 }).toBeGreaterThan(1);
  expect([...a.found, ...b.found]).toEqual([]);
});
