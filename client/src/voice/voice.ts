import { heardFrom, nearGain, shouldSend } from '@calder/shared';
import type { GameAudio } from '../audio/audio.ts';
import { platform } from '../core/platform.ts';
import type { Settings } from '../core/settings.ts';
import type { PeerLink } from '../net/link.ts';
import type { Online, VoiceNews } from '../net/online.ts';

const UPDATE_MS = 50;
/** Keeps sending briefly after the key is released, so the last word is not cut off. */
const TAIL_MS = 250;
/** Loudness that counts as speech, and how long the sign stays on after it. */
const SPEECH = 0.012;
const SIGN_MS = 350;
const OFF: VoiceNews = { t: 'voice', hear: false, mic: false, channel: 'near' };

export type MicState = 'off' | 'asking' | 'live' | 'denied' | 'missing' | 'busy' | 'insecure';
const PROBLEMS: Record<string, MicState> = { NotAllowedError: 'denied', SecurityError: 'denied', NotFoundError: 'missing', OverconstrainedError: 'missing' };

/** Measures how loud something is. */
class Meter {
  readonly node: AnalyserNode;
  private readonly samples: Float32Array<ArrayBuffer>;
  constructor(context: AudioContext) {
    this.node = context.createAnalyser();
    this.node.fftSize = 1024;
    this.samples = new Float32Array(this.node.fftSize);
  }
  read(): number {
    this.node.getFloatTimeDomainData(this.samples);
    let sum = 0;
    for (const v of this.samples) sum += v * v;
    return Math.sqrt(sum / this.samples.length);
  }
}

/** Plays one player's voice, either from where they stand or evenly to both ears. */
class Speaker {
  readonly meter: Meter;
  spoke = -Infinity;
  /** Volume after distance and settings, 0 when they should not be heard. */
  volume = 0;
  private readonly source: MediaStreamAudioSourceNode;
  private readonly level: GainNode;
  private readonly around: PannerNode;
  private readonly even: GainNode;
  private readonly element = new Audio();

  constructor(private readonly context: AudioContext, track: MediaStreamTrack, out: AudioNode) {
    const stream = new MediaStream([track]);
    // Chrome only decodes a remote voice while an element is attached to it. The sound itself comes from the nodes below.
    this.element.muted = true;
    this.element.srcObject = stream;
    void this.element.play().catch(() => undefined);
    this.meter = new Meter(context);
    this.level = context.createGain();
    this.level.gain.value = 0;
    // Distance is worked out by the game, so the panner only turns the sound.
    this.around = new PannerNode(context, { panningModel: platform.isTouch() ? 'equalpower' : 'HRTF', distanceModel: 'linear', rolloffFactor: 0 });
    this.even = context.createGain();
    this.source = context.createMediaStreamSource(stream);
    this.source.connect(this.meter.node).connect(this.level);
    this.around.connect(out);
    this.even.connect(out);
    this.level.connect(this.even);
  }

  private turned = false;
  /** @param from Direction of the voice, or null to play it evenly. */
  place(volume: number, from: { x: number; z: number } | null): void {
    const now = this.context.currentTime;
    this.volume = volume;
    this.level.gain.setTargetAtTime(volume, now, 0.04);
    if (from) {
      this.around.positionX.setTargetAtTime(from.x, now, 0.05);
      this.around.positionZ.setTargetAtTime(from.z, now, 0.05);
    }
    if (this.turned === (from !== null)) return;
    this.turned = from !== null;
    this.level.disconnect();
    this.level.connect(from ? this.around : this.even);
  }

  wake(): void {
    if (this.element.paused) void this.element.play().catch(() => undefined);
  }

  close(): void {
    for (const n of [this.source, this.meter.node, this.level, this.around, this.even]) n.disconnect();
    this.element.srcObject = null;
  }
}

/** Voice chat over the connections the room already has. Off, and without touching the microphone, until turned on. */
export class Voice {
  on = false;
  mic: MicState = 'off';
  /** Silences this player without letting go of the microphone. */
  selfMuted = false;
  readonly muted = new Set<number>();
  /** Volume chosen for each player. 1 when not listed. */
  readonly volumes = new Map<number, number>();
  /** Everyone who can be heard talking now, including this player. */
  readonly speaking = new Set<number>();
  /** Lets the level bar in the menu show the microphone without anyone being sent it. */
  checking = false;
  /** How loud this player's own microphone is, for the level bar. */
  level = 0;
  private stream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private micMeter: Meter | null = null;
  private bus: GainNode | null = null;
  private held = false;
  private tail = 0;
  private spoke = -Infinity;
  private updated = 0;
  private yaw = 0;
  /** Counts requests for a microphone, so an answer that comes too late is ignored. */
  private request = 0;
  private readonly speakers = new Map<PeerLink, Speaker>();
  private readonly news = new Map<number, VoiceNews>();
  /** What each connection was last told. */
  private readonly told = new WeakMap<PeerLink, string>();

  constructor(private readonly online: Online, private readonly settings: Settings, private readonly audio: GameAudio, private readonly events: { changed: () => void; notice: (text: string) => void }) {
    if (platform.hasMicrophones()) navigator.mediaDevices.addEventListener('devicechange', () => { if (this.on) this.events.changed(); });
  }

  receive(from: number, news: VoiceNews | null): void {
    const before = this.news.get(from);
    if (news) this.news.set(from, news);
    else {
      this.news.delete(from);
      this.muted.delete(from);
      this.volumes.delete(from);
    }
    if (before?.mic !== news?.mic) this.events.changed();
  }

  hasMic(id: number): boolean {
    return id === this.online.me.id ? this.mic === 'live' : this.news.get(id)?.mic === true;
  }

  /** Must be called from a click or tap, so the browser allows sound. */
  async enable(): Promise<void> {
    if (this.on || !this.online.room) return;
    this.on = true;
    this.selfMuted = false;
    await this.audio.unlock();
    const context = this.audio.output;
    if (!this.on) return;
    if (!context) {
      this.on = false;
      this.events.notice('This browser would not play sound, so voice chat is not available.');
      return this.events.changed();
    }
    if (!this.bus) {
      this.bus = context.createGain();
      // Evens out several people talking at once, or someone shouting.
      this.bus.connect(context.createDynamicsCompressor()).connect(context.destination);
    }
    this.setVolume();
    this.events.changed();
    await this.openMic();
  }

  disable(): void {
    if (!this.on) return;
    this.on = this.held = false;
    this.tail = 0;
    this.closeMic();
    this.mic = 'off';
    for (const s of this.speakers.values()) s.close();
    this.speakers.clear();
    this.speaking.clear();
    for (const [, link] of this.online.room?.links ?? []) {
      link.speak(null);
      this.tell(link, OFF);
    }
    if (!this.online.room) {
      this.muted.clear();
      this.volumes.clear();
      this.news.clear();
    }
    this.events.changed();
  }

  /** Also used to try again after a refusal, and to change to another microphone. */
  async openMic(): Promise<void> {
    if (!this.on) return;
    const request = ++this.request;
    if (!platform.hasMicrophones()) return this.micFailed('insecure');
    if (!this.stream) this.mic = 'asking';
    this.events.changed();
    let stream: MediaStream;
    try {
      platform.setCalling(true);
      stream = await platform.openMicrophone(this.settings.micId);
    } catch (error) {
      if (request !== this.request) return;
      console.warn('The microphone could not be opened', error);
      const problem = PROBLEMS[error instanceof DOMException ? error.name : ''] ?? 'busy';
      if (!this.stream) return this.micFailed(problem);
      this.events.notice('That microphone could not be opened, so the previous one is still in use.');
      return this.events.changed();
    }
    // Voice was turned off, or another microphone chosen, while the browser was asking.
    if (request !== this.request) return stream.getTracks().forEach((t) => t.stop());
    this.releaseStream();
    this.stream = stream;
    const track = stream.getAudioTracks()[0]!;
    track.enabled = false;
    // Unplugged, or permission taken away. Stopping a track ourselves does not come here.
    track.onended = () => {
      if (this.stream !== stream) return;
      this.releaseStream();
      this.events.notice('The microphone was disconnected. Looking for another one…');
      void this.openMic();
    };
    this.listenTo(stream);
    this.mic = 'live';
    this.events.changed();
  }

  /** The player can still listen. */
  private micFailed(state: MicState): void {
    this.mic = state;
    platform.setCalling(false);
    this.events.changed();
  }

  private listenTo(stream: MediaStream): void {
    const context = this.audio.output!;
    try {
      this.micSource = context.createMediaStreamSource(stream);
      this.micMeter = new Meter(context);
      this.micSource.connect(this.micMeter.node);
    } catch (error) {
      // Some Firefox versions refuse a microphone running at another rate. Only the level bar is lost.
      console.warn('No microphone level available', error);
      this.micSource = this.micMeter = null;
    }
  }

  private closeMic(): void {
    this.request++;
    this.releaseStream();
    platform.setCalling(false);
  }

  private releaseStream(): void {
    const { stream } = this;
    this.stream = null;
    this.micSource?.disconnect();
    this.micSource = this.micMeter = null;
    this.level = 0;
    for (const link of this.online.room?.links.values() ?? []) link.speak(null);
    stream?.getTracks().forEach((t) => t.stop());
  }

  setVolume(): void {
    if (this.bus) this.bus.gain.value = this.settings.voiceVolume;
  }

  /** The talk key or button went down or up. With an open microphone it switches mute instead. */
  hold(down: boolean): void {
    if (!this.on) return;
    if (this.settings.voiceMode === 'open') {
      if (down) this.muteSelf(!this.selfMuted);
      return;
    }
    if (this.held && !down) this.tail = performance.now() + TAIL_MS;
    this.held = down;
    this.updated = 0;
  }

  /** Lets go of the talk key, for when its release cannot be seen. */
  release(): void {
    if (this.held) this.hold(false);
    this.held = false;
  }

  muteSelf(on: boolean): void {
    this.selfMuted = on;
    this.updated = 0;
    this.events.changed();
  }

  mute(id: number, on: boolean): void {
    if (on) this.muted.add(id);
    else this.muted.delete(id);
    this.events.changed();
  }

  /** Whether the microphone is being sent to anyone in reach. */
  get talking(): boolean {
    return this.mic === 'live' && !this.selfMuted && (this.settings.voiceMode === 'open' || this.held || performance.now() < this.tail);
  }

  /** Browsers may silence a page after a phone call or in the background. Any tap brings it back. */
  wake(): void {
    if (!this.on) return;
    void this.audio.unlock();
    for (const s of this.speakers.values()) s.wake();
  }

  /** Decides who is sent and who is heard. Cheap enough to call every tick. */
  update(now: number, yaw: number): void {
    this.yaw = yaw;
    const { room } = this.online;
    if (!this.on || !room || !this.bus || now - this.updated < UPDATE_MS) return;
    this.updated = now;
    const { talking } = this, track = this.stream?.getAudioTracks()[0] ?? null;
    if (track) track.enabled = talking || this.checking;
    this.level = this.micMeter?.read() ?? 0;
    for (const [link, s] of this.speakers) {
      if (link.open && [...room.links.values()].includes(link)) continue;
      s.close();
      this.speakers.delete(link);
    }
    this.speaking.clear();
    for (const [id, link] of room.links) if (link.open) this.serve(id, link, now, talking ? track : null);
    if (talking && (!this.micMeter || this.level > SPEECH)) this.spoke = now;
    if (talking && now - this.spoke < SIGN_MS) this.speaking.add(this.online.me.id);
  }

  private serve(id: number, link: PeerLink, now: number, track: MediaStreamTrack | null): void {
    const { online: { world, me, blocked }, settings } = this;
    const theirs = this.news.get(id), them = world.players.get(id);
    const here = world.where(me), there = them && world.where(them);
    const distance = there ? Math.hypot(there.x - here.x, there.y - here.y, there.z - here.z) : Infinity;
    const wanted = this.muted.has(id) || blocked.has(id) ? 0 : this.volumes.get(id) ?? 1;
    this.tell(link, { t: 'voice', hear: wanted > 0, mic: this.mic === 'live', channel: settings.voiceChannel });
    const send = shouldSend({ talking: track !== null, hears: theirs?.hear === true, blocked: blocked.has(id), channel: settings.voiceChannel, distance, sending: link.speaking });
    link.speak(send ? track : null);

    let speaker = this.speakers.get(link);
    if (!speaker) {
      if (!link.heard || !this.audio.output) return;
      speaker = new Speaker(this.audio.output, link.heard, this.bus!);
      this.speakers.set(link, speaker);
    }
    const near = theirs?.channel !== 'room';
    speaker.place(wanted * (near ? nearGain(distance) : 1), near && there && settings.voiceAround ? heardFrom(here, there, this.yaw) : null);
    if (speaker.volume > 0.01 && speaker.meter.read() > SPEECH) speaker.spoke = now;
    if (speaker.volume > 0.01 && now - speaker.spoke < SIGN_MS) this.speaking.add(id);
  }

  private tell(link: PeerLink, news: VoiceNews): void {
    const text = JSON.stringify(news);
    if (!link.open || (this.told.get(link) ?? JSON.stringify(OFF)) === text) return;
    this.told.set(link, text);
    link.send('events', text);
  }
}
