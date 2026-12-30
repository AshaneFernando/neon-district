import { PROTOCOL, type ReportReason } from '@calder/shared';

/** Empty when the game and the server share an address. A separate site sets this at build time. */
const BASE = (import.meta.env.VITE_API_BASE as string | undefined)?.replace(/\/$/, '') ?? '';

export interface Session { code: string; id: number; token: string }
export interface IceAnswer { iceServers: RTCIceServer[]; relay: boolean; expiresIn: number }

export class ApiError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

async function post<T>(path: string, body: unknown): Promise<T> {
  let answer: Response;
  try {
    // Plain text avoids an extra permission request when the server is on another address.
    answer = await fetch(BASE + path, { method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
  } catch {
    throw new ApiError('offline');
  }
  // A site without the server answers with its own page or an error page instead.
  if (!answer.headers.get('Content-Type')?.includes('application/json')) throw new ApiError('no-server');
  const data = (await answer.json()) as T & { error?: string };
  if (!answer.ok) throw new ApiError(data.error ?? 'server');
  return data;
}

export const api = {
  createRoom: async (): Promise<string> => (await post<{ code: string }>('/api/rooms', { version: PROTOCOL })).code,
  ice: (s: Session): Promise<IceAnswer> => post(`/api/rooms/${s.code}/turn`, { id: s.id, token: s.token }),
  report: (s: Session, target: number, reason: ReportReason, lines: string[]): Promise<unknown> => post('/api/reports', { ...s, target, reason, lines }),
  socket(code: string, name: string, previous: Session | null): string {
    const url = new URL(`${BASE}/api/rooms/${code}/ws`, location.href);
    url.protocol = url.protocol.replace('http', 'ws');
    url.search = new URLSearchParams({ v: String(PROTOCOL), name, ...(previous ? { id: String(previous.id), token: previous.token } : {}) }).toString();
    return url.href;
  },
};
