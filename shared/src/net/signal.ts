import { isId, type RosterEntry } from './events.ts';

/** No 0, O, 1, I or L, so codes can be read aloud. */
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const CODE_LENGTH = 6;
export const SIGNAL_LIMIT = 16_000;
export const REPORT_REASONS = ['harassment', 'hate', 'sexual', 'threat', 'voice', 'cheating', 'other'] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];
export const REPORT_LINES = 10;

/** @param random Bytes from a secure source. Values that would favour some letters are skipped. */
export function roomCode(random: Uint8Array): string | null {
  let code = '';
  for (const b of random) {
    if (b >= 256 - (256 % ALPHABET.length)) continue;
    code += ALPHABET[b % ALPHABET.length];
    if (code.length === CODE_LENGTH) return code;
  }
  return null;
}
/** Accepts lower case, spaces and dashes. Returns null when it cannot be a room code. */
export function parseCode(raw: string): string | null {
  const code = raw.toUpperCase().replace(/[\s-]/g, '');
  return code.length === CODE_LENGTH && [...code].every((c) => ALPHABET.includes(c)) ? code : null;
}

export type LeaveReason = 'full' | 'missing' | 'version' | 'replaced' | 'flood';

export type ToServer =
  | { t: 'signal'; to: number; data: unknown }
  /** My link to the host works (true) or has died (false). */
  | { t: 'link'; host: number; ok: boolean }
  /** How well this device could host, 0 to 100. */
  | { t: 'fit'; score: number }
  | { t: 'leave' };

export type ToClient =
  | { t: 'welcome'; id: number; token: string; host: number; epoch: number; peers: RosterEntry[] }
  | { t: 'joined'; peer: RosterEntry }
  | { t: 'left'; id: number }
  | { t: 'host'; id: number; epoch: number }
  | { t: 'signal'; from: number; data: unknown };

export function parseToServer(raw: unknown): ToServer | null {
  if (typeof raw !== 'string' || raw.length > SIGNAL_LIMIT) return null;
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!m || typeof m !== 'object') return null;
  switch (m.t) {
    case 'signal': return isId(m.to) && m.data && typeof m.data === 'object' ? { t: 'signal', to: m.to, data: m.data } : null;
    case 'link': return isId(m.host) && typeof m.ok === 'boolean' ? { t: 'link', host: m.host, ok: m.ok } : null;
    case 'fit': return typeof m.score === 'number' && m.score >= 0 && m.score <= 100 ? { t: 'fit', score: m.score } : null;
    case 'leave': return { t: 'leave' };
    default: return null;
  }
}

/** WebSocket close codes the client explains to the player. */
export const CLOSE: Record<LeaveReason, number> = { full: 4001, missing: 4002, version: 4003, replaced: 4004, flood: 4005 };
