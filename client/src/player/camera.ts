import { Vector3, type PerspectiveCamera } from 'three';
import { EYE, wrapAngle } from '@calder/shared';
import type { CharacterBody, Physics } from '../physics/physics.ts';
import type { VehicleBody } from '../physics/vehicleBody.ts';

const DISTANCE = 3.6;
const AIM_DISTANCE = 2.1;
// Shots start at this same point, so the crosshair never lies.
const { height: HEIGHT, shoulder: SHOULDER } = EYE;
const RADIUS = 0.2;
const PITCH_MIN = -1.2;
const PITCH_MAX = 1.1;

/** Third-person camera that orbits the player and never passes through walls. */
export class FollowCamera {
  yaw: number;
  /** Positive looks up. */
  pitch = -0.15;
  private distance = DISTANCE;
  private reach = DISTANCE;
  /** Upward kick from firing that is still to come back down. */
  private kicked = 0;
  private height: number | null = null;
  private sinceLook = 0;
  private readonly pivot = new Vector3();
  private readonly back = new Vector3();
  private readonly right = new Vector3();

  constructor(private readonly camera: PerspectiveCamera, private readonly physics: Physics, yaw: number) {
    this.yaw = yaw;
    camera.rotation.order = 'YXZ';
  }

  look(dx: number, dy: number): void {
    this.yaw -= dx;
    this.pitch = Math.min(PITCH_MAX, Math.max(PITCH_MIN, this.pitch - dy));
    this.sinceLook = 0;
  }

  /** Recoil. Most of it comes back down by itself, the rest is for the player to control. */
  kick(amount: number): void {
    this.pitch = Math.min(PITCH_MAX, this.pitch + amount);
    this.yaw += (Math.random() - 0.5) * amount * 0.7;
    this.kicked += amount * 0.65;
  }

  /** Chase view. It swings back behind the car once the player stops looking around. */
  updateVehicle(target: Vector3, car: VehicleBody, dt: number): void {
    this.sinceLook += dt;
    if (this.sinceLook > 1.2 && Math.abs(car.speed) > 2) {
      const behind = car.yaw + (car.speed < -2 ? 0 : Math.PI);
      const k = 1 - Math.exp(-3.2 * dt);
      this.yaw += wrapAngle(behind - this.yaw) * k;
      this.pitch += (-0.16 - this.pitch) * k;
    }
    const reach = car.spec.length * 0.85 + 2.2 + Math.min(1.6, Math.abs(car.speed) * 0.035);
    this.pivot.set(target.x, target.y + car.spec.height * 0.5 + 0.35, target.z);
    this.place(reach, car.body, dt);
    this.height = null;
  }

  update(target: Vector3, player: CharacterBody, aiming: boolean, dt: number): void {
    const back = this.kicked * (1 - Math.exp(-7 * dt));
    this.kicked -= back;
    this.pitch = Math.max(PITCH_MIN, this.pitch - back);
    // Follow height with a short lag so stairs do not shake the view.
    if (this.height === null || Math.abs(target.y - this.height) > 3) this.height = target.y;
    this.height += (target.y - this.height) * (1 - Math.exp(-18 * dt));

    this.right.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    this.pivot.set(target.x, this.height + HEIGHT, target.z);
    const side = this.physics.sweep(this.pivot, this.right, SHOULDER, RADIUS, player.body);
    this.pivot.addScaledVector(this.right, side);

    this.reach += ((aiming ? AIM_DISTANCE : DISTANCE) - this.reach) * (1 - Math.exp(-14 * dt));
    this.place(this.reach, player.body, dt);
  }

  private place(reach: number, ignore: CharacterBody['body'], dt: number): void {
    const cp = Math.cos(this.pitch);
    this.back.set(Math.sin(this.yaw) * cp, -Math.sin(this.pitch), Math.cos(this.yaw) * cp);
    const free = this.physics.sweep(this.pivot, this.back, reach, RADIUS, ignore);
    // Move in at once when blocked, and ease back out.
    this.distance = free < this.distance ? free : this.distance + (free - this.distance) * (1 - Math.exp(-6 * dt));

    this.camera.position.copy(this.pivot).addScaledVector(this.back, Math.max(0.3, this.distance));
    this.camera.rotation.set(this.pitch, this.yaw, 0);
  }

  /** True when the camera is so close that the character would fill the screen. */
  get insidePlayer(): boolean {
    return this.distance < 0.75;
  }
}
