import { tuneSpeech } from '@calder/shared';
import type { Channel } from './role.ts';

export interface LinkConditions { delayMs: number; jitterMs: number; loss: number }
/** Unsent data beyond this means the network cannot keep up, so old snapshots are dropped instead of queued. */
const MAX_WAITING = 64_000;
const MESSAGE_LIMIT = 32_000;

/** `me` names the attempt that sent this, `you` the attempt it was meant for, once known. */
export interface SignalData { me: string; you?: string; description?: RTCSessionDescriptionInit; candidate?: RTCIceCandidateInit }

export interface LinkEvents {
  signal: (data: SignalData) => void;
  message: (data: string | ArrayBuffer) => void;
  open: () => void;
  /** The connection failed and one repair attempt did not help, or the other side closed it. */
  lost: () => void;
}

/** A direct connection to one other player, with a fast channel, a reliable one and a place for voice. */
export class PeerLink {
  readonly pc: RTCPeerConnection;
  open = false;
  readonly name = Math.random().toString(36).slice(2, 10);
  /** The other side's attempt, once heard from. */
  other: string | undefined;
  private readonly channels: Record<Channel, RTCDataChannel>;
  /**
   * Agreed from the start but carrying nothing, so turning voice on later needs no new negotiation.
   * The side that did not start the connection gets it with the first offer.
   */
  private voice: RTCRtpTransceiver | undefined;
  private mic: MediaStreamTrack | null = null;
  private sent: MediaStreamTrack | null = null;
  private swapping = false;
  private repairTimer = 0;
  private closed = false;
  /** Candidates that arrive before the description they belong to. */
  private early: RTCIceCandidateInit[] = [];
  /** Handles one incoming message at a time, since each step is asynchronous. */
  private work = Promise.resolve();

  /**
   * @param leads Exactly one side starts and repairs the connection. If both could, their offers would sometimes
   * cross, and browsers do not always recover from that.
   */
  constructor(config: RTCConfiguration, private readonly leads: boolean, private readonly events: LinkEvents, private readonly bad: LinkConditions | null) {
    this.pc = new RTCPeerConnection(config);
    // Agreed numbers mean both sides create the channels themselves, so neither waits for the other.
    this.channels = {
      state: this.pc.createDataChannel('state', { negotiated: true, id: 0, ordered: false, maxRetransmits: 0 }),
      events: this.pc.createDataChannel('events', { negotiated: true, id: 1 }),
    };
    for (const c of Object.values(this.channels)) {
      c.binaryType = 'arraybuffer';
      c.onopen = () => {
        if (this.open || Object.values(this.channels).some((x) => x.readyState !== 'open')) return;
        this.open = true;
        events.open();
      };
      c.onmessage = (e: MessageEvent<string | ArrayBuffer>) => {
        const size = typeof e.data === 'string' ? e.data.length : e.data.byteLength;
        if (size <= MESSAGE_LIMIT) events.message(e.data);
      };
      c.onclose = () => this.fail();
    }
    if (leads) this.voice = this.pc.addTransceiver('audio', { direction: 'sendrecv' });
    if (leads) this.pc.onnegotiationneeded = () => void this.offer();
    this.pc.onicecandidate = (e) => { if (e.candidate) this.tell({ candidate: e.candidate.toJSON() }); };
    this.pc.onconnectionstatechange = () => this.stateChanged();
  }

  private async offer(): Promise<void> {
    try {
      await this.pc.setLocalDescription();
      this.describe();
    } catch (error) {
      if (!this.closed) console.warn('Could not start a connection', error);
    }
  }

  private describe(): void {
    const d = this.pc.localDescription;
    if (d) this.tell({ description: { type: d.type, sdp: tuneSpeech(d.sdp) } });
  }

  private tell(data: Pick<SignalData, 'description' | 'candidate'>): void {
    this.events.signal({ me: this.name, you: this.other, ...data });
  }

  signal(data: SignalData): void {
    this.other = data.me;
    this.work = this.work.then(() => this.handle(data)).catch((error: unknown) => {
      // Another player can send anything here, so a bad message must never break the game.
      if (!this.closed) console.warn('Ignored a bad connection message', error);
    });
  }

  private async handle({ description, candidate }: SignalData): Promise<void> {
    const { pc } = this;
    if (this.closed) return;
    if (description) {
      if (description.type !== (this.leads ? 'answer' : 'offer')) return;
      await pc.setRemoteDescription(description);
      for (const c of this.early.splice(0)) await pc.addIceCandidate(c).catch(() => undefined);
      if (description.type === 'offer') {
        this.voice ??= pc.getTransceivers().find((t) => t.receiver.track.kind === 'audio');
        if (this.voice) this.voice.direction = 'sendrecv';
        await pc.setLocalDescription();
        this.describe();
        void this.swap();
      }
    } else if (candidate) {
      if (!pc.remoteDescription) this.early.push(candidate);
      else await pc.addIceCandidate(candidate);
    }
  }

  private stateChanged(): void {
    const s = this.pc.connectionState;
    clearTimeout(this.repairTimer);
    if (s === 'disconnected' || s === 'failed') {
      // Moving from Wi-Fi to mobile data breaks the route but not the session, so look for a new route first.
      if (this.leads) this.pc.restartIce();
      this.repairTimer = window.setTimeout(() => this.fail(), 6000);
    }
    if (s === 'closed') this.fail();
  }

  private fail(): void {
    if (this.closed) return;
    this.close();
    this.events.lost();
  }

  send(channel: Channel, data: string | ArrayBuffer): void {
    const c = this.channels[channel];
    if (c.readyState !== 'open' || (channel === 'state' && c.bufferedAmount > MAX_WAITING)) return;
    if (!this.bad) return this.push(c, data);
    if (channel === 'state' && Math.random() < this.bad.loss) return;
    setTimeout(() => this.push(c, data), this.bad.delayMs + (channel === 'state' ? Math.random() * this.bad.jitterMs : 0));
  }

  private push(c: RTCDataChannel, data: string | ArrayBuffer): void {
    if (c.readyState !== 'open') return;
    if (typeof data === 'string') c.send(data);
    else c.send(data);
  }

  /** What the other player is saying. Silent until they talk. */
  get heard(): MediaStreamTrack | null {
    return this.voice?.receiver.track ?? null;
  }

  get speaking(): boolean {
    return this.mic !== null;
  }

  /** Sends this sound, or nothing at all when null. */
  speak(mic: MediaStreamTrack | null): void {
    if (mic === this.mic) return;
    this.mic = mic;
    void this.swap();
  }

  /** One change at a time, always ending on the latest request. */
  private async swap(): Promise<void> {
    if (this.swapping || !this.voice) return;
    this.swapping = true;
    try {
      while (!this.closed && this.sent !== this.mic) {
        const { mic } = this;
        await this.voice.sender.replaceTrack(mic);
        this.sent = mic;
      }
    } catch (error) {
      this.mic = this.sent;
      if (!this.closed) console.warn('Could not change the microphone on a connection', error);
    } finally {
      this.swapping = false;
    }
  }

  /** Round trip in milliseconds, and whether traffic passes through a relay. */
  async route(): Promise<{ ms: number; relay: boolean } | null> {
    if (this.closed) return null;
    const stats = [...(await this.pc.getStats()).values()] as (RTCIceCandidatePairStats & { localCandidateId?: string; selected?: boolean })[];
    const pair = stats.find((s) => s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded');
    if (!pair) return null;
    const local = stats.find((s) => s.id === pair.localCandidateId) as unknown as { candidateType?: string } | undefined;
    const added = this.bad ? this.bad.delayMs * 2 : 0;
    return { ms: Math.round((pair.currentRoundTripTime ?? 0) * 1000 + added), relay: local?.candidateType === 'relay' };
  }

  close(): void {
    this.closed = true;
    this.open = false;
    clearTimeout(this.repairTimer);
    this.pc.close();
  }
}
