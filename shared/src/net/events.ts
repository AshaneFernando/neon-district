import { cleanName, filterChat } from './chat.ts';
import { MAX_PLAYERS } from './packets.ts';

export interface RosterEntry { id: number; name: string }

/** Reliable messages between a client and the host, sent as JSON. */
export type GameEvent =
  | { t: 'hello'; epoch: number; name: string }
  | { t: 'roster'; epoch: number; players: RosterEntry[] }
  | { t: 'respawn' }
  | { t: 'chat'; from: number; text: string };

const EVENT_LIMIT = 4096;
export const isId = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 255;
const isEpoch = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) < 2 ** 31;

/** Checks and cleans a message from a peer. Returns null for anything unexpected. */
export function parseEvent(raw: string): GameEvent | null {
  if (raw.length > EVENT_LIMIT) return null;
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!m || typeof m !== 'object') return null;
  if (m.t === 'hello' && isEpoch(m.epoch)) return { t: 'hello', epoch: m.epoch, name: cleanName(m.name) };
  if (m.t === 'respawn') return { t: 'respawn' };
  if (m.t === 'chat') {
    const text = filterChat(m.text);
    return text && (m.from === 0 || isId(m.from)) ? { t: 'chat', from: m.from as number, text } : null;
  }
  if (m.t === 'roster' && isEpoch(m.epoch) && Array.isArray(m.players) && m.players.length <= MAX_PLAYERS) {
    const players: RosterEntry[] = [];
    for (const p of m.players as Partial<RosterEntry>[]) {
      if (!p || !isId(p.id)) return null;
      players.push({ id: p.id, name: cleanName(p.name) });
    }
    return { t: 'roster', epoch: m.epoch, players };
  }
  return null;
}
