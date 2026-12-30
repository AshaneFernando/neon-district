import { expect, test, type Browser, type Page } from '@playwright/test';

interface Vec { x: number; y: number; z: number }
interface Link { open: boolean; speaking: boolean; pc: RTCPeerConnection }
interface VoiceGame {
  online: { room: { code: string; links: Map<number, Link> } | null; me: { id: number }; role: { kind: string; ready?: boolean } };
  voice: { on: boolean; mic: string; talking: boolean; speaking: Set<number>; stream: MediaStream | null; speakers: Map<Link, { volume: number }> };
  world: { players: Map<number, unknown>; place(p: unknown, at: Vec & { yaw: number }): void };
}
declare const window: Window & { calder: VoiceGame; asked: number; refuse?: boolean; lastMic?: MediaStream };

const problems = new WeakMap<Page, string[]>();
async function join(browser: Browser, name: string, code?: string, refuse = false): Promise<Page> {
  const page = await (await browser.newContext({ viewport: { width: 760, height: 480 } })).newPage();
  const found: string[] = [];
  problems.set(page, found);
  page.on('pageerror', (e) => found.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') found.push(m.text()); });
  await page.addInitScript((no) => {
    HTMLCanvasElement.prototype.requestPointerLock = () => Promise.resolve();
    localStorage.setItem('calder.settings', JSON.stringify({ quality: 'low' }));
    window.asked = 0;
    window.refuse = no;
    const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (c) => {
      window.asked++;
      if (window.refuse) throw new DOMException('No', 'NotAllowedError');
      return (window.lastMic = await real(c));
    };
  }, refuse);
  await page.goto(`/?debug${code ? `#room=${code}` : ''}`);
  if (!code) await page.locator('.boot .with-friends').click({ timeout: 60_000 });
  await page.getByLabel('Your name').fill(name, { timeout: 60_000 });
  await page.getByRole('button', { name: code ? 'Join' : 'Create a room', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.calder.online.room !== null && (window.calder.online.role.kind === 'host' || !!window.calder.online.role.ready)), { timeout: 30_000 }).toBe(true);
  return page;
}
const id = (p: Page) => p.evaluate(() => window.calder.online.me.id);
const code = (p: Page) => p.evaluate(() => window.calder.online.room!.code);
const hears = (p: Page, who: number) => p.evaluate((w) => window.calder.voice.speaking.has(w), who);
const sends = (p: Page, to: number) => p.evaluate((t) => window.calder.online.room!.links.get(t)!.speaking, to);
const packets = (p: Page, from: number) => p.evaluate(async (f) => {
  let n = 0;
  (await window.calder.online.room!.links.get(f)!.pc.getStats()).forEach((s: { type: string; kind?: string; packetsReceived?: number }) => { if (s.type === 'inbound-rtp' && s.kind === 'audio') n += s.packetsReceived ?? 0; });
  return n;
}, from);
const put = (host: Page, who: number, x: number, z: number) => host.evaluate(([w, a, b]) => { const { world } = window.calder; world.place(world.players.get(w!), { x: a!, y: 0.15, z: b!, yaw: 0 }); }, [who, x, z]);
async function voiceOn(p: Page, first = true): Promise<void> {
  await p.keyboard.press('Escape');
  await p.getByRole('button', { name: 'Turn voice on' }).click();
  if (first) await p.getByRole('button', { name: /I agree/ }).click();
  await expect(p.getByRole('button', { name: 'Turn voice off' })).toBeVisible();
}
const resume = (p: Page) => p.getByRole('button', { name: 'Resume' }).click();
const clean = (...pages: Page[]) => { for (const p of pages) expect(problems.get(p)).toEqual([]); };
const rowOf = (p: Page, name: string) => p.locator('.players li').filter({ hasText: name });

// Games left running would slow down the tests after this one, and spoil the speed measurement.
test.afterEach(async ({ browser }) => { await Promise.all(browser.contexts().map((c) => c.close())); });

test('voice: hold to talk, distance, both channels, mute, block and turning off @smoke', async ({ browser, browserName }) => {
  test.skip(browserName === 'webkit', 'needs a real Safari');
  test.setTimeout(150_000);
  const a = await join(browser, 'Ann'), b = await join(browser, 'Bob', await code(a));
  const ann = await id(a), bob = await id(b);
  await put(a, ann, 30, 80);
  await put(a, bob, 34, 80);

  // Nothing touches the microphone until voice is turned on, and the key only explains itself.
  await b.keyboard.press('KeyB');
  await expect(b.getByText('Voice chat is off. Turn it on from the menu.')).toBeVisible();
  expect(await b.evaluate(() => window.asked)).toBe(0);
  await voiceOn(b);
  await expect.poll(() => b.evaluate(() => window.calder.voice.mic)).toBe('live');
  // The level bar works in the menu without the talk key.
  await expect.poll(() => b.evaluate(() => (window.calder.voice as unknown as { level: number }).level), { timeout: 8000, intervals: [40] }).toBeGreaterThan(0.01);
  await resume(b);
  // Ann has not turned voice on, so nothing may be sent to her.
  await b.keyboard.down('KeyB');
  await b.waitForTimeout(600);
  expect(await sends(b, ann)).toBe(false);
  await b.keyboard.up('KeyB');

  await voiceOn(a);
  await expect(rowOf(a, 'Bob')).toContainText('voice on');
  await resume(a);
  await b.waitForTimeout(500);
  expect(await sends(b, ann)).toBe(false);
  expect(await b.evaluate(() => window.lastMic!.getAudioTracks()[0]!.enabled)).toBe(false);
  await b.keyboard.down('KeyB');
  await expect(b.locator('.mic-state')).toHaveText('Talking, to people nearby');
  await expect.poll(() => hears(a, bob), { timeout: 10_000, intervals: [50] }).toBe(true);
  await expect(a.locator('.voices li')).toHaveText('Bob');
  expect(await hears(b, ann)).toBe(false);

  // Letting go stops the flow completely.
  await b.keyboard.up('KeyB');
  await expect.poll(() => sends(b, ann)).toBe(false);
  await a.waitForTimeout(700);
  const quiet = await packets(a, bob);
  expect(quiet).toBeGreaterThan(5);
  await a.waitForTimeout(1000);
  expect(await packets(a, bob)).toBeLessThanOrEqual(quiet + 1);
  expect(await hears(a, bob)).toBe(false);

  // Far away, a nearby voice is not sent at all. The room channel still is.
  await put(a, bob, 34, -80);
  await expect.poll(() => a.evaluate((w) => { const { online, voice } = window.calder; return voice.speakers.get(online.room!.links.get(w)!)!.volume; }, bob)).toBe(0);
  await b.waitForTimeout(500);
  await b.keyboard.down('KeyB');
  await b.waitForTimeout(500);
  expect(await sends(b, ann)).toBe(false);
  await b.keyboard.press('KeyN');
  await expect(b.locator('.mic-state')).toHaveText('Talking, to everyone');
  await expect.poll(() => hears(a, bob), { timeout: 10_000, intervals: [50] }).toBe(true);

  // Muting or blocking asks the other side to stop sending.
  await a.keyboard.press('Escape');
  await rowOf(a, 'Bob').getByRole('button', { name: 'Mute' }).click();
  await expect.poll(() => sends(b, ann)).toBe(false);
  await rowOf(a, 'Bob').getByRole('button', { name: 'Unmute' }).click();
  await expect.poll(() => sends(b, ann)).toBe(true);
  await rowOf(a, 'Bob').getByRole('button', { name: 'Block', exact: true }).click();
  await expect.poll(() => sends(b, ann)).toBe(false);
  await resume(a);
  await a.keyboard.press('KeyN');
  await a.keyboard.down('KeyB');
  await a.waitForTimeout(400);
  expect(await sends(a, bob)).toBe(false);
  await a.keyboard.up('KeyB');
  await a.keyboard.press('Escape');
  await rowOf(a, 'Bob').getByRole('button', { name: 'Unblock' }).click();
  await expect.poll(() => sends(b, ann)).toBe(true);
  await b.keyboard.up('KeyB');

  // An open microphone talks by itself, and the talk key becomes mute.
  await b.keyboard.press('Escape');
  await b.getByLabel('Microphone is on').selectOption('open');
  await resume(b);
  await expect.poll(() => sends(b, ann)).toBe(true);
  await b.keyboard.press('KeyB');
  await expect(b.locator('.mic-state')).toHaveText('Microphone muted (B to unmute)');
  await expect.poll(() => sends(b, ann)).toBe(false);

  // Off means the microphone is let go.
  await b.keyboard.press('Escape');
  await b.getByRole('button', { name: 'Turn voice off' }).click();
  expect(await b.evaluate(() => window.lastMic!.getAudioTracks()[0]!.readyState)).toBe('ended');
  await expect(rowOf(a, 'Bob')).not.toContainText('voice on');
  await a.getByRole('button', { name: 'Leave room' }).click();
  expect(await a.evaluate(() => [window.lastMic!.getAudioTracks()[0]!.readyState, window.calder.voice.on])).toEqual(['ended', false]);
  clean(a, b);
});

test('a refused microphone still lets the player listen, and can be tried again', async ({ browser }) => {
  test.setTimeout(120_000);
  const a = await join(browser, 'Ann'), b = await join(browser, 'Bob', await code(a), true), ann = await id(a), bob = await id(b);
  await put(a, ann, 30, 80);
  await put(a, bob, 34, 80);
  await voiceOn(a);
  await resume(a);
  await voiceOn(b);
  await expect(b.getByText('The microphone is blocked')).toBeVisible();
  await a.keyboard.down('KeyB');
  await expect.poll(() => hears(b, ann), { timeout: 10_000, intervals: [50] }).toBe(true);
  await a.keyboard.up('KeyB');
  await b.evaluate(() => { window.refuse = false; });
  await b.getByRole('button', { name: 'Try the microphone again' }).click();
  await expect.poll(() => b.evaluate(() => window.calder.voice.mic)).toBe('live');

  // Unplugging it finds another one.
  await b.evaluate(() => { const t = window.lastMic!.getAudioTracks()[0]!; t.stop(); t.dispatchEvent(new Event('ended')); });
  await expect.poll(() => b.evaluate(() => [window.asked, window.calder.voice.mic, window.lastMic!.getAudioTracks()[0]!.readyState])).toEqual([3, 'live', 'live']);
  await b.keyboard.down('KeyB');
  await expect.poll(() => hears(a, bob), { timeout: 10_000, intervals: [50] }).toBe(true);
  await b.keyboard.up('KeyB');
  // Tabbing away while holding the key must not leave the microphone open.
  await b.keyboard.down('KeyB');
  await b.evaluate(() => dispatchEvent(new Event('blur')));
  await expect.poll(() => sends(b, ann)).toBe(false);
  clean(a, b);
});

test('someone under 13 cannot use voice', async ({ browser }) => {
  const a = await join(browser, 'Kid');
  await a.keyboard.press('Escape');
  await a.getByRole('button', { name: 'Turn voice on' }).click();
  await a.getByRole('button', { name: "I'm under 13" }).click();
  await expect(a.locator('.voice-panel')).toBeHidden();
  expect(await a.evaluate(() => [window.asked, window.calder.voice.on])).toEqual([0, false]);
  clean(a);
});

test('voice carries on when the host leaves @crowd', async ({ browser }) => {
  test.setTimeout(120_000);
  const a = await join(browser, 'Ann'), room = await code(a), b = await join(browser, 'Bob', room), c = await join(browser, 'Cat', room);
  const bob = await id(b), cat = await id(c);
  for (const p of [b, c]) {
    await voiceOn(p);
    await resume(p);
    await p.keyboard.press('KeyN');
  }
  await b.keyboard.down('KeyB');
  await expect.poll(() => hears(c, bob), { timeout: 10_000, intervals: [50] }).toBe(true);
  await a.context().close();
  await expect.poll(async () => [await b.evaluate(() => window.calder.online.role.kind), await c.evaluate(() => window.calder.online.role.kind)].includes('host'), { timeout: 20_000 }).toBe(true);
  await expect.poll(() => hears(c, bob), { timeout: 10_000, intervals: [50] }).toBe(true);
  await b.keyboard.up('KeyB');
  await c.keyboard.down('KeyB');
  await expect.poll(() => hears(b, cat), { timeout: 10_000, intervals: [50] }).toBe(true);
  clean(b, c);
});
