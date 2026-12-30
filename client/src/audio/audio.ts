import { Vector3 } from 'three';
import { assetUrl } from '../core/platform.ts';
import { AMBIENCES, ambience, FIGHT_SOUNDS, synthesize, type Ambience, type FightSound } from './synth.ts';

const SOUNDS = ['walking', 'jump', 'land', 'engine', 'skid', 'impact'] as const;
type Sound = (typeof SOUNDS)[number];
interface Loop { source: AudioBufferSourceNode; gain: GainNode }
interface Passing extends Loop { pan: StereoPannerNode; dull: BiquadFilterNode; car: number }
/** Other cars heard at once. */
const PASSING = 3;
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
  private city: GainNode | null = null;
  private cityVolume = 0.7;
  private readonly around = new Map<Ambience, Loop>();
  private readonly passing: Passing[] = [];
  private readonly fight = new Map<FightSound, AudioBuffer>();
  private readonly ear = { at: new Vector3(), right: new Vector3(1, 0, 0) };

  /** Where voices are played, once sound has been allowed. */
  get output(): AudioContext | null {
    return this.context;
  }

  setVolume(volume: number): void {
    this.volume = volume;
    if (this.master) this.master.gain.value = volume;
  }

  /** Streets and passing cars, on top of the overall volume. */
  setCityVolume(volume: number): void {
    this.cityVolume = volume;
    if (this.city) this.city.gain.value = volume;
  }

  /** Must be called from a user gesture. Failure leaves the game silent but playable. */
  async unlock(): Promise<void> {
    try {
      if (!this.context) {
        this.context = new AudioContext();
        this.master = this.context.createGain();
        this.master.gain.value = this.volume;
        this.master.connect(this.context.destination);
        this.city = this.context.createGain();
        this.city.gain.value = this.cityVolume;
        this.city.connect(this.master);
        void this.load(this.context).catch((e: unknown) => console.warn('Sounds could not be loaded', e));
      }
      if (this.context.state !== 'running') await this.context.resume();
    } catch (e) {
      console.warn('Audio is unavailable', e);
    }
  }

  /** Where the listener is, and which way is right. */
  listen(at: Vector3, yaw: number): void {
    this.ear.at.copy(at);
    this.ear.right.set(Math.cos(yaw), 0, -Math.sin(yaw));
  }

  /** @param at Where it happens, or null for the player's own sounds. @param carry Distance in metres at which it is half as loud. */
  effect(sound: FightSound, at: Vector3 | null = null, gain = 1, carry = 12): void {
    const { context, master } = this, buffer = this.fight.get(sound);
    if (!context || !master || !buffer || context.state !== 'running') return;
    const away = at ? at.clone().sub(this.ear.at) : new Vector3(), distance = away.length(), loud = gain / (1 + (distance / carry) ** 2);
    if (loud < 0.01) return;
    const source = context.createBufferSource(), level = context.createGain();
    source.buffer = buffer;
    source.playbackRate.value = 0.94 + Math.random() * 0.12;
    level.gain.value = loud;
    let end: AudioNode = source.connect(level);
    if (at) {
      // Distance dulls a sound as well as quietening it.
      const dull = context.createBiquadFilter(), pan = context.createStereoPanner();
      dull.frequency.value = Math.max(700, 16_000 / (1 + distance / 18));
      pan.pan.value = distance < 1 ? 0 : Math.max(-0.85, Math.min(0.85, away.dot(this.ear.right) / distance));
      end = end.connect(dull).connect(pan);
    }
    end.connect(sound === 'horn' && this.city ? this.city : master);
    source.start();
  }

  pause(): void {
    this.setSteps(0);
    this.setEngine(null);
    this.surround(0, 0, 0);
    this.setPassing([]);
  }

  /** Loudness of the town, the night and the sea, each from 0 to 1. */
  surround(town: number, crickets: number, waves: number): void {
    const now = this.context?.currentTime ?? 0;
    [town, crickets, waves].forEach((v, i) => this.around.get(AMBIENCES[i]!)?.gain.gain.setTargetAtTime(v * 0.5, now, 0.6));
  }

  /** Engines of the nearest other cars. */
  setPassing(cars: { car: number; at: Vector3; speed: number }[]): void {
    if (!this.context || !this.passing.length) return;
    const now = this.context.currentTime, near = cars.map((c) => ({ ...c, away: c.at.clone().sub(this.ear.at) })).map((c) => ({ ...c, far: c.away.length() })).filter((c) => c.far < 60).sort((a, b) => a.far - b.far).slice(0, PASSING);
    for (const p of this.passing) if (!near.some((c) => c.car === p.car)) {
      p.car = -1;
      p.gain.gain.setTargetAtTime(0, now, 0.1);
    }
    for (const c of near) {
      const p = this.passing.find((o) => o.car === c.car) ?? this.passing.find((o) => o.car < 0);
      if (!p) continue;
      p.car = c.car;
      p.gain.gain.setTargetAtTime((0.1 + Math.min(1, Math.abs(c.speed) / 20) * 0.22) / (1 + (c.far / 11) ** 2), now, 0.1);
      p.pan.pan.setTargetAtTime(c.far < 1 ? 0 : Math.max(-0.8, Math.min(0.8, c.away.dot(this.ear.right) / c.far)), now, 0.05);
      p.dull.frequency.setTargetAtTime(Math.max(500, 6000 / (1 + c.far / 14)), now, 0.1);
      p.source.playbackRate.setTargetAtTime(0.62 + (Math.abs(c.speed) % 13) * 0.045 + (c.car % 5) * 0.03, now, 0.12);
    }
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
    for (const s of FIGHT_SOUNDS) this.fight.set(s, synthesize(context, s));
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
    for (const kind of AMBIENCES) {
      const source = context.createBufferSource(), gain = context.createGain();
      source.buffer = ambience(context, kind);
      source.loop = true;
      gain.gain.value = 0;
      source.connect(gain).connect(this.city!);
      source.start();
      this.around.set(kind, { source, gain });
    }
    for (let i = 0; i < PASSING; i++) {
      const { source, gain } = loop('engine'), pan = context.createStereoPanner(), dull = context.createBiquadFilter();
      gain.disconnect();
      gain.connect(dull).connect(pan).connect(this.city!);
      this.passing.push({ source, gain, pan, dull, car: -1 });
    }
    this.steps = loop('walking');
    this.engine = loop('engine');
    this.skid = loop('skid');
  }
}
