import type { VehicleKind } from './city.ts';

export interface VehicleSpec {
  name: string;
  mass: number;
  /** Overall size in metres. */
  length: number; width: number; height: number;
  wheelRadius: number; wheelBase: number; track: number;
  /** Peak push in newtons, and the power that limits it at speed. */
  force: number; power: number; topSpeed: number;
  brake: number;
  grip: number;
  /** Rear grip kept while the handbrake is on. Lower slides more. */
  drift: number;
  steer: number;
  /** Driver's seat, from the middle of the car at ground level. */
  seat: { x: number; y: number; z: number };
}

/** Cars are left-hand drive and face +Z, so the driver sits at +X. */
export const VEHICLES: Record<VehicleKind, VehicleSpec> = {
  hatchback: { name: 'Pinto Hatch', mass: 1100, length: 3.9, width: 1.72, height: 1.46, wheelRadius: 0.31, wheelBase: 2.5, track: 1.48, force: 7600, power: 110_000, topSpeed: 40, brake: 13_000, grip: 1.35, drift: 0.5, steer: 0.62, seat: { x: 0.36, y: -0.16, z: -0.05 } },
  coupe: { name: 'Vesper GT', mass: 1280, length: 4.4, width: 1.86, height: 1.24, wheelRadius: 0.34, wheelBase: 2.62, track: 1.6, force: 13_500, power: 260_000, topSpeed: 56, brake: 18_000, grip: 1.65, drift: 0.42, steer: 0.56, seat: { x: 0.38, y: -0.4, z: -0.25 } },
  van: { name: 'Hauler 300', mass: 2100, length: 5.1, width: 1.94, height: 2.15, wheelRadius: 0.35, wheelBase: 3.0, track: 1.68, force: 10_500, power: 130_000, topSpeed: 33, brake: 21_000, grip: 1.15, drift: 0.6, steer: 0.6, seat: { x: 0.44, y: 0.32, z: 1.0 } },
};

export interface DriveInput { throttle: number; steer: number; handbrake: boolean }

/** Steering lock shrinks with speed, which keeps fast driving stable on a keyboard. */
export const steerLimit = (spec: VehicleSpec, speed: number): number => spec.steer / (1 + (Math.abs(speed) / 11) ** 1.35);

/** Forward push in newtons for a throttle from 0 to 1. Air drag balances it at top speed. */
export function driveForce(spec: VehicleSpec, throttle: number, speed: number): number {
  const v = Math.max(1, Math.abs(speed));
  return throttle * Math.min(spec.force, spec.power / v);
}

export const dragForce = (spec: VehicleSpec, speed: number): number => {
  const atTop = Math.min(spec.force, spec.power / spec.topSpeed);
  return -Math.sign(speed) * atTop * (speed / spec.topSpeed) ** 2;
};

/** Cars kept in reserve for traffic and races, after the parked ones. Everyone must agree on this list. */
export const SPARE_CARS: readonly { kind: VehicleKind; tint: number }[] = Array.from({ length: 20 }, (_, i) => ({
  kind: (['hatchback', 'coupe', 'hatchback', 'van', 'coupe'] as const)[i % 5]!, tint: [0xc8452e, 0x2f6f8f, 0xe8e4da, 0x2b2f33, 0xd8a531, 0x4d7a57, 0x8a8f94][(i * 3) % 7]!,
}));
