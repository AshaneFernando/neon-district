import { expect, test, type Page } from '@playwright/test';

const weapon = (page: Page) => page.evaluate(() => (window.calder as unknown as { online: { me: { combat: { weapon: string } } } }).online.me.combat.weapon);
// These need the real pointer, which only one window on the machine can hold, so they run one at a time.
const begin = async (page: Page): Promise<void> => {
  await page.goto('/?debug');
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect.poll(() => page.evaluate(() => document.pointerLockElement !== null)).toBe(true);
  await page.mouse.move(640, 360);
};

test('weapons: number keys and scrolling @crowd', async ({ page }) => {
  await begin(page);
  await page.keyboard.press('Digit3');
  await expect.poll(() => weapon(page)).toBe('pistol');
  await page.mouse.wheel(0, 100);
  await expect.poll(() => weapon(page)).toBe('fists');
});

test('weapons: hold Q, point and let go @crowd', async ({ page }) => {
  await begin(page);
  await page.keyboard.down('KeyQ');
  await page.waitForTimeout(400);
  await page.mouse.move(640, 440, { steps: 5 });
  await page.keyboard.up('KeyQ');
  await expect.poll(() => weapon(page)).toBe('pistol');
});

test('weapons: tap Q, point and click @crowd', async ({ page }) => {
  await begin(page);
  await page.keyboard.press('KeyQ');
  await expect(page.locator('.wheel')).toBeVisible();
  await page.mouse.move(640, 440, { steps: 5 });
  await page.mouse.down();
  await page.mouse.up();
  await expect.poll(() => weapon(page)).toBe('pistol');
  await expect(page.locator('.wheel')).toBeHidden();
  // The click chose a weapon. It did not fire it.
  expect(await page.evaluate(() => (window.calder as unknown as { online: { me: { combat: { pistolAmmo: number } } } }).online.me.combat.pistolAmmo)).toBe(12);
  await page.keyboard.press('KeyQ');
  await page.keyboard.press('KeyQ');
  await expect(page.locator('.wheel')).toBeHidden();
});

test('weapons: a choice made in the middle of a punch still counts @crowd', async ({ page }) => {
  await begin(page);
  await page.mouse.down();
  await page.waitForFunction(() => (window.calder as unknown as { online: { me: { combat: { strike: string | null } } } }).online.me.combat.strike !== null);
  await page.keyboard.press('Digit3');
  await page.mouse.up();
  await expect.poll(() => weapon(page)).toBe('pistol');
});

test('weapons: one that was not found yet is explained @crowd', async ({ page }) => {
  await begin(page);
  await page.keyboard.press('Digit4');
  await expect(page.locator('.notice')).toContainText('rifle');
  expect(await weapon(page)).toBe('fists');
});

test('weapons: a tap on one that was not found yet is explained @touch', async ({ page }) => {
  await page.goto('/?debug');
  await page.getByRole('button', { name: 'Play', exact: true }).tap();
  await page.getByRole('button', { name: 'Weapon', exact: true }).tap();
  await page.getByRole('menuitem', { name: /Rifle/ }).tap({ force: true });
  await expect(page.locator('.notice')).toContainText('rifle');
  await expect(page.locator('.wheel')).toBeHidden();
  await page.getByRole('button', { name: 'Weapon', exact: true }).tap();
  await page.getByRole('menuitem', { name: /Pistol/ }).tap();
  await expect(page.locator('.held')).toHaveText('Pistol');
});
