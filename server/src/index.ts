import { CHAT_LIMIT, filterChat, parseCode, PROTOCOL, REPORT_LINES, REPORT_REASONS, roomCode, type ReportReason } from '@calder/shared';
import type { Env } from './env.ts';
import { iceServers } from './turn.ts';

export { Room } from './room.ts';

const BODY_LIMIT = 16_000;
const LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|10\.[\d.]+|192\.168\.[\d.]+|172\.(1[6-9]|2\d|3[01])\.[\d.]+)(:\d+)?$/;

class Refused extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(code);
  }
}

function allowedOrigin(request: Request, env: Env): string | null {
  const origin = request.headers.get('Origin');
  const self = new URL(request.url);
  if (!origin || origin === self.origin || env.ALLOWED_ORIGINS.split(/\s+/).includes(origin)) return origin ?? '';
  // Development pages run on another port of this computer or on the home network.
  return LOCAL.test(origin) && LOCAL.test(self.origin) ? origin : null;
}

const json = (data: unknown, status = 200): Response => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

async function readBody(request: Request): Promise<Record<string, unknown>> {
  if (Number(request.headers.get('Content-Length') ?? 0) > BODY_LIMIT) throw new Refused(413, 'too-large');
  const text = await request.text();
  if (text.length > BODY_LIMIT) throw new Refused(413, 'too-large');
  try {
    const data: unknown = text ? JSON.parse(text) : {};
    if (data && typeof data === 'object' && !Array.isArray(data)) return data as Record<string, unknown>;
  } catch {
    // Falls through to the refusal below.
  }
  throw new Refused(400, 'bad-request');
}

async function limit(limiter: RateLimit, request: Request): Promise<void> {
  const { success } = await limiter.limit({ key: request.headers.get('CF-Connecting-IP') ?? 'local' });
  if (!success) throw new Refused(429, 'slow-down');
}

async function createRoom(request: Request, env: Env): Promise<Response> {
  await limit(env.CREATE_LIMIT, request);
  const body = await readBody(request);
  if (body.version !== PROTOCOL) throw new Refused(409, 'version');
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = roomCode(crypto.getRandomValues(new Uint8Array(24)));
    if (code && (await env.ROOMS.getByName(code).create(PROTOCOL))) return json({ code }, 201);
  }
  throw new Refused(503, 'busy');
}

async function report(request: Request, env: Env): Promise<Response> {
  await limit(env.API_LIMIT, request);
  const b = await readBody(request);
  const code = parseCode(String(b.code ?? ''));
  if (!code || !REPORT_REASONS.includes(b.reason as ReportReason)) throw new Refused(400, 'bad-request');
  const parties = await env.ROOMS.getByName(code).reportParties(Number(b.id), String(b.token ?? ''), Number(b.target));
  if (!parties) throw new Refused(403, 'denied');
  const lines = (Array.isArray(b.lines) ? b.lines : []).slice(-REPORT_LINES).filter((l): l is string => typeof l === 'string').map((l) => filterChat(l).slice(0, CHAT_LIMIT));
  await env.DB.prepare('INSERT INTO reports (created_at, room, reporter_id, reporter_name, target_id, target_name, reason, chat) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(new Date().toISOString(), code, parties.reporter.id, parties.reporter.name, parties.target.id, parties.target.name, b.reason, JSON.stringify(lines)).run();
  return json({ ok: true }, 201);
}

async function route(request: Request, env: Env): Promise<Response> {
  const { pathname } = new URL(request.url);
  const { method } = request;
  if (pathname === '/api/health' && method === 'GET') return json({ ok: true, version: PROTOCOL });
  if (pathname === '/api/rooms' && method === 'POST') return createRoom(request, env);
  if (pathname === '/api/reports' && method === 'POST') return report(request, env);
  const [, raw, action] = /^\/api\/rooms\/([^/]{1,20})\/(ws|turn)$/.exec(pathname) ?? [];
  const code = raw && parseCode(raw);
  if (!code) throw new Refused(404, 'not-found');
  const room = env.ROOMS.getByName(code);
  if (action === 'ws' && request.headers.get('Upgrade') === 'websocket') {
    await limit(env.JOIN_LIMIT, request);
    return room.fetch(request);
  }
  if (action === 'turn' && method === 'POST') {
    await limit(env.API_LIMIT, request);
    const b = await readBody(request);
    const verdict = await room.allowTurn(Number(b.id), String(b.token ?? ''));
    if (verdict !== 'ok') throw new Refused(verdict === 'denied' ? 403 : 429, verdict);
    return json(await iceServers(env));
  }
  throw new Refused(405, 'not-allowed');
}

export default {
  async fetch(request, env): Promise<Response> {
    if (!new URL(request.url).pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    const origin = allowedOrigin(request, env);
    if (origin === null) return json({ error: 'origin' }, 403);
    const finish = (r: Response): Response => {
      if (!origin || r.status === 101) return r;
      const out = new Response(r.body, r);
      out.headers.set('Access-Control-Allow-Origin', origin);
      out.headers.append('Vary', 'Origin');
      return out;
    };
    if (request.method === 'OPTIONS') return finish(new Response(null, { status: 204, headers: { 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' } }));
    try {
      return finish(await route(request, env));
    } catch (error) {
      if (error instanceof Refused) return finish(json({ error: error.code }, error.status));
      console.error(error);
      return finish(json({ error: 'server' }, 500));
    }
  },
} satisfies ExportedHandler<Env>;
