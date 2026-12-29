import { assetUrl } from '../core/platform.ts';

const SOUNDS = ['walking', 'jump', 'land', 'engine', 'skid', 'impact'] as const;
type Sound = (typeof SOUNDS)[number];
interface Loop { source: AudioBufferSourceNode; gain: GainNode }
const GEARS = [0, 9, 18, 29, 42, 70];

/** Sound effects. Browsers only allow audio after a tap or key press, so nothing starts before unlock(). */
export class GameAudio {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private readonly buffers = new Map<Sound, AudioBuffer>();
  private steps: Loop | null = null;
  private engine: Loop | null = null;
  private skid: Loop | null = null;
  private volume = 0.7;

  setVolume(volume: number): void {
    this.volume = volume;
    if (this.master) this.master.gain.value = volume;
  }

  /** Must be called from a user gesture. Failure leaves the game silent but playable. */
  async unlock(): Promise<void> {
    try {
      if (!this.context) {
        this.context = new AudioContext();
        this.master = this.context.createGain();
        this.master.gain.value = this.volume;
        this.master.connect(this.context.destination);
        void this.load(this.context).catch((e: unknown) => console.warn('Sounds could not be loaded', e));
      }
      if (this.context.state !== 'running') await this.context.resume();
    } catch (e) {
      console.warn('Audio is unavailable', e);
    }
  }

  pause(): void {
    this.setSteps(0);
    this.setEngine(null);
  }

  play(sound: 'jump' | 'land' | 'impact', gain = 1): void {
    const buffer = this.buffers.get(sound);
    if (!this.context || !this.master || !buffer) return;
    const source = this.context.createBufferSource();
    const level = this.context.createGain();
    source.buffer = buffer;
    level.gain.value = gain;
    source.connect(level).connect(this.master);
    source.start();
  }

  /** Ground speed in m/s. Zero silences footsteps. */
  setSteps(speed: number): void {
    if (!this.steps || !this.context) return;
    const now = this.context.currentTime;
    this.steps.gain.gain.setTargetAtTime(speed > 0.4 ? 0.5 : 0, now, 0.04);
    this.steps.source.playbackRate.setTargetAtTime(Math.min(1.6, 0.6 + speed * 0.13), now, 0.08);
  }

  /** Pass null when not driving. The pitch climbs through each gear and drops at the change. */
  setEngine(drive: { speed: number; throttle: number; slip: number } | null): void {
    if (!this.engine || !this.skid || !this.context) return;
    const now = this.context.currentTime;
    this.engine.gain.gain.setTargetAtTime(drive ? 0.22 + Math.abs(drive.throttle) * 0.2 : 0, now, 0.08);
    this.skid.gain.gain.setTargetAtTime(drive && Math.abs(drive.speed) > 3 ? Math.max(0, drive.slip - 0.25) * 0.5 : 0, now, 0.06);
    if (!drive) return;
    const v = Math.abs(drive.speed);
    const gear = Math.max(1, GEARS.findIndex((top) => v < top));
    const low = GEARS[gear - 1]!, high = GEARS[gear]!;
    const revs = (v - low) / (high - low);
    this.engine.source.playbackRate.setTargetAtTime(gear === 1 ? 0.6 + revs * 0.8 : 0.85 + revs * 0.6, now, 0.07);
  }

  private async load(context: AudioContext): Promise<void> {
    await Promise.all(SOUNDS.map(async (name) => {
      const res = await fetch(assetUrl(`audio/${name}.wav`));
      if (!res.ok) throw new Error(`${name}: ${res.status}`);
      this.buffers.set(name, await context.decodeAudioData(await res.arrayBuffer()));
    }));
    const loop = (sound: Sound): Loop => {
      const source = context.createBufferSource();
      const gain = context.createGain();
      source.buffer = this.buffers.get(sound)!;
      source.loop = true;
      gain.gain.value = 0;
      source.connect(gain).connect(this.master!);
      source.start();
      return { source, gain };
    };
    this.steps = loop('walking');
    this.engine = loop('engine');
    this.skid = loop('skid');
  }
}
