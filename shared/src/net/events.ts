import { WEAPONS, type WeaponName } from '../combat/weapons.ts';
import { parseJobs, parseResult, type Job, type JobResult } from '../missions.ts';
import { cleanName, filterChat } from './chat.ts';
import { MAX_PLAYERS } from './packets.ts';
import type { VoiceChannel } from './voice.ts';

export interface RosterEntry { id: number; name: string }

export interface Score { id: number; knockouts: number; times: number; cash: number }
/** What knocked someone out. */
export type Cause = WeaponName | 'kick' | 'car';
const CAUSES: readonly string[] = [...WEAPONS, 'kick', 'car'];
const isCount = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) < 1e9;

/** Reliable messages between a client and the host, sent as JSON. */
export type GameEvent =
  | { t: 'hello'; epoch: number; name: string }
  | { t: 'roster'; epoch: number; players: RosterEntry[] }
  | { t: 'respawn' }
  | { t: 'passive'; on: boolean }
  /** `by` is 0 when nobody else was responsible. */
  | { t: 'out'; who: number; by: number; cause: Cause }
  | { t: 'scores'; scores: Score[] }
  /** Asks to start or join the job here, to try the last one again, or to give up. */
  | { t: 'job'; do: 'start' | 'retry' | 'quit' }
  /** Every job in progress, and the host tick this was true. */
  | { t: 'jobs'; tick: number; jobs: Job[] }
  | { t: 'result'; result: JobResult }
  | { t: 'chat'; from: number; text: string }
  /** Sent straight to every other player, not through the host. `hear`: send me your voice. `mic`: I can talk. */
  | { t: 'voice'; hear: boolean; mic: boolean; channel: VoiceChannel };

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
  if (m.t === 'passive' && typeof m.on === 'boolean') return { t: 'passive', on: m.on };
  if (m.t === 'out' && isId(m.who) && (m.by === 0 || isId(m.by)) && CAUSES.includes(m.cause as string)) return { t: 'out', who: m.who, by: m.by as number, cause: m.cause as Cause };
  if (m.t === 'scores' && Array.isArray(m.scores) && m.scores.length <= MAX_PLAYERS) {
    const scores: Score[] = [];
    for (const s of m.scores as Partial<Score>[]) {
      if (!s || !isId(s.id) || !isCount(s.knockouts) || !isCount(s.times) || !isCount(s.cash)) return null;
      scores.push({ id: s.id, knockouts: s.knockouts, times: s.times, cash: s.cash });
    }
    return { t: 'scores', scores };
  }
  if (m.t === 'voice' && typeof m.hear === 'boolean' && typeof m.mic === 'boolean' && (m.channel === 'near' || m.channel === 'room')) return { t: 'voice', hear: m.hear, mic: m.mic, channel: m.channel };
  if (m.t === 'job' && (m.do === 'start' || m.do === 'retry' || m.do === 'quit')) return { t: 'job', do: m.do };
  if (m.t === 'jobs' && isCount(m.tick)) {
    const jobs = parseJobs(m.jobs);
    return jobs && { t: 'jobs', tick: m.tick, jobs };
  }
  if (m.t === 'result') {
    const result = parseResult(m.result);
    return result && { t: 'result', result };
  }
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
