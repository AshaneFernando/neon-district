import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { expect, test } from '@playwright/test';

/** Plays the files that go into the phone apps, at the address the Android app gives them. Needs `npm run build:app` first. */
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.wav': 'audio/wav' };
const SERVER = 'https://calder-run-staging.calder-run.workers.dev';

test('the app build starts, plays and points at the server @touch', async ({ page }) => {
  const errors: string[] = [], asked: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('https://localhost/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const file = join('mobile/www', path === '/' ? 'index.html' : path);
    try {
      await route.fulfill({ body: await readFile(file), contentType: TYPES[extname(file)] ?? 'application/octet-stream' });
    } catch {
      errors.push(`missing ${path}`);
      await route.fulfill({ status: 404 });
    }
  });
  // Never reaches the real server.
  await page.route(`${SERVER}/**`, (route) => {
    asked.push(route.request().url());
    return route.fulfill({ status: 503, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: '{"error":"busy"}' });
  });
  await page.goto('https://localhost/');
  await expect(page.locator('.start')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.pause a', { hasText: 'Privacy' })).toHaveAttribute('href', `${SERVER}/privacy.html`);
  for (const b of await page.locator('.install').all()) await expect(b).toBeHidden();
  await page.locator('.boot .with-friends').click();
  await page.locator('.friends .create').click();
  await expect.poll(() => asked).toContain(`${SERVER}/api/rooms`);
  await page.locator('.friends .back').click();
  await page.locator('.start').click();
  await expect(page.locator('.menu')).toBeVisible();
  await page.locator('.menu').click();
  await expect(page.locator('.pause .vibration')).toBeVisible();
  await expect(page.locator('.pause .fullscreen')).toBeHidden();
  // Android's Back button closes one thing at a time.
  const back = () => page.evaluate(() => (window as unknown as { Capacitor: { Plugins: { App: { notifyListeners(name: string, data: object): Promise<void> } } } }).Capacitor.Plugins.App.notifyListeners('backButton', {}));
  await back();
  await expect(page.locator('.pause')).toBeHidden();
  await back();
  await expect(page.locator('.pause')).toBeVisible();
  await page.locator('.pause .with-friends').click();
  await expect(page.locator('.friends')).toBeVisible();
  await back();
  await expect(page.locator('.friends')).toBeHidden();
  await expect(page.locator('.pause')).toBeVisible();
  expect(await page.evaluate(async () => (await navigator.serviceWorker?.getRegistrations())?.length ?? 0)).toBe(0);
  expect(errors).toEqual([]);
});
