import { Vector3, type PerspectiveCamera } from 'three';
import type { CharacterBody, Physics } from '../physics/physics.ts';

const DISTANCE = 3.6;
const HEIGHT = 1.55;
const SHOULDER = 0.42;
const RADIUS = 0.2;
const PITCH_MIN = -1.2;
const PITCH_MAX = 1.1;

/** Third-person camera that orbits the player and never passes through walls. */
export class FollowCamera {
  yaw: number;
  /** Positive looks up. */
  pitch = -0.15;
  private distance = DISTANCE;
  private height: number | null = null;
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
  }

  update(target: Vector3, player: CharacterBody, dt: number): void {
    // Follow height with a short lag so stairs do not shake the view.
    if (this.height === null || Math.abs(target.y - this.height) > 3) this.height = target.y;
    this.height += (target.y - this.height) * (1 - Math.exp(-18 * dt));

    const cp = Math.cos(this.pitch);
    this.back.set(Math.sin(this.yaw) * cp, -Math.sin(this.pitch), Math.cos(this.yaw) * cp);
    this.right.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    this.pivot.set(target.x, this.height + HEIGHT, target.z);
    const side = this.physics.sweep(this.pivot, this.right, SHOULDER, RADIUS, player.body);
    this.pivot.addScaledVector(this.right, side);

    const free = this.physics.sweep(this.pivot, this.back, DISTANCE, RADIUS, player.body);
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
