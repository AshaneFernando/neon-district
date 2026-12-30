import type { Scene, Vector3 } from 'three';
import type { City } from '@calder/shared';
import type { VehicleBody } from '../physics/vehicleBody.ts';
import { VehicleModel } from './model.ts';

export interface Vehicle { body: VehicleBody; model: VehicleModel }

/** Draws every car. The world decides where they are. */
export class Fleet {
  readonly vehicles: Vehicle[];

  constructor(scene: Scene, cars: VehicleBody[], city: City) {
    this.vehicles = cars.map((body, i) => {
      const model = new VehicleModel(body, city.parking[i]!.tint);
      scene.add(model.root);
      return { body, model };
    });
  }

  /** @param driven Cars with someone in them, which have their lights on at night. */
  render(alpha: number, driven: Set<number>, mine: number, lamps: number, camera: Vector3, distance: number): void {
    this.vehicles.forEach((v, i) => {
      v.model.root.visible = i === mine || v.body.position.distanceTo(camera) < distance;
      if (v.model.root.visible) v.model.update(alpha, driven.has(i) ? lamps : 0);
    });
  }
}
