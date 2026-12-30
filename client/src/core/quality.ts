export type PresetName = 'low' | 'medium' | 'high';

export interface Preset {
  name: PresetName;
  targetFps: number;
  /** Cap on device pixel ratio before render scale is applied. */
  maxPixelRatio: number;
  minScale: number;
  /** Render scale to begin with. It only rises above this on devices with plenty of speed to spare. */
  startScale: number;
  maxScale: number;
  cascades: number;
  shadowMapSize: number;
  shadowDistance: number;
  viewDistance: number;
  /** Cars closer than this are drawn with every part. */
  carDetail: number;
  bloom: boolean;
  antialias: boolean;
  ambientOcclusion: boolean;
  anisotropy: number;
  /** Street lamps near the player that cast real light. */
  lampLights: number;
}

export const PRESETS: Record<PresetName, Preset> = {
  low: { name: 'low', targetFps: 30, maxPixelRatio: 1.5, minScale: 0.6, startScale: 0.75, maxScale: 1, cascades: 1, shadowMapSize: 1024, shadowDistance: 35, viewDistance: 250, carDetail: 9, bloom: false, antialias: false, ambientOcclusion: false, anisotropy: 2, lampLights: 0 },
  medium: { name: 'medium', targetFps: 60, maxPixelRatio: 1, minScale: 0.7, startScale: 1, maxScale: 1, cascades: 3, shadowMapSize: 1024, shadowDistance: 120, viewDistance: 500, carDetail: 22, bloom: true, antialias: true, ambientOcclusion: false, anisotropy: 4, lampLights: 4 },
  high: { name: 'high', targetFps: 60, maxPixelRatio: 1.5, minScale: 0.7, startScale: 1, maxScale: 1, cascades: 4, shadowMapSize: 2048, shadowDistance: 200, viewDistance: 900, carDetail: 28, bloom: true, antialias: true, ambientOcclusion: true, anisotropy: 8, lampLights: 6 },
};

export interface DeviceHints {
  touch: boolean;
  cores: number;
  /** Not reported by Safari or Firefox. */
  memoryGb: number | undefined;
  gpu: string;
}

export function readDeviceHints(gl: WebGL2RenderingContext, touch: boolean): DeviceHints {
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  return {
    touch,
    cores: navigator.hardwareConcurrency || 4,
    memoryGb: (navigator as Navigator & { deviceMemory?: number }).deviceMemory,
    gpu: String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? ''),
  };
}

/** First guess only. AdaptiveQuality corrects it from real frame times. */
export function pickPreset(d: DeviceHints): PresetName {
  if (d.touch) return 'low';
  if (/swiftshader|llvmpipe|software|basic render/i.test(d.gpu)) return 'low';
  if (d.cores <= 2 || (d.memoryGb !== undefined && d.memoryGb <= 2)) return 'low';
  if (/nvidia|geforce|rtx|radeon rx|radeon pro|arc\(tm\) [ab]\d|apple m\d/i.test(d.gpu) && d.cores >= 8) return 'high';
  return 'medium';
}

export type QualityChange = { scale: number } | { preset: PresetName } | null;

const WINDOW_MS = 1000;
const BELOW: Record<PresetName, PresetName | null> = { high: 'medium', medium: 'low', low: null };

/**
 * Lowers render scale when frames run slow, then drops a preset if that is not enough.
 * It never raises the preset: switching back and forth looks worse than staying one step low.
 */
export class AdaptiveQuality {
  scale: number;
  private frames: number[] = [];
  private elapsed = 0;
  private slow = 0;
  private good = 0;
  private raiseAfter = 8;
  private slowestTarget = 0;

  constructor(private preset: Preset, private canChangePreset: boolean) {
    this.scale = preset.startScale;
  }

  setPreset(preset: Preset): void {
    this.preset = preset;
    this.scale = preset.startScale;
    this.reset();
    this.raiseAfter = 8;
  }

  setCanChangePreset(value: boolean): void {
    this.canChangePreset = value;
  }

  /** @param fps Highest frame rate the player allows, or 0 for no limit. */
  limit(fps: number): void {
    this.slowestTarget = fps ? 1000 / fps : 0;
    this.reset();
  }

  /** Call after pauses or loading, so those frames are not judged. */
  reset(): void {
    this.frames = [];
    this.elapsed = this.slow = this.good = 0;
  }

  sample(frameMs: number): QualityChange {
    // A gap this long is a tab switch or a debugger, not rendering speed.
    if (frameMs > 500) {
      this.reset();
      return null;
    }
    this.frames.push(frameMs);
    this.elapsed += frameMs;
    if (this.elapsed < WINDOW_MS) return null;

    const sorted = this.frames.sort((a, b) => a - b);
    const typical = sorted[Math.floor(sorted.length * 0.6)]!;
    this.frames = [];
    this.elapsed = 0;

    const budget = Math.max(1000 / this.preset.targetFps, this.slowestTarget);
    if (typical > budget * 1.15) {
      this.good = 0;
      if (++this.slow < 2) return null;
      this.slow = 0;
      if (this.scale > this.preset.minScale + 0.01) {
        this.scale = Math.max(this.preset.minScale, this.scale - 0.1);
        // Each drop makes the next raise slower, so the scale settles.
        this.raiseAfter = Math.min(120, this.raiseAfter * 2);
        return { scale: this.scale };
      }
      const lower = BELOW[this.preset.name];
      return this.canChangePreset && lower ? { preset: lower } : null;
    }
    this.slow = 0;
    const top = typical < budget * 0.6 ? this.preset.maxScale : this.preset.startScale;
    if (++this.good >= this.raiseAfter && this.scale < top - 0.01) {
      this.good = 0;
      this.scale = Math.min(top, this.scale + 0.05);
      return { scale: this.scale };
    }
    return null;
  }
}
