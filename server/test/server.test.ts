import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { getPlatformProxy, unstable_startWorker } from 'wrangler';
import { CLOSE, PROTOCOL, type ToClient } from '@calder/shared';
import type { Env } from '../src/env.ts';
import { iceServers } from '../src/turn.ts';

let worker: Awaited<ReturnType<typeof unstable_startWorker>>;
let base: string;
const data = mkdtempSync(join(tmpdir(), 'calder-'));
/** Opens the same local database the Worker uses. */
async function database<T>(use: (db: D1Database) => Promise<T>): Promise<T> {
  const proxy = await getPlatformProxy<Env>({ configPath: 'wrangler.jsonc', persist: { path: join(data, 'v3') } });
  try {
    return await use(proxy.env.DB);
  } finally {
    await proxy.dispose();
  }
}
beforeAll(async () => {
  await database((db) => db.exec(readFileSync('server/migrations/0001_reports.sql', 'utf8').replace(/\s+/g, ' ').replaceAll('; ', ';\n').trim()));
  // Tests supply their own folder, so they never touch the data of a running development server.
  worker = await unstable_startWorker({ config: 'wrangler.jsonc', dev: { server: { port: 0 }, inspector: false, logLevel: 'error', watch: false, persist: data } });
  await worker.ready;
  base = (await worker.url).origin;
}, 60_000);
afterAll(() => worker?.dispose());

const post = (path: string, body: unknown, headers: Record<string, string> = {}) => fetch(base + path, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers });
const create = async (): Promise<string> => ((await (await post('/api/rooms', { version: PROTOCOL })).json()) as { code: string }).code;

class Player {
  readonly seen: ToClient[] = [];
  closed: number | null = null;
  id = 0;
  token = '';
  readonly ws: WebSocket;
  constructor(code: string, name = 'Test', extra = '', version = PROTOCOL) {
    this.ws = new WebSocket(`${base.replace('http', 'ws')}/api/rooms/${code}/ws?v=${version}&name=${name}${extra}`);
    this.ws.onmessage = (e) => { if (e.data !== 'pong') this.seen.push(JSON.parse(e.data as string) as ToClient); };
    this.ws.onclose = (e) => (this.closed = e.code);
  }
  static async join(code: string, name?: string, extra?: string): Promise<Player> {
    const p = new Player(code, name, extra);
    const w = await p.next('welcome');
    p.id = w.id;
    p.token = w.token;
    return p;
  }
  async next<T extends ToClient['t']>(t: T, timeout = 3000): Promise<Extract<ToClient, { t: T }>> {
    return vi.waitFor(() => {
      const i = this.seen.findIndex((m) => m.t === t);
      if (i < 0) throw new Error(`no ${t} message, closed: ${this.closed}`);
      return this.seen.splice(i, 1)[0] as Extract<ToClient, { t: T }>;
    }, { timeout, interval: 10 });
  }
  say(m: unknown): void { this.ws.send(JSON.stringify(m)); }
  closing = (): Promise<number> => vi.waitFor(() => { if (this.closed === null) throw new Error('open'); return this.closed; }, { timeout: 3000 });
}

describe('rooms', () => {
  test('the first player hosts and later players are introduced', async () => {
    const code = await create();
    const a = new Player(code, 'Ann');
    const wa = await a.next('welcome');
    expect(wa).toMatchObject({ id: 1, host: 1, peers: [] });
    const b = new Player(code.toLowerCase(), 'fuck');
    expect(await b.next('welcome')).toMatchObject({ id: 2, host: 1, peers: [{ id: 1, name: 'Ann' }] });
    expect(await a.next('joined')).toEqual({ t: 'joined', peer: { id: 2, name: 'Courier' } });
    b.say({ t: 'signal', to: 1, data: { hi: 1 } });
    expect(await a.next('signal')).toEqual({ t: 'signal', from: 2, data: { hi: 1 } });
  });
  test('refuses a ninth player, unknown rooms and other versions, and says why', async () => {
    const code = await create();
    await Promise.all(Array.from({ length: 8 }, () => Player.join(code)));
    expect(await new Player(code).closing()).toBe(CLOSE.full);
    expect(await new Player('ZZZZZZ').closing()).toBe(CLOSE.missing);
    expect(await new Player(await create(), 'x', '', 99).closing()).toBe(CLOSE.version);
  });
  test('a new host is chosen at once when the host leaves', async () => {
    const code = await create();
    const [a, b, c] = [await Player.join(code), await Player.join(code), await Player.join(code)];
    c.say({ t: 'fit', score: 90 });
    b.say({ t: 'fit', score: 20 });
    await new Promise((r) => setTimeout(r, 150));
    a.say({ t: 'leave' });
    expect(await b.next('host', 1500)).toMatchObject({ id: c.id, epoch: 2 });
    expect(await b.next('left')).toEqual({ t: 'left', id: a.id });
  });
  test('a dropped host has a few seconds to return', async () => {
    const code = await create();
    const a = await Player.join(code, 'Ann'), b = await Player.join(code);
    a.ws.close();
    await a.closing();
    const back = new Player(code, 'Ann', `&id=${a.id}&token=${a.token}`);
    expect(await back.next('welcome')).toMatchObject({ id: a.id, host: a.id });
    back.ws.close();
    expect(await b.next('host', 7000)).toMatchObject({ id: b.id });
  }, 12_000);
  test('a frozen host is replaced only when most players lost it', async () => {
    const code = await create();
    const [a, b, c, d] = [await Player.join(code), await Player.join(code), await Player.join(code), await Player.join(code)];
    b.say({ t: 'link', host: a.id, ok: false });
    await new Promise((r) => setTimeout(r, 300));
    expect(c.seen.some((m) => m.t === 'host')).toBe(false);
    c.say({ t: 'link', host: a.id, ok: false });
    const h = await d.next('host');
    expect(h.id).not.toBe(a.id);
  });
  test('nobody can take over a session without its token', async () => {
    const code = await create();
    const a = await Player.join(code);
    const thief = await Player.join(code, 'x', `&id=${a.id}&token=${'0'.repeat(48)}`);
    expect(thief.id).not.toBe(a.id);
    expect(a.closed).toBeNull();
  });
  test('nonsense is ignored and flooding disconnects', async () => {
    const code = await create();
    const a = await Player.join(code), b = await Player.join(code);
    for (const m of ['', '{}', '{"t":"host","id":2}', 'x'.repeat(20_000)]) b.ws.send(m);
    b.say({ t: 'signal', to: a.id, data: { ok: 1 } });
    expect(await a.next('signal')).toMatchObject({ data: { ok: 1 } });
    for (let i = 0; i < 500; i++) b.ws.send('{}');
    expect(await b.closing()).toBe(CLOSE.flood);
  });
});

describe('api', () => {
  test('TURN needs a valid session and works without a key', async () => {
    const code = await create();
    const a = await Player.join(code);
    expect((await post(`/api/rooms/${code}/turn`, { id: a.id, token: 'nope' })).status).toBe(403);
    const ok = await post(`/api/rooms/${code}/turn`, { id: a.id, token: a.token });
    expect(await ok.json()).toMatchObject({ relay: false, iceServers: [{ urls: ['stun:stun.cloudflare.com:3478'] }] });
    let last = 200;
    for (let i = 0; i < 12; i++) last = (await post(`/api/rooms/${code}/turn`, { id: a.id, token: a.token })).status;
    expect(last).toBe(429);
  });
  test('the phone apps are let in', async () => {
    for (const Origin of ['https://localhost', 'capacitor://localhost']) {
      const answer = await post('/api/rooms', { version: PROTOCOL }, { Origin });
      expect(answer.status).toBe(201);
      expect(answer.headers.get('Access-Control-Allow-Origin')).toBe(Origin);
    }
  });
  test('bad requests and other websites are refused', async () => {
    expect((await post('/api/rooms', { version: 99 })).status).toBe(409);
    expect((await post('/api/rooms', '{broken')).status).toBe(400);
    expect((await post('/api/rooms', 'x'.repeat(20_000))).status).toBe(413);
    expect((await post('/api/rooms', { version: PROTOCOL }, { Origin: 'https://evil.example' })).status).toBe(403);
    expect((await fetch(`${base}/api/rooms/ABC/ws`)).status).toBe(404);
    expect((await fetch(`${base}/api/nothing`)).status).toBe(404);
  });
  test('reports are stored for real members only, with names from the server', async () => {
    const code = await create();
    const a = await Player.join(code, 'Ann'), b = await Player.join(code, 'Bob');
    const body = { code, id: a.id, token: a.token, target: b.id, reason: 'threat', lines: ['hello', 7, 'fuck'] };
    expect((await post('/api/reports', { ...body, token: 'x' })).status).toBe(403);
    expect((await post('/api/reports', { ...body, target: 77 })).status).toBe(403);
    expect((await post('/api/reports', { ...body, target: a.id })).status).toBe(403);
    expect((await post('/api/reports', { ...body, reason: 'x' })).status).toBe(400);
    b.say({ t: 'leave' });
    await a.next('left');
    expect((await post('/api/reports', body)).status).toBe(201);
    expect(await database((db) => db.prepare('SELECT * FROM reports').first())).toMatchObject({ room: code, reporter_name: 'Ann', target_name: 'Bob', reason: 'threat', chat: '["hello","***"]' });
  });
});

describe('TURN credentials', () => {
  const env = { TURN_KEY_ID: 'key', TURN_KEY_API_TOKEN: 'top-secret' } as Env;
  test('passes on the short-lived login, never the secret, and drops port 53', async () => {
    let sent: RequestInit | undefined;
    const answer = await iceServers(env, (async (_: string, init: RequestInit) => {
      sent = init;
      return Response.json({ iceServers: [{ urls: ['stun:s:3478', 'stun:s:53'] }, { urls: ['turn:t:3478?transport=udp', 'turn:t:53?transport=udp', 'turns:t:443?transport=tcp'], username: 'u', credential: 'c' }] }, { status: 201 });
    }) as unknown as typeof fetch);
    expect((sent!.headers as Record<string, string>).Authorization).toBe('Bearer top-secret');
    expect(answer).toMatchObject({ relay: true, iceServers: [{ urls: ['stun:s:3478'] }, { urls: ['turn:t:3478?transport=udp', 'turns:t:443?transport=tcp'], username: 'u', credential: 'c' }] });
    expect(JSON.stringify(answer)).not.toContain('top-secret');
  });
  test('falls back to direct connections when the service fails', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect((await iceServers(env, (async () => new Response('no', { status: 500 })) as typeof fetch)).relay).toBe(false);
    expect((await iceServers(env, (async () => { throw new TypeError('down'); }) as typeof fetch)).relay).toBe(false);
    expect(JSON.stringify(quiet.mock.calls)).not.toContain('top-secret');
    quiet.mockRestore();
  });
});
