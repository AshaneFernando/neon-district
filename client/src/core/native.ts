/** Phone features that web pages lack. Only the iOS and Android apps contain this file. */
import { App } from '@capacitor/app';
import { Clipboard } from '@capacitor/clipboard';
import { Haptics, ImpactStyle } from '@capacitor/haptics';
import { KeepAwake } from '@capacitor-community/keep-awake';

const quiet = (): undefined => undefined;

export const native = {
  buzz: (ms: number): void => void (ms < 30 ? Haptics.impact({ style: ImpactStyle.Light }) : Haptics.vibrate({ duration: Math.round(ms) })).catch(quiet),
  keepAwake: (on: boolean): Promise<void> => (on ? KeepAwake.keepAwake() : KeepAwake.allowSleep()).catch(quiet),
  copy: (text: string): Promise<boolean> => Clipboard.write({ string: text }).then(() => true, () => false),
  /** Android's Back button. @param handled Returns false when there is nothing left to go back from. */
  onBack: (handled: () => boolean): void => void App.addListener('backButton', () => { if (!handled()) void App.minimizeApp().catch(quiet); }).catch(quiet),
};
