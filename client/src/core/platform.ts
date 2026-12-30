/** Every browser-specific feature lives here, so a native wrapper would only need to replace this file. */

const PREFIX = 'calder.';

/** Address of a file in public/assets, wherever the game is hosted. */
export const assetUrl = (path: string): string => `${import.meta.env.BASE_URL}assets/${path}`;

export const platform = {
  isTouch: (): boolean => matchMedia('(pointer: coarse)').matches && navigator.maxTouchPoints > 0,

  load<T extends object>(key: string, fallback: T): T {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(PREFIX + key) ?? 'null');
      return saved && typeof saved === 'object' ? { ...fallback, ...saved } : { ...fallback };
    } catch {
      return { ...fallback };
    }
  },

  save(key: string, value: object): void {
    try {
      localStorage.setItem(PREFIX + key, JSON.stringify(value));
    } catch {
      // Private browsing can refuse storage. The game still works for this session.
    }
  },

  /** Returns false where the browser does not allow it, such as pages without HTTPS. */
  async copy(text: string): Promise<boolean> {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  },

  /** Browsers only offer microphones to secure pages. */
  hasMicrophones: (): boolean => typeof navigator.mediaDevices?.getUserMedia === 'function',

  /** Asks the player for permission the first time. */
  openMicrophone: (id: string): Promise<MediaStream> => navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1, ...(id ? { deviceId: { ideal: id } } : {}) },
  }),

  /** Names are only known once permission was given. */
  async microphones(): Promise<{ id: string; name: string }[]> {
    const all = await navigator.mediaDevices.enumerateDevices();
    return all.filter((d) => d.kind === 'audioinput' && d.deviceId).map((d, i) => ({ id: d.deviceId, name: d.label || `Microphone ${i + 1}` }));
  },

  /** Tells iPhones that this page both plays and records, so voices use the loudspeaker rather than the earpiece where possible. */
  setCalling(on: boolean): void {
    const { audioSession } = navigator as Navigator & { audioSession?: { type: string } };
    if (audioSession) audioSession.type = on ? 'play-and-record' : 'auto';
  },

  /** The first connected gamepad with a layout the browser understands. */
  gamepad: (): Gamepad | null => navigator.getGamepads?.().find((p) => p?.connected && p.mapping === 'standard') ?? null,
  rumble(strength: number, ms: number): void {
    const motor = (platform.gamepad() as (Gamepad & { vibrationActuator?: { playEffect?: (type: string, o: object) => Promise<unknown> } }) | null)?.vibrationActuator;
    void motor?.playEffect?.('dual-rumble', { duration: ms, strongMagnitude: Math.min(1, strength), weakMagnitude: Math.min(1, strength * 0.7) }).catch(() => undefined);
  },

  canFullscreen: (): boolean => document.fullscreenEnabled === true,
  isFullscreen: (): boolean => document.fullscreenElement !== null,

  async toggleFullscreen(): Promise<void> {
    if (document.fullscreenElement) return document.exitFullscreen();
    await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
    // Only Android browsers support this. Elsewhere the rotate screen covers it.
    const o = screen.orientation as ScreenOrientation & { lock?: (type: string) => Promise<void> };
    await o?.lock?.('landscape').catch(() => undefined);
  },
};
