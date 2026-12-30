import { cleanName } from '@calder/shared';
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
  name: string;
  /** Text and voice chat stay off until the player has answered the age and terms screen. */
  chat: 'ask' | 'on' | 'off' | 'child';
  /** How well this device could host, from the hosting test, or null when never tested. */
  hostScore: number | null;
}

const DEFAULTS: Settings = { quality: 'auto', autoPreset: null, sensitivity: 1, invertY: false, volume: 0.7, showStats: true, name: '', chat: 'ask', hostScore: null };

export function loadSettings(): Settings {
  const s = platform.load('settings', DEFAULTS);
  if (!['auto', 'low', 'medium', 'high'].includes(s.quality)) s.quality = 'auto';
  if (!['low', 'medium', 'high'].includes(s.autoPreset ?? '')) s.autoPreset = null;
  if (!(s.sensitivity >= 0.2 && s.sensitivity <= 3)) s.sensitivity = 1;
  if (!(s.volume >= 0 && s.volume <= 1)) s.volume = DEFAULTS.volume;
  if (!['ask', 'on', 'off', 'child'].includes(s.chat)) s.chat = 'ask';
  s.name = s.name ? cleanName(s.name) : '';
  if (!(s.hostScore! >= 0 && s.hostScore! <= 100)) s.hostScore = null;
  return s;
}

export const saveSettings = (s: Settings): void => platform.save('settings', s);
