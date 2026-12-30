import { cleanName, type VoiceChannel } from '@calder/shared';
import { platform } from './platform.ts';
import type { PresetName } from './quality.ts';

/** Raised when the terms change enough that players must be asked again. 2 added voice. */
export const TERMS = 2;

export interface Settings {
  quality: 'auto' | PresetName;
  /** Last preset that auto mode settled on for this device. */
  autoPreset: PresetName | null;
  sensitivity: number;
  invertY: boolean;
  volume: number;
  showStats: boolean;
  /** How busy the streets are when this device hosts or plays alone. */
  traffic: 'full' | 'light' | 'off';
  /** Streets, weather and passing cars, compared with everything else. */
  cityVolume: number;
  /** How fast a gamepad's stick turns the view. */
  padSpeed: number;
  /** On touch screens: pedals under the right thumb, or everything with the left. */
  pedals: boolean;
  leftHanded: boolean;
  /** Size of the on-screen buttons, 1 being normal. */
  buttonSize: number;
  /** Help with aiming for thumbs and gamepads. */
  aimHelp: boolean;
  vibrate: boolean;
  /** Draws half as often, which keeps phones cooler. */
  saveBattery: boolean;
  name: string;
  /** Text and voice chat stay off until the player has answered the age and terms screen. */
  chat: 'ask' | 'on' | 'off' | 'child';
  /** Version of the terms this player last agreed to. */
  terms: number;
  /** Hold a key to talk, or leave the microphone open. */
  voiceMode: 'push' | 'open';
  voiceChannel: VoiceChannel;
  voiceVolume: number;
  /** Whether nearby voices come from the direction of the speaker. */
  voiceAround: boolean;
  /** Preferred microphone, or empty for the usual one. */
  micId: string;
  /** How well this device could host, from the hosting test, or null when never tested. */
  hostScore: number | null;
}

const DEFAULTS: Settings = { quality: 'auto', autoPreset: null, sensitivity: 1, invertY: false, volume: 0.7, showStats: false, traffic: 'full', cityVolume: 0.7, padSpeed: 1, pedals: true, leftHanded: false, buttonSize: 1, aimHelp: true, vibrate: true, saveBattery: false, name: '', chat: 'ask', terms: 0, voiceMode: 'push', voiceChannel: 'near', voiceVolume: 1, voiceAround: true, micId: '', hostScore: null };

export function loadSettings(): Settings {
  const s = platform.load('settings', DEFAULTS);
  if (!['auto', 'low', 'medium', 'high'].includes(s.quality)) s.quality = 'auto';
  if (!['low', 'medium', 'high'].includes(s.autoPreset ?? '')) s.autoPreset = null;
  if (!(s.sensitivity >= 0.2 && s.sensitivity <= 3)) s.sensitivity = 1;
  if (!(s.volume >= 0 && s.volume <= 1)) s.volume = DEFAULTS.volume;
  if (!['full', 'light', 'off'].includes(s.traffic)) s.traffic = 'full';
  if (!(s.cityVolume >= 0 && s.cityVolume <= 1)) s.cityVolume = DEFAULTS.cityVolume;
  if (!(s.padSpeed >= 0.2 && s.padSpeed <= 3)) s.padSpeed = 1;
  if (!(s.buttonSize >= 0.7 && s.buttonSize <= 1.4)) s.buttonSize = 1;
  if (!['ask', 'on', 'off', 'child'].includes(s.chat)) s.chat = 'ask';
  if (s.voiceMode !== 'open') s.voiceMode = 'push';
  if (s.voiceChannel !== 'room') s.voiceChannel = 'near';
  if (!(s.voiceVolume >= 0 && s.voiceVolume <= 2)) s.voiceVolume = DEFAULTS.voiceVolume;
  if (typeof s.micId !== 'string') s.micId = '';
  if (!(s.terms >= 0)) s.terms = 0;
  s.name = s.name ? cleanName(s.name) : '';
  if (!(s.hostScore! >= 0 && s.hostScore! <= 100)) s.hostScore = null;
  return s;
}

export const saveSettings = (s: Settings): void => platform.save('settings', s);
