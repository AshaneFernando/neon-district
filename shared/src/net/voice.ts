/** Who hears someone talk: people standing close by, or everyone in the room. */
export type VoiceChannel = 'near' | 'room';

/** Metres. Nearby voices fade from full volume to silence between these two distances. */
export const VOICE_FULL = 4;
export const VOICE_RANGE = 40;
/** Positions differ slightly between players, so sending starts a little before the voice can be heard and stops a little after. */
const SEND_START = VOICE_RANGE + 4;
const SEND_STOP = VOICE_RANGE + 10;

/** Volume of a nearby voice, 0 to 1. */
export function nearGain(distance: number): number {
  const left = 1 - (distance - VOICE_FULL) / (VOICE_RANGE - VOICE_FULL);
  return Math.max(0, Math.min(1, left)) ** 2;
}

/** Where a voice comes from as heard by someone facing `yaw`: x is right, z is behind. Never longer than 1. */
export function heardFrom(ear: { x: number; z: number }, voice: { x: number; z: number }, yaw: number): { x: number; z: number } {
  const dx = voice.x - ear.x, dz = voice.z - ear.z, scale = 1 / Math.max(1, Math.hypot(dx, dz));
  return { x: (dx * Math.cos(yaw) - dz * Math.sin(yaw)) * scale, z: (dx * Math.sin(yaw) + dz * Math.cos(yaw)) * scale };
}

export interface SendCheck {
  /** The microphone is on and the player is talking. */
  talking: boolean;
  /** The other player has voice on and wants to hear this one. */
  hears: boolean;
  blocked: boolean;
  channel: VoiceChannel;
  /** Metres between the two, or Infinity when unknown. */
  distance: number;
  /** Whether sound is going to them now. */
  sending: boolean;
}
/** Whether to send this player's voice to one other player. Sound that should not be heard never leaves the device. */
export function shouldSend(c: SendCheck): boolean {
  if (!c.talking || !c.hears || c.blocked) return false;
  return c.channel === 'room' || c.distance < (c.sending ? SEND_STOP : SEND_START);
}

/** Asks the other browser to send speech at a modest rate, and almost nothing during silence. */
export function tuneSpeech(sdp: string): string {
  const opus = /^a=rtpmap:(\d+) opus\/48000/im.exec(sdp)?.[1];
  if (!opus) return sdp;
  const wanted = 'maxaveragebitrate=32000;usedtx=1';
  const line = new RegExp(`^a=fmtp:${opus} ([^\\r\\n]*)`, 'm');
  if (!line.test(sdp)) return sdp.replace(new RegExp(`^(a=rtpmap:${opus} [^\\r\\n]*)`, 'm'), `$1\r\na=fmtp:${opus} ${wanted}`);
  return sdp.replace(line, (_, old: string) => `a=fmtp:${opus} ${[...old.split(';').filter((p) => p && !/^\s*(maxaveragebitrate|usedtx)=/.test(p)), wanted].join(';')}`);
}
