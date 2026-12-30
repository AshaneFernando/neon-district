import type { Env } from './env.ts';

const LIFETIME_S = 2 * 60 * 60;
const STUN = { urls: ['stun:stun.cloudflare.com:3478'] };

export interface IceAnswer { iceServers: { urls: string | string[]; username?: string; credential?: string }[]; relay: boolean; expiresIn: number }

/** Swaps the secret key for a short-lived username and password. Only those ever reach a player. */
export async function iceServers(env: Env, request: typeof fetch = fetch): Promise<IceAnswer> {
  const direct: IceAnswer = { iceServers: [STUN], relay: false, expiresIn: LIFETIME_S };
  if (!env.TURN_KEY_ID || !env.TURN_KEY_API_TOKEN) return direct;
  try {
    const answer = await request(`https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl: LIFETIME_S }),
      signal: AbortSignal.timeout(5000),
    });
    if (!answer.ok) {
      console.error('TURN service refused the request', answer.status);
      return direct;
    }
    const { iceServers } = await answer.json<{ iceServers: IceAnswer['iceServers'] | IceAnswer['iceServers'][number] }>();
    const list = (Array.isArray(iceServers) ? iceServers : [iceServers]).map((s) => {
      // Browsers block port 53, and waiting for it slows every connection.
      const urls = (Array.isArray(s.urls) ? s.urls : [s.urls]).filter((u) => !/:53(\?|$)/.test(u));
      return s.username ? { urls, username: s.username, credential: s.credential } : { urls };
    }).filter((s) => s.urls.length > 0);
    return { iceServers: list, relay: true, expiresIn: LIFETIME_S };
  } catch (error) {
    console.error('TURN service did not answer', error instanceof Error ? error.name : 'unknown');
    return direct;
  }
}
