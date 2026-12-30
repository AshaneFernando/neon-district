/** Original sounds for fights, worked out in code so they add nothing to the download. */
export const FIGHT_SOUNDS = ['pistol', 'rifle', 'swing', 'thud', 'crack', 'reload', 'empty', 'ding', 'pickup', 'hurt', 'out'] as const;
export type FightSound = (typeof FIGHT_SOUNDS)[number];

type Wave = (t: number, noise: () => number) => number;
const decay = (t: number, rate: number): number => Math.exp(-t * rate);
const tone = (t: number, hz: number): number => Math.sin(t * hz * Math.PI * 2);
/** A sine that falls in pitch, for thumps. */
const thump = (t: number, from: number, to: number, rate: number): number => Math.sin(Math.PI * 2 * (to * t + ((from - to) * (1 - Math.exp(-rate * t))) / rate));
const click = (t: number, at: number): number => (t >= at ? decay(t - at, 160) : 0);

const RECIPES: Record<FightSound, [seconds: number, wave: Wave]> = {
  pistol: [0.45, (t, n) => n() * decay(t, 38) * 0.9 + thump(t, 210, 55, 30) * decay(t, 16) * 0.8 + n() * decay(t, 9) * 0.12],
  rifle: [0.5, (t, n) => n() * decay(t, 30) + thump(t, 160, 48, 26) * decay(t, 14) * 0.9 + n() * decay(t, 7) * 0.16],
  swing: [0.28, (t, n) => n() * Math.sin(Math.min(1, t / 0.28) * Math.PI) ** 2 * 0.35],
  thud: [0.22, (t, n) => thump(t, 170, 60, 40) * decay(t, 20) + n() * decay(t, 70) * 0.5],
  crack: [0.25, (t, n) => tone(t, 620) * decay(t, 45) * 0.5 + thump(t, 220, 80, 40) * decay(t, 22) + n() * decay(t, 90) * 0.7],
  reload: [0.75, (t, n) => n() * (click(t, 0.02) + click(t, 0.38) * 0.8 + click(t, 0.62) * 1.1) * 0.6 + tone(t, 1700) * (click(t, 0.02) + click(t, 0.62)) * 0.15],
  empty: [0.06, (t, n) => (n() * 0.4 + tone(t, 2100) * 0.3) * decay(t, 130)],
  ding: [0.5, (t) => (tone(t, 1320) + tone(t, 2640 * 1.01) * 0.4 + tone(t, 3970) * 0.2) * decay(t, 11) * 0.4],
  pickup: [0.32, (t) => (t < 0.09 ? tone(t, 587) : tone(t, 880)) * decay(t % 0.09 + (t > 0.09 ? t - 0.09 : 0) * 0.6, 12) * 0.4],
  hurt: [0.3, (t, n) => thump(t, 130, 45, 22) * decay(t, 12) * 0.9 + n() * decay(t, 50) * 0.25],
  out: [1.1, (t) => (thump(t, 330, 90, 3.5) * 0.4 + thump(t, 165, 45, 3.5) * 0.5) * decay(t, 3)],
};

export function synthesize(context: BaseAudioContext, sound: FightSound): AudioBuffer {
  const [seconds, wave] = RECIPES[sound], { sampleRate } = context;
  const buffer = context.createBuffer(1, Math.ceil(seconds * sampleRate), sampleRate), data = buffer.getChannelData(0);
  // Noise is smoothed a little, because raw noise sounds like static. Swings need it much softer.
  let seed = 12345, last = 0;
  const soft = sound === 'swing' ? 0.12 : 0.55;
  const noise = (): number => {
    seed = (seed * 48271) % 2147483647;
    return (last += ((seed / 1073741824 - 1) - last) * soft) * (soft < 0.3 ? 2.2 : 1.2);
  };
  for (let i = 0; i < data.length; i++) {
    const t = i / sampleRate, end = Math.min(1, (seconds - t) / 0.02);
    data[i] = Math.tanh(wave(t, noise) * 1.3) * end;
  }
  return buffer;
}
