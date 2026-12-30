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

async function open(page: Page, quality = 'low', settings: object = {}): Promise<string[]> {
  const problems: string[] = [];
  // X3595 is compiler advice about a loop inside the ambient occlusion library, not a failure.
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => { if ((m.type() === 'error' || /THREE|WebGL.*(error|invalid)/i.test(m.text())) && !/warning X3595/.test(m.text())) problems.push(m.text()); });
  // Only one window on the machine can hold the pointer, so parallel tests would pause each other.
  await page.addInitScript(() => { HTMLCanvasElement.prototype.requestPointerLock = () => Promise.resolve(); });
  await page.addInitScript((s) => localStorage.setItem('calder.settings', JSON.stringify(s)), { quality, ...settings });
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
  const middle = async (name: string) => { const b = (await page.getByRole('button', { name, exact: true }).boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2, id: 1 }; };
  await touch('touchStart', [await middle('Go')]);
  await expect.poll(async () => (await car(page))!.speed, { timeout: 15_000 }).toBeGreaterThan(5);
  // The thumb rolls onto the other pedal without letting go.
  await touch('touchMove', [await middle('Brake')]);
  await expect.poll(async () => (await car(page))!.speed, { timeout: 15_000, intervals: [30] }).toBeLessThan(2);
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

test('one-thumb driving steers and accelerates with the stick @touch', async ({ page }) => {
  await open(page, 'low', { pedals: false, leftHanded: true });
  await besideCar(page);
  await page.getByRole('button', { name: 'Drive', exact: true }).tap();
  await expect.poll(async () => (await car(page))?.name).toBe('Vesper GT');
  await expect(page.locator('.gas')).toBeHidden();
  // In the left-handed layout the stick is on the right.
  const cdp = await page.context().newCDPSession(page), { width } = page.viewportSize()!;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: width - 150, y: 250, id: 1 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: width - 150, y: 190, id: 1 }] });
  await expect.poll(async () => (await car(page))!.speed, { timeout: 15_000 }).toBeGreaterThan(5);
});

test('sliding from the weapon button picks a weapon @touch', async ({ page }) => {
  await open(page);
  await page.evaluate(() => { (window.calder as unknown as { online: { me: { combat: { owned: number } } } }).online.me.combat.owned = 15; });
  const b = (await page.locator('.arms').boundingBox())!, x = b.x + b.width / 2, y = b.y + b.height / 2, cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', to?: { x: number; y: number }) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: to ? [{ ...to, id: 1 }] : [] });
  await touch('touchStart', { x, y });
  await expect(page.locator('.wheel')).toBeVisible();
  for (const d of [20, 45, 70]) await touch('touchMove', { x: x + d, y });
  await touch('touchEnd');
  await expect(page.locator('.wheel')).toBeHidden();
  await expect(page.locator('.held')).not.toHaveText('Fists');
});

for (const [name, width, height, side, bottom] of [['small phone', 568, 320, 0, 0], ['phone in a browser', 667, 331, 0, 0], ['phone with a notch', 844, 390, 47, 21], ['large phone', 932, 430, 59, 21], ['tablet', 1180, 820, 0, 20]] as const) {
  test(`buttons are clear of each other and of the screen edge on a ${name} @touch`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true }), page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { left: side, right: side, top: 0, bottom } });
    await open(page, 'low', { buttonSize: 1.4 });
    const check = async (state: string, selectors: string[]) => {
      const boxes = await Promise.all(selectors.map(async (s) => ({ s, b: (await page.locator(s).first().boundingBox())! })));
      for (const [i, { s, b }] of boxes.entries()) {
        expect(b, `${s} is missing ${state}`).toBeTruthy();
        expect(b.x >= side - 1 && b.x + b.width <= width - side + 1 && b.y >= 0 && b.y + b.height <= height - bottom + 1, `${s} is under the edge ${state}`).toBe(true);
        // Round buttons may share a corner of their boxes.
        const round = (q: string) => /fire|aim|jump|kick|reload|arms|use|gas|brake/.test(q);
        for (const o of boxes.slice(i + 1)) {
          const apart = round(s) && round(o.s) ? Math.hypot(b.x + b.width / 2 - o.b.x - o.b.width / 2, b.y + b.height / 2 - o.b.y - o.b.height / 2) >= (b.width + o.b.width) / 2 - 1
            : b.x + b.width <= o.b.x + 1 || o.b.x + o.b.width <= b.x + 1 || b.y + b.height <= o.b.y + 1 || o.b.y + o.b.height <= b.y + 1;
          expect(apart, `${s} covers ${o.s} ${state}`).toBe(true);
        }
      }
    };
    await page.evaluate(() => {
      const p = (window as unknown as { jobPlaces(): { start: Vec }[] }).jobPlaces()[1]!.start;
      Object.assign((window.calder as unknown as { online: { me: { combat: object } } }).online.me.combat, { owned: 15, pistolSpare: 40, weapon: 'pistol' });
      window.calder.player.teleport({ x: p.x, y: p.y + 0.2, z: p.z }, 0);
    });
    await expect(page.locator('.job')).toBeVisible();
    await page.evaluate(() => { for (const s of ['.talk', '.board', '.chat-open']) document.querySelector<HTMLElement>(s)?.removeAttribute('hidden'); });
    await check('on foot', ['.map', '.menu', '.job', '.job-prompt', '.vitals', '.fire', '.jump', '.aim', '.kick', '.arms']);
    await besideCar(page);
    await expect(page.locator('.use')).toBeVisible();
    await check('beside a car', ['.map', '.menu', '.vitals', '.use', '.fire', '.jump', '.aim', '.kick', '.arms']);
    await page.locator('.use').tap();
    await expect(page.locator('.gas')).toBeVisible();
    await check('driving', ['.map', '.menu', '.vitals', '.speed', '.use', '.jump', '.gas', '.brake']);
    await context.close();
  });
}

test('low graphics stay cheap enough for a phone', async ({ page }) => {
  await open(page);
  for (const [x, z, hour] of [[1, 94.5, 10], [-200, 199, 14], [-300, 390, 19], [-60, 112, 22]] as const) {
    await page.evaluate(([x, z, h]) => { window.calder.setTime(h!); window.calder.player.teleport({ x: x!, y: 0.3, z: z! }, 0); }, [x, z, hour]);
    await page.waitForTimeout(2500);
    for (const yaw of [0, 1.6, 3.1, 4.7]) {
      const s = await page.evaluate(async (y) => {
        window.calder.camera.yaw = y;
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        return { draws: window.calder.view.drawCalls, triangles: window.calder.view.triangles };
      }, yaw);
      expect(s.draws, `draw calls at ${x}, ${z}`).toBeLessThan(150);
      expect(s.triangles, `triangles at ${x}, ${z}`).toBeLessThan(200_000);
    }
  }
});

test('the browser can offer to install the game', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.boot .install')).toBeHidden();
  await page.evaluate(() => {
    const offer = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt: () => { document.title = 'asked'; return Promise.resolve(); }, userChoice: Promise.resolve({ outcome: 'accepted' }) });
    dispatchEvent(offer);
  });
  await page.locator('.boot .install').click();
  await expect(page).toHaveTitle('asked');
  await expect(page.locator('.boot .install')).toBeHidden();
  const manifest = await (await page.request.get('/manifest.webmanifest')).json() as { screenshots: { src: string }[]; icons: { src: string }[] };
  for (const { src } of [...manifest.screenshots, ...manifest.icons]) expect((await page.request.get(`/${src}`)).ok(), src).toBe(true);
});

test('the speed test goes round the city and gives a result to copy @crowd', async ({ page, context }) => {
  test.setTimeout(100_000);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const problems = await open(page);
  const before = await player(page);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Test speed', exact: true }).click();
  await expect(page.locator('.testing')).toBeVisible();
  await expect(page.locator('.test-result')).toContainText(/fps on average, \d+ in the slowest/, { timeout: 60_000 });
  await page.getByRole('button', { name: 'Copy the result' }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toMatch(/Park \d+, Shops \d+/);
  const after = await player(page);
  expect(Math.hypot(after.x - before.x, after.z - before.z)).toBeLessThan(1);
  expect(problems).toEqual([]);
});

test('an iPhone shows the touch controls, how to install, and drives @touch @iphone', async ({ page }) => {
  // The test browser leaves out two things that every iPhone reports.
  await page.addInitScript(() => {
    if (!('standalone' in navigator)) Object.defineProperty(navigator, 'standalone', { value: false });
    if (!navigator.maxTouchPoints) Object.defineProperty(navigator, 'maxTouchPoints', { value: 5 });
  });
  const problems = await open(page);
  await expect(page.getByRole('button', { name: 'Jump' })).toBeVisible();
  await page.locator('.corner .menu').tap();
  await expect(page.locator('.by-hand').first()).toContainText('Home Screen');
  await page.getByRole('button', { name: 'Resume' }).tap();
  await besideCar(page);
  await page.getByRole('button', { name: 'Drive', exact: true }).tap();
  await expect.poll(async () => (await car(page))?.name).toBe('Vesper GT');
  await expect(page.locator('.gas')).toBeVisible();
  expect(problems).toEqual([]);
});
