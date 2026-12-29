/** Every browser-specific feature lives here, so a native wrapper would only need to replace this file. */

const PREFIX = 'calder.';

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
