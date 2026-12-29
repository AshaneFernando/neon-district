import { Vector3, type Scene } from 'three';
import { CITY, type DriveInput, type Parking } from '@calder/shared';
import type { Physics } from '../physics/physics.ts';
import { VehicleBody } from '../physics/vehicleBody.ts';
import { VehicleModel } from './model.ts';

export interface Vehicle { body: VehicleBody; model: VehicleModel }

/** Every car in the city: its physics, its model, and finding one to get into. */
export class Fleet {
  readonly vehicles: Vehicle[];

  constructor(scene: Scene, physics: Physics, parking: Parking[]) {
    this.vehicles = parking.map((p) => {
      const body = new VehicleBody(physics, p.kind, p, p.yaw);
      const model = new VehicleModel(body, p.tint);
      scene.add(model.root);
      return { body, model };
    });
  }

  tick(driven: Vehicle | null, input: DriveInput): void {
    for (const v of this.vehicles) v.body.tick(v === driven ? input : null);
  }

  /** Call after the physics step. Returns true when the driven car went into the harbour. */
  afterStep(driven: Vehicle | null): boolean {
    let sunk = false;
    for (const v of this.vehicles) {
      v.body.capture();
      if (v.body.position.y < CITY.waterLevel + 0.4) {
        sunk ||= v === driven;
        v.body.returnHome();
      }
    }
    return sunk;
  }

  render(alpha: number, driven: Vehicle | null, lamps: number, camera: Vector3, distance: number): void {
    for (const v of this.vehicles) {
      v.model.root.visible = v === driven || v.body.position.distanceTo(camera) < distance;
      if (v.model.root.visible) v.model.update(alpha, v === driven ? lamps : 0);
    }
  }

  /** The closest car whose side is within reach of a person at this point. */
  nearest(at: { x: number; y: number; z: number }): Vehicle | null {
    let found: Vehicle | null = null, best = 1.5;
    for (const v of this.vehicles) {
      const p = v.body.position;
      if (Math.abs(p.x - at.x) > 6 || Math.abs(p.z - at.z) > 6 || Math.abs(p.y - at.y) > 2) continue;
      const local = new Vector3(at.x, p.y, at.z).sub(p).applyQuaternion(v.body.rotation.clone().invert());
      const gap = Math.hypot(Math.max(0, Math.abs(local.x) - v.body.spec.width / 2), Math.max(0, Math.abs(local.z) - v.body.spec.length / 2));
      if (gap < best) {
        best = gap;
        found = v;
      }
    }
    return found;
  }
}
