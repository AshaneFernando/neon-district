import { platform } from './platform.ts';
import type { PresetName } from './quality.ts';

export interface Settings {
  quality: 'auto' | PresetName;
  /** Last preset that auto mode settled on for this device. */
  autoPreset: PresetName | null;
  sensitivity: number;
  invertY: boolean;
  volume: number;
  showStats: boolean;
}

const DEFAULTS: Settings = { quality: 'auto', autoPreset: null, sensitivity: 1, invertY: false, volume: 0.7, showStats: true };

export function loadSettings(): Settings {
  const s = platform.load('settings', DEFAULTS);
  if (!['auto', 'low', 'medium', 'high'].includes(s.quality)) s.quality = 'auto';
  if (!['low', 'medium', 'high'].includes(s.autoPreset ?? '')) s.autoPreset = null;
  if (!(s.sensitivity >= 0.2 && s.sensitivity <= 3)) s.sensitivity = 1;
  if (!(s.volume >= 0 && s.volume <= 1)) s.volume = DEFAULTS.volume;
  return s;
}

export const saveSettings = (s: Settings): void => platform.save('settings', s);
