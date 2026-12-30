import { expect, test, type Browser, type Page } from '@playwright/test';

interface Vec { x: number; y: number; z: number }
interface RoomGame {
  menuOpen: boolean;
  online: { room: { code: string; host: number; links: Map<number, { open: boolean }> } | null; me: { id: number; car: number }; role: { kind: string; ready?: boolean; roster: { id: number; name: string }[]; correction?: number }; lines: { text: string }[] };
  world: { cars: { position: Vec }[]; players: Map<number, { car: number; body: { position: Vec } }>; hours: number };
  player: { teleport(to: Vec, facing: number): void };
  pause(): void;
}
const game = (page: Page) => page as unknown as { evaluate<T, A>(f: (a: A) => T, a: A): Promise<T> } & Page;
declare const window: Window & { calder: RoomGame };

const problems = new WeakMap<Page, string[]>();
async function open(browser: Browser, name: string, code?: string, query = ''): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 640, height: 400 } });
  const page = await context.newPage();
  const found: string[] = [];
  problems.set(page, found);
  page.on('pageerror', (e) => found.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') found.push(m.text()); });
  await page.addInitScript(() => {
    HTMLCanvasElement.prototype.requestPointerLock = () => Promise.resolve();
    if (!localStorage.getItem('calder.settings')) localStorage.setItem('calder.settings', JSON.stringify({ quality: 'low' }));
  });
  await page.goto(`/?debug${query}${code ? `#room=${code}` : ''}`);
  if (!code) await page.locator('.boot .with-friends').click({ timeout: 60_000 });
  await page.getByLabel('Your name').fill(name, { timeout: 60_000 });
  await page.getByRole('button', { name: code ? 'Join' : 'Create a room', exact: true }).click();
  await expect.poll(() => game(page).evaluate(() => window.calder.online.room !== null && (window.calder.online.role.kind === 'host' || window.calder.online.role.ready), null), { timeout: 30_000 }).toBe(true);
  return page;
}
const codeOf = (page: Page) => game(page).evaluate(() => window.calder.online.room!.code, null);
const idOf = (page: Page) => game(page).evaluate(() => window.calder.online.me.id, null);
const at = (page: Page, id: number) => game(page).evaluate((i) => { const p = window.calder.world.players.get(i)?.body.position; return p ? { x: p.x, y: p.y, z: p.z } : null; }, id);
const names = (page: Page) => game(page).evaluate(() => window.calder.online.role.roster.map((r) => r.name).sort(), null);
const gap = (a: Vec | null, b: Vec | null) => (a && b ? Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) : Infinity);
const clean = (...pages: Page[]) => { for (const p of pages) expect(problems.get(p)).toEqual([]); };

// Games left running would slow down the tests after this one, and spoil the speed measurement.
test.afterEach(async ({ browser }) => { await Promise.all(browser.contexts().map((c) => c.close())); });

test('two players meet, move, drive, chat, block and report @smoke', async ({ browser, browserName }) => {
  // Real Safari has WebRTC, but the WebKit build used for tests on Windows does not.
  test.skip(browserName === 'webkit', 'needs a real Safari');
  test.setTimeout(120_000);
  const a = await open(browser, 'Ann');
  const b = await open(browser, 'Bob', await codeOf(a));
  const id = await idOf(b);
  expect(await names(a)).toEqual(['Ann', 'Bob']);
  await b.keyboard.down('KeyD');
  await b.waitForTimeout(1200);
  await b.keyboard.up('KeyD');
  await expect.poll(async () => gap(await at(a, id), await at(b, id)), { timeout: 10_000 }).toBeLessThan(0.05);

  // The host puts Bob beside the coupe, and Bob drives it.
  await game(a).evaluate((i) => { const w = window.calder.world, c = w.cars[w.city.parking.length - 3]!.position; (w.players.get(i)!.body as unknown as { teleport(v: Vec, f: number): void }).teleport({ x: c.x, y: 0.2, z: c.z - 1.7 }, 0); }, id);
  await expect(b.getByText('Drive the Vesper GT')).toBeVisible();
  await b.keyboard.press('KeyF');
  await expect.poll(() => game(b).evaluate(() => window.calder.online.me.car, null)).toBeGreaterThan(0);
  await b.keyboard.down('KeyW');
  await expect(b.locator('.speed b')).toHaveText(/[3-9]\d|\d{3}/, { timeout: 15_000 });
  await b.keyboard.up('KeyW');
  expect(await game(a).evaluate((i) => window.calder.world.players.get(i)!.car, id)).toBeGreaterThan(0);

  // Chat needs an answer to the age and terms screen, and stays hidden for anyone who has not given one.
  await b.keyboard.press('KeyT');
  await b.getByRole('button', { name: /I agree/ }).click();
  await b.keyboard.type('hello fuck');
  await b.keyboard.press('Enter');
  await expect(b.locator('.chat li')).toHaveText('Bob hello ***');
  await expect(a.locator('.chat')).toBeHidden();
  await a.keyboard.press('KeyT');
  await a.getByRole('button', { name: /I agree/ }).click();
  await a.keyboard.press('Escape');
  await b.keyboard.press('KeyT');
  await b.keyboard.type('are you there?');
  await b.keyboard.press('Enter');
  await expect(a.locator('.chat li')).toHaveText('Bob are you there?');

  await a.keyboard.press('Escape');
  const row = a.getByRole('listitem').filter({ hasText: 'Bob' }).filter({ has: a.getByRole('button') });
  await row.getByRole('button', { name: 'Report' }).click();
  await a.getByRole('button', { name: 'Send report' }).click();
  await expect(a.getByText('Report sent.')).toBeVisible();
  await expect(row.getByRole('button', { name: 'Unblock' })).toBeVisible();
  await b.keyboard.press('KeyT');
  await b.keyboard.type('blocked message');
  await b.keyboard.press('Enter');
  await expect(b.locator('.chat li').last()).toHaveText('Bob blocked message');
  expect(await game(a).evaluate(() => window.calder.online.lines.at(-1)!.text, null)).toBe('are you there?');
  await a.getByRole('button', { name: 'Leave room' }).click();
  await expect.poll(() => names(b), { timeout: 15_000 }).toEqual(['Bob']);
  clean(a, b);
});

test('eight browsers share one room and it survives the host leaving @crowd', async ({ browser }) => {
  test.setTimeout(240_000);
  const first = await open(browser, 'P1');
  const code = await codeOf(first);
  const pages = [first];
  for (let i = 0; i < 7; i += 2) pages.push(...(await Promise.all([i, i + 1].filter((n) => n < 7).map((n) => open(browser, `P${n + 2}`, code)))));
  for (const p of pages) await expect.poll(async () => (await names(p)).length, { timeout: 20_000 }).toBe(8);
  for (const p of pages) await expect.poll(() => game(p).evaluate(() => [...window.calder.online.room!.links.values()].filter((l) => l.open).length, null), { timeout: 20_000 }).toBe(7);
  const walker = pages[4]!, id = await idOf(walker);
  await walker.keyboard.down('KeyS');
  await walker.waitForTimeout(1500);
  await walker.keyboard.up('KeyS');
  await walker.waitForTimeout(1000);
  const place = await at(walker, id);
  for (const p of pages) await expect.poll(async () => gap(await at(p, id), place), { timeout: 10_000 }).toBeLessThan(0.1);

  await first.context().close();
  const rest = pages.slice(1);
  const host = () => Promise.all(rest.map((p) => game(p).evaluate(() => window.calder.online.role.kind, null)));
  await expect.poll(async () => (await host()).filter((k) => k === 'host').length, { timeout: 20_000 }).toBe(1);
  for (const p of rest) await expect.poll(async () => (await names(p)).length, { timeout: 20_000 }).toBe(7);
  expect(gap(await at(rest[0]!, id), place)).toBeLessThan(0.1);
  await walker.keyboard.down('KeyW');
  await walker.waitForTimeout(1000);
  await walker.keyboard.up('KeyW');
  await walker.waitForTimeout(1000);
  const moved = await at(walker, id);
  expect(gap(moved, place)).toBeGreaterThan(1);
  for (const p of rest) await expect.poll(async () => gap(await at(p, id), moved), { timeout: 10_000 }).toBeLessThan(0.1);
  clean(...rest);
});

test('stays playable at 150 ms and 3% loss, and while the host looks at another tab @crowd', async ({ browser }) => {
  test.setTimeout(120_000);
  const bad = '&lag=65&jitter=20&loss=3';
  const a = await open(browser, 'Ann', undefined, bad);
  const b = await open(browser, 'Bob', await codeOf(a), bad);
  const id = await idOf(b);
  // The page believes it is hidden, so drawing stops and only the background clock runs.
  await a.evaluate(() => {
    Object.defineProperty(document, 'hidden', { get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  let worst = 0;
  await b.keyboard.down('KeyD');
  for (let i = 0; i < 10; i++) {
    await b.waitForTimeout(150);
    worst = Math.max(worst, await game(b).evaluate(() => window.calder.online.role.correction!, null));
  }
  await b.keyboard.up('KeyD');
  await expect.poll(async () => gap(await at(a, id), await at(b, id)), { timeout: 10_000 }).toBeLessThan(0.05);
  expect(worst).toBeLessThan(0.5);
  expect(await game(b).evaluate(() => window.calder.online.role.kind, null)).toBe('client');
  clean(a, b);
});

test('a frozen host is replaced, then rejoins as an ordinary player @crowd', async ({ browser }) => {
  test.setTimeout(120_000);
  const a = await open(browser, 'Ann'), code = await codeOf(a);
  const b = await open(browser, 'Bob', code), c = await open(browser, 'Cat', code);
  const id = await idOf(a), before = await at(b, id);
  // Blocks the page completely, like a phone that has been locked, while its connections stay open.
  const frozen = a.evaluate(() => { const end = Date.now() + 12_000; while (Date.now() < end); });
  const kinds = () => Promise.all([b, c].map((p) => game(p).evaluate(() => window.calder.online.role.kind, null)));
  await expect.poll(async () => (await kinds()).sort(), { timeout: 11_000 }).toEqual(['client', 'host']);
  await frozen;
  await expect.poll(() => game(a).evaluate(() => window.calder.online.role.kind === 'client' && window.calder.online.role.ready, null), { timeout: 15_000 }).toBe(true);
  for (const p of [a, b, c]) await expect.poll(() => names(p), { timeout: 10_000 }).toEqual(['Ann', 'Bob', 'Cat']);
  expect(gap(await at(b, id), before)).toBeLessThan(0.1);
  await a.keyboard.down('KeyW');
  await a.waitForTimeout(1000);
  await a.keyboard.up('KeyW');
  await a.waitForTimeout(800);
  expect(gap(await at(b, id), before)).toBeGreaterThan(1);
  expect(gap(await at(b, id), await at(a, id))).toBeLessThan(0.1);
  clean(a, b, c);
});

test('the hosting test gives a result and tidies up @crowd', async ({ browser }) => {
  test.setTimeout(90_000);
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
  await page.addInitScript(() => { HTMLCanvasElement.prototype.requestPointerLock = () => Promise.resolve(); });
  await page.goto('/?debug');
  await page.getByRole('button', { name: 'Play', exact: true }).click({ timeout: 30_000 });
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Test hosting' }).click();
  await expect(page.locator('.test-result')).toContainText('Score', { timeout: 40_000 });
  console.log(await page.locator('.test-result').textContent());
  expect(await game(page).evaluate(() => window.calder.world.players.size, null)).toBe(1);
  await page.context().close();
});

test('a browser without WebRTC is told so @smoke', async ({ page }) => {
  await page.addInitScript(() => { delete (window as { RTCPeerConnection?: unknown }).RTCPeerConnection; });
  await page.goto('/#room=ABCDEF');
  await page.getByRole('button', { name: 'Join', exact: true }).click({ timeout: 30_000 });
  await expect(page.getByText('This browser cannot connect to other players.')).toBeVisible();
});

test('one visit is enough to play solo offline', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 640, height: 400 } }), page = await context.newPage(), problems: string[] = [];
  await page.goto('/');
  await expect(page.locator('.offline').first()).not.toHaveAttribute('hidden', /.*/, { timeout: 30_000 });
  await context.setOffline(true);
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('requestfailed', (q) => problems.push(q.url()));
  await page.goto('/');
  await page.getByRole('button', { name: 'Play', exact: true }).click({ timeout: 30_000 });
  await expect(page.locator('.vitals')).toBeVisible();
  await page.waitForTimeout(1500);
  expect(problems.filter((p) => !p.includes('/api/'))).toEqual([]);
  await context.close();
});

test('wrong codes explain themselves, and solo play works offline afterwards', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 640, height: 400 } });
  const page = await context.newPage();
  await page.goto('/?debug#room=ZZZZZZ');
  await page.getByRole('button', { name: 'Join', exact: true }).click({ timeout: 30_000 });
  await expect(page.getByText('There is no room with that code.')).toBeVisible();
  await page.getByLabel('Room code').fill('abc');
  await page.getByRole('button', { name: 'Join', exact: true }).click();
  await expect(page.getByText('Room codes have 6')).toBeVisible();
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Create a room' })).toBeVisible({ timeout: 30_000 });
  await context.setOffline(true);
  await page.goto('/');
  await page.getByRole('button', { name: 'Play', exact: true }).click({ timeout: 30_000 });
  await expect(page.locator('.vitals')).toBeVisible();
  await context.close();
});

interface Fighter { health: number; armor: number; knockedOut: number; weapon: string; owned: number; rifleAmmo: number; passive: boolean }
interface FightGame {
  camera: { yaw: number; pitch: number };
  online: { me: { combat: Fighter } };
  world: { players: Map<number, { combat: Fighter; body: { position: Vec } }>; place(p: unknown, at: Vec & { yaw: number }): void; muzzleLine(p: unknown, yaw: number): Vec };
}
test('two players fight: hits, a knockout, scores, respawn, and fighting turned off @crowd', async ({ browser }) => {
  test.setTimeout(120_000);
  const a = await open(browser, 'Ann'), b = await open(browser, 'Bob', await codeOf(a)), id = await idOf(b);
  const combat = (page: Page, i: number) => game(page).evaluate((n) => ({ ...(window.calder as unknown as FightGame).world.players.get(n)!.combat }), i);
  const face = () => game(a).evaluate((i) => {
    const w = (window.calder as unknown as FightGame).world, bob = w.players.get(i)!;
    w.place(w.players.get(1), { x: 30, y: 0.15, z: 80, yaw: Math.PI });
    w.place(bob, { x: 30.4, y: 0.15, z: 72, yaw: 0 });
    Object.assign(w.players.get(1)!.combat, { owned: 15, rifleAmmo: 30 });
    Object.assign(bob.combat, { protection: 0, health: 40 });
  }, id);
  const aim = () => game(a).evaluate((i) => {
    const g = window.calder as unknown as FightGame, t = g.world.players.get(i)!.body.position, m = g.world.players.get(1)!;
    for (let n = 0; n < 6; n++) {
      const f = g.world.muzzleLine(m, g.camera.yaw), x = t.x - f.x, y = t.y + 1.1 - f.y, z = t.z - f.z;
      g.camera.yaw = Math.atan2(-x, -z);
      g.camera.pitch = Math.atan2(y, Math.hypot(x, z));
    }
  }, id);
  await face();
  await a.keyboard.press('Digit4');
  await expect(a.locator('.held')).toHaveText('Rifle');
  await a.waitForTimeout(400);
  // The first click only takes hold of the pointer.
  await a.mouse.click(320, 200);
  await a.mouse.down({ button: 'right' });
  await aim();
  await a.mouse.down();
  await expect.poll(async () => (await combat(b, id)).knockedOut, { timeout: 15_000 }).toBeGreaterThan(0);
  await a.mouse.up();
  await a.mouse.up({ button: 'right' });
  await expect(b.getByText('Knocked out', { exact: true }).first()).toBeVisible();
  for (const page of [a, b]) await expect(page.locator('.feed li')).toHaveText('AnnBob');
  await a.keyboard.down('Tab');
  await expect(a.locator('.scores tbody tr').first()).toHaveText('Ann10$100');
  await a.keyboard.up('Tab');
  await expect.poll(async () => (await combat(b, id)).health, { timeout: 15_000 }).toBe(100);
  await expect(b.locator('.state')).toHaveText('Safe zone');

  await a.keyboard.press('Escape');
  await a.getByRole('button', { name: 'Turn fighting off' }).click();
  await a.getByRole('button', { name: 'Resume' }).click();
  await expect(b.locator('.state')).toHaveText('Fighting is off');
  await face();
  const ammo = (await combat(a, 1)).rifleAmmo;
  await a.waitForTimeout(400);
  await aim();
  await a.mouse.down();
  await a.waitForTimeout(600);
  await a.mouse.up();
  expect((await combat(a, 1)).rifleAmmo).toBeLessThan(ammo);
  expect((await combat(b, id)).health).toBeGreaterThanOrEqual(40);
  clean(a, b);
});
