import type { Room } from './room.ts';

export interface Env {
  ASSETS: Fetcher;
  ROOMS: DurableObjectNamespace<Room>;
  DB: D1Database;
  CREATE_LIMIT: RateLimit;
  JOIN_LIMIT: RateLimit;
  API_LIMIT: RateLimit;
  /** Other sites allowed to use this API, separated by spaces. */
  ALLOWED_ORIGINS: string;
  /** Both are secrets. Without them players connect directly, which some networks block. */
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
}
