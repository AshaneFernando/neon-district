export const CHAT_LIMIT = 160;
export const NAME_LIMIT = 16;

/** Refills steadily and allows short bursts. Used for chat, signaling and anything else a peer can repeat. */
export class TokenBucket {
  private tokens: number;
  private last: number | null = null;

  constructor(readonly burst: number, readonly perSecond: number) {
    this.tokens = burst;
  }
  take(nowMs: number): boolean {
    this.tokens = Math.min(this.burst, this.tokens + (Math.max(0, nowMs - (this.last ?? nowMs)) / 1000) * this.perSecond);
    this.last = nowMs;
    if (this.tokens < 1) return false;
    this.tokens--;
    return true;
  }
}

// Stored with letters shifted by 13 so the source does not display slurs.
const shift = (s: string): string => s.replace(/[a-z]/g, (c) => String.fromCharCode(((c.charCodeAt(0) - 84) % 26) + 97));
/** Blocked anywhere they start a word. */
const STARTS = shift('shpx zbgureshpx avttre avttn snttbg genaal ovgpu juber fyhg phag jnaxre ergneq uvgyre jrgonpx tbbx').split(' ');
/** Blocked only as whole words, because longer innocent words contain them. */
const WHOLE = shift('fuvg fuvggl ohyyfuvg nffubyr nffubyrf snt sntf xvxr xvxrf fcvp fcvpf puvax puvaxf pbba encr encvfg encrq qlxr cnxv cbea qvpx qvpxurnq cevpx chffl phz pbpx gjng ahqrf xlf').split(' ');
const LOOKALIKE: Record<string, string> = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '8': 'b', '@': 'a', $: 's', '!': 'i', '|': 'i', '+': 't' };

const plain = (word: string): string =>
  word.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replace(/[01345778@$!|+]/g, (c) => LOOKALIKE[c] ?? c).replace(/[^a-z]/g, '');
const squeeze = (s: string): string => s.replace(/(.)\1+/g, '$1');

function isBlocked(word: string): boolean {
  // Drop closing punctuation first, or "!" would read as the letter i.
  const p = plain(word.replace(/[!|+.,?]+$/, ''));
  if (p.length < 3) return false;
  const s = squeeze(p);
  return STARTS.some((w) => p.startsWith(w) || s.startsWith(squeeze(w))) || WHOLE.some((w) => p === w || (s === squeeze(w) && p.length > w.length));
}

/** Removes characters that could break the layout or impersonate the interface. */
const tidy = (raw: string, limit: number): string =>
  // eslint-disable-next-line no-control-regex
  [...raw.normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, ' ').replace(/\p{M}{3,}/gu, '').replace(/\s+/g, ' ').trim()].slice(0, limit).join('');

/** Stars out blocked words, links and contact details. Returns an empty string when nothing is left to show. */
export function filterChat(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let text = tidy(raw.slice(0, CHAT_LIMIT * 4), CHAT_LIMIT);
  text = text.replace(/\S+@\S+\.\S+/g, '[removed]').replace(/(?:https?:\/\/|www\.)\S+|\b[a-z0-9-]+\.(?:com|net|org|gg|io|xyz|ru|co|me|tv|link|app)\b\S*/gi, '[link removed]').replace(/\+?\d(?:[\s().-]?\d){8,}/g, '[removed]');
  // Letters spaced out one by one count as a single word.
  text = text.replace(/(?<!\S)\S(?: \S){2,}(?!\S)/g, (run) => (isBlocked(run.replaceAll(' ', '')) ? '***' : run));
  return text.split(' ').map((w) => (isBlocked(w) ? '***' : w)).join(' ');
}

export function cleanName(raw: unknown): string {
  const name = typeof raw === 'string' ? tidy(raw.slice(0, 200), NAME_LIMIT).trim() : '';
  return name.length > 0 && filterChat(name) === name && !/[<>]/.test(name) ? name : 'Courier';
}
