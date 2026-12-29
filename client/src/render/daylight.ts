import { Color, Vector3 } from 'three';

/** One in-game day in real seconds. */
export const DAY_SECONDS = 24 * 60;

export interface Daylight {
  /** Toward whichever of the sun or moon is lighting the city. */
  lightDirection: Vector3;
  lightColor: Color;
  lightIntensity: number;
  sunDirection: Vector3;
  /** Share of each sky image. They add up to 1. */
  day: number; dusk: number; night: number;
  fog: Color;
  ambient: number;
  /** Street lamps, windows and headlights, 0 to 1. */
  lamps: number;
}

const smooth = (a: number, b: number, v: number): number => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const NOON = new Color(0xfff2dc), LOW_SUN = new Color(0xff9a52), MOON = new Color(0x9db8e8);
const FOG_DAY = new Color(0xb3c7d6), FOG_DUSK = new Color(0x6a5a68), FOG_NIGHT = new Color(0x0b1019);

const blend = (...parts: [Color, number][]): Color => parts.reduce((sum, [c, k]) => sum.add(c.clone().multiplyScalar(k)), new Color(0, 0, 0));

/** Everything about the light at a given hour, 0 to 24. Sunrise is at 6 and sunset at 18. */
export function daylightAt(hours: number): Daylight {
  const a = ((hours - 6) / 12) * Math.PI;
  const sunDirection = new Vector3(Math.cos(a), Math.sin(a) * 0.95, 0.42).normalize();
  const e = sunDirection.y;
  const day = smooth(0.05, 0.36, e);
  const night = 1 - smooth(-0.26, 0.0, e);
  const dusk = Math.max(0, 1 - day - night);
  const sunStrength = 3.4 * smooth(-0.01, 0.22, e);
  const moonStrength = 0.42 * smooth(0.08, 0.3, -e);
  const useSun = e > -0.045;
  return {
    sunDirection,
    // Both lights are fully faded where they swap, so shadows never jump.
    lightDirection: useSun ? sunDirection.clone() : new Vector3(-sunDirection.x, -sunDirection.y, 0.5).normalize(),
    lightColor: useSun ? LOW_SUN.clone().lerp(NOON, smooth(0.05, 0.5, e)) : MOON.clone(),
    lightIntensity: useSun ? sunStrength : moonStrength,
    day, dusk, night,
    fog: blend([FOG_DAY, day], [FOG_DUSK, dusk], [FOG_NIGHT, night]),
    ambient: 0.8 * day + 1.0 * dusk + 1.3 * night,
    lamps: 1 - smooth(0.02, 0.2, e),
  };
}
