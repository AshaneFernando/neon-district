import { describe, expect, test } from 'vitest';
import { AdaptiveQuality, pickPreset, PRESETS, type QualityChange } from '../src/core/quality.ts';

const desktop = { touch: false, cores: 12, memoryGb: 8, gpu: 'ANGLE (NVIDIA GeForce RTX 3060)' };

describe('pickPreset', () => {
  test('guesses from the device', () => {
    expect(pickPreset(desktop)).toBe('high');
    expect(pickPreset({ ...desktop, gpu: 'Intel(R) Iris(R) Xe Graphics' })).toBe('medium');
    expect(pickPreset({ ...desktop, memoryGb: undefined, gpu: '' })).toBe('medium');
    expect(pickPreset({ ...desktop, touch: true })).toBe('low');
    expect(pickPreset({ ...desktop, gpu: 'Google SwiftShader' })).toBe('low');
    expect(pickPreset({ ...desktop, cores: 2 })).toBe('low');
  });
});

describe('AdaptiveQuality', () => {
  const feed = (q: AdaptiveQuality, ms: number, seconds: number) => {
    const out: NonNullable<QualityChange>[] = [];
    for (let t = 0; t < seconds * 1000; t += ms) { const c = q.sample(ms); if (c) out.push(c); }
    return out;
  };
  test('leaves a smooth game alone', () => {
    expect(feed(new AdaptiveQuality(PRESETS.high, true), 16.7, 60)).toEqual([]);
  });
  test('lowers scale to the minimum, then the preset', () => {
    const changes = feed(new AdaptiveQuality(PRESETS.high, true), 30, 12);
    expect(changes[0]).toEqual({ scale: 0.9 });
    expect(changes.at(-1)).toEqual({ preset: 'medium' });
  });
  test('keeps a preset the player chose', () => {
    const changes = feed(new AdaptiveQuality(PRESETS.high, false), 30, 20);
    expect(changes.every((c) => 'scale' in c)).toBe(true);
  });
  test('30 fps is fine on low', () => {
    expect(feed(new AdaptiveQuality(PRESETS.low, true), 33.3, 30)).toEqual([]);
  });
  test('low starts below full sharpness and only rises with speed to spare', () => {
    const steady = new AdaptiveQuality(PRESETS.low, true), fast = new AdaptiveQuality(PRESETS.low, true);
    feed(steady, 25, 60);
    feed(fast, 16.7, 60);
    expect(steady.scale).toBeCloseTo(PRESETS.low.startScale);
    expect(fast.scale).toBeCloseTo(1);
  });
  test('a frame limit chosen by the player is not mistaken for a slow device', () => {
    const q = new AdaptiveQuality(PRESETS.high, true);
    q.limit(30);
    expect(feed(q, 33.3, 30)).toEqual([]);
    q.limit(0);
    expect(feed(q, 33.3, 5).length).toBeGreaterThan(0);
  });
  test('ignores one stutter and long gaps', () => {
    const q = new AdaptiveQuality(PRESETS.medium, true);
    feed(q, 16.7, 3);
    expect(q.sample(300)).toBeNull();
    expect(q.sample(5000)).toBeNull();
    expect(feed(q, 16.7, 5)).toEqual([]);
  });
  test('raises scale again once frames recover', () => {
    const q = new AdaptiveQuality(PRESETS.medium, true);
    feed(q, 30, 2.5);
    expect(q.scale).toBeCloseTo(0.9);
    feed(q, 16.7, 60);
    expect(q.scale).toBeCloseTo(1);
  });
});
