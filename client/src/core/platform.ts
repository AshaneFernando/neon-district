/** Every feature that differs between browsers and the apps lives here. */

const PREFIX = 'calder.';

/** True in the iOS and Android apps. */
export const APP = import.meta.env.MODE === 'app';
/** Empty when the game and the server share an address. The apps and separate sites set this at build time. */
export const SERVER = (import.meta.env.VITE_API_BASE as string | undefined)?.replace(/\/$/, '') ?? '';
const native = APP ? (await import('./native.ts')).native : null;

/** Chrome and Edge offer to install the game once, soon after the page opens, so listen from the start. */
type InstallOffer = Event & { prompt(): Promise<unknown>; userChoice: Promise<{ outcome: string }> };
let offer: InstallOffer | null = null, offerChanged: () => void = () => undefined;
globalThis.addEventListener?.('beforeinstallprompt', (e) => {
  e.preventDefault();
  offer = e as InstallOffer;
  offerChanged();
});
globalThis.addEventListener?.('appinstalled', () => {
  offer = null;
  offerChanged();
});
let awake: WakeLockSentinel | null = null, wantAwake = false;

/** Address of a file in public/assets, wherever the game is hosted. */
export const assetUrl = (path: string): string => `${import.meta.env.BASE_URL}assets/${path}`;

/** Address of a page that opens in a browser. An app's own address means nothing outside it. */
export const webUrl = (path: string): string => APP ? `${SERVER}/${path}` : path;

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
    if (native) return native.copy(text);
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

  /** A short buzz. iPhones do not offer this to web pages. */
  canVibrate: (): boolean => platform.isTouch() && (APP || 'vibrate' in navigator),
  buzz(ms: number): void {
    if (native) return native.buzz(ms);
    // Browsers refuse, with a warning, until the page has been touched.
    if (platform.canVibrate() && navigator.userActivation?.hasBeenActive !== false) navigator.vibrate(Math.round(ms));
  },

  /** Stops the screen from dimming while nothing is being touched. */
  async keepAwake(on: boolean): Promise<void> {
    if (native) return native.keepAwake(on);
    wantAwake = on;
    if (!on) {
      void awake?.release();
      awake = null;
      return;
    }
    if (!('wakeLock' in navigator) || (awake && !awake.released)) return;
    try {
      const lock = await navigator.wakeLock.request('screen');
      if (wantAwake) awake = lock;
      else void lock.release();
    } catch {
      // Refused when the battery is low.
    }
  },

  /** True when opened from the home screen or as an app. */
  isInstalled: (): boolean => APP || matchMedia('(display-mode: standalone)').matches || (matchMedia('(display-mode: fullscreen)').matches && !document.fullscreenElement) || (navigator as Navigator & { standalone?: boolean }).standalone === true,
  /** iPhones and iPads can only be told how. */
  installs: (): 'button' | 'by hand' | null => platform.isInstalled() ? null : offer ? 'button' : 'standalone' in navigator && platform.isTouch() ? 'by hand' : null,
  onInstallChange(then: () => void): void {
    offerChanged = then;
  },
  async install(): Promise<void> {
    const o = offer;
    if (!o) return;
    await o.prompt();
    // An offer can only be used once.
    offer = null;
    offerChanged();
  },

  /** Saves the rest of the game for playing without a connection, and says when that is done. */
  async saveOffline(done: () => void): Promise<void> {
    if (!('serviceWorker' in navigator) || (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData) return;
    navigator.serviceWorker.addEventListener('message', (e) => { if (e.data === 'saved') done(); });
    const { active } = await navigator.serviceWorker.ready;
    active?.postMessage('save');
  },

  /** Android's Back button. Browsers keep it for themselves. */
  onBack: (handled: () => boolean): void => native?.onBack(handled),

  /** The apps always fill the screen. */
  canFullscreen: (): boolean => !APP && document.fullscreenEnabled === true,
  isFullscreen: (): boolean => document.fullscreenElement !== null,

  async toggleFullscreen(): Promise<void> {
    if (document.fullscreenElement) return document.exitFullscreen();
    await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
    // Only Android browsers support this. Elsewhere the rotate screen covers it.
    const o = screen.orientation as ScreenOrientation & { lock?: (type: string) => Promise<void> };
    await o?.lock?.('landscape').catch(() => undefined);
  },
};
