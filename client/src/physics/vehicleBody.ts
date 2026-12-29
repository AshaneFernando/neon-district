import RAPIER from '@dimforge/rapier3d-compat';
import { Quaternion, Vector3 } from 'three';
import { dragForce, driveForce, steerLimit, TICK_DT, VEHICLES, type DriveInput, type VehicleKind, type VehicleSpec } from '@calder/shared';
import type { Physics, Vec3 } from './physics.ts';

/** Body centre height above the ground at rest. */
export const RIDE_HEIGHT = 0.62;
const TRAVEL = 0.28;
/** Suspension bounces per second. */
const BOUNCE = 1.9;
const DAMPING = 0.55;
const GRAVITY = 9.81;
const REVERSE_SPEED = 11;

export interface Wheel { x: number; z: number; front: boolean; grounded: boolean; /** Centre height relative to the body. */ y: number; spin: number; slip: number }

/** Arcade car: four spring rays carry a rigid body, and grip is applied directly at each wheel. */
export class VehicleBody {
  readonly spec: VehicleSpec;
  readonly body: RAPIER.RigidBody;
  readonly wheels: Wheel[];
  readonly position = new Vector3();
  readonly rotation = new Quaternion();
  readonly previousPosition = new Vector3();
  readonly previousRotation = new Quaternion();
  /** Signed speed along the car's nose, in m/s. */
  speed = 0;
  steer = 0;
  braking = false;
  /** Sudden speed change this tick, for crash sounds. */
  impact = 0;
  private upsideDown = 0;
  private readonly lastVelocity = new Vector3();
  private readonly ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });

  constructor(private readonly physics: Physics, readonly kind: VehicleKind, private readonly home: Vec3, private readonly homeYaw: number) {
    const s = (this.spec = VEHICLES[kind]);
    this.body = physics.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(home.x, home.y + RIDE_HEIGHT + 0.05, home.z).setRotation({ x: 0, y: Math.sin(homeYaw / 2), z: 0, w: Math.cos(homeYaw / 2) })
      .setLinearDamping(0.02).setAngularDamping(0.9).setCcdEnabled(true));
    const { mass: m, length: l, width: w } = s;
    // Mass sits below the middle of the body so cars corner without rolling over.
    this.body.setAdditionalMassProperties(m, { x: 0, y: -0.22, z: 0 }, { x: (m * (l * l + 1)) / 12, y: (m * (l * l + w * w)) / 12, z: (m * (w * w + 1.4)) / 12 }, { x: 0, y: 0, z: 0, w: 1 }, true);
    const lower = RAPIER.ColliderDesc.roundCuboid(w / 2 - 0.1, 0.18, l / 2 - 0.1, 0.1).setDensity(0).setFriction(0.25).setRestitution(0.1);
    const top = s.height - RIDE_HEIGHT;
    const cabin = RAPIER.ColliderDesc.cuboid(w / 2 - 0.16, (top - 0.28) / 2, l * (kind === 'van' ? 0.42 : 0.24)).setTranslation(0, 0.28 + (top - 0.28) / 2, kind === 'van' ? -0.2 : -0.25).setDensity(0).setFriction(0.25);
    physics.world.createCollider(lower, this.body);
    physics.world.createCollider(cabin, this.body);
    this.wheels = [[1, 1], [-1, 1], [1, -1], [-1, -1]].map(([sx, sz]) => ({ x: (sx! * s.track) / 2, z: (sz! * s.wheelBase) / 2, front: sz! > 0, grounded: false, y: s.wheelRadius - RIDE_HEIGHT, spin: 0, slip: 0 }));
    this.capture();
    this.previousPosition.copy(this.position);
    this.previousRotation.copy(this.rotation);
  }

  /** Pass null when nobody is driving. */
  tick(input: DriveInput | null): void {
    this.previousPosition.copy(this.position);
    this.previousRotation.copy(this.rotation);
    this.impact = 0;
    if (!input && this.body.isSleeping()) {
      if (new Vector3(0, 1, 0).applyQuaternion(this.rotation).y < 0.35) this.setUpright();
      return;
    }
    const { spec: s, body } = this;
    const wake = input !== null;
    const up = new Vector3(0, 1, 0).applyQuaternion(this.rotation);
    const nose = new Vector3(0, 0, 1).applyQuaternion(this.rotation);
    const velocity = new Vector3().copy(body.linvel() as Vector3);
    this.speed = velocity.dot(nose);

    const throttle = input?.throttle ?? 0;
    // Pushing against the direction of travel brakes first, then reverses.
    this.braking = throttle * this.speed < 0 && Math.abs(this.speed) > 0.8;
    const wanted = (input ? -input.steer : 0) * steerLimit(s, this.speed);
    this.steer += Math.max(-3.2 * TICK_DT, Math.min(3.2 * TICK_DT, wanted - this.steer));

    let push = 0;
    if (!this.braking) push = throttle >= 0 ? driveForce(s, throttle, this.speed) : this.speed > -REVERSE_SPEED ? driveForce(s, throttle, this.speed) * 0.7 : 0;
    let brake = this.braking ? s.brake * Math.abs(throttle) : 0;
    if (!input) brake = s.brake * 0.5;
    else if (throttle === 0) brake = s.mass * 0.7;
    const handbrake = input?.handbrake ?? false;

    const com = new Vector3().copy(body.worldCom() as Vector3);
    const spin = new Vector3().copy(body.angvel() as Vector3);
    const share = s.mass / 4;
    const stiffness = share * (2 * Math.PI * BOUNCE) ** 2;
    const damping = 2 * DAMPING * share * 2 * Math.PI * BOUNCE;
    const sag = (share * GRAVITY) / stiffness;
    const rest = TRAVEL + sag + s.wheelRadius;
    let grounded = 0;

    for (const wheel of this.wheels) {
      const from = new Vector3(wheel.x, s.wheelRadius + TRAVEL - RIDE_HEIGHT, wheel.z).applyQuaternion(this.rotation).add(this.position);
      this.ray.origin = from;
      this.ray.dir = { x: -up.x, y: -up.y, z: -up.z };
      const hit = this.physics.world.castRayAndGetNormal(this.ray, rest, true, RAPIER.QueryFilterFlags.EXCLUDE_KINEMATIC, undefined, undefined, body);
      wheel.grounded = hit !== null;
      const distance = hit ? hit.timeOfImpact : rest;
      wheel.y = s.wheelRadius + TRAVEL - RIDE_HEIGHT - (distance - s.wheelRadius);
      wheel.slip = 0;
      if (!hit) {
        wheel.spin += (this.speed / s.wheelRadius) * TICK_DT;
        continue;
      }
      grounded++;
      const contact = from.clone().addScaledVector(up, -distance);
      const arm = contact.clone().sub(com);
      const v = spin.clone().cross(arm).add(velocity);
      const load = Math.min(stiffness * 0.35, Math.max(0, stiffness * (rest - distance) - damping * v.dot(up)));
      const normal = new Vector3().copy(hit.normal as Vector3);

      const forward = nose.clone();
      if (wheel.front) forward.applyAxisAngle(up, this.steer);
      forward.addScaledVector(normal, -forward.dot(normal)).normalize();
      const side = normal.clone().cross(forward);
      const vf = v.dot(forward), vs = v.dot(side);

      const locked = handbrake && !wheel.front;
      const limit = s.grip * (locked ? s.drift : 1) * load * TICK_DT;
      let along = (push / 4) * TICK_DT;
      const stopping = (locked ? s.brake * 0.5 : brake) / 4;
      if (stopping > 0) along -= Math.sign(vf) * Math.min(Math.abs(vf) * share, stopping * TICK_DT);
      let across = -vs * share * 0.85;
      // Tyres share one grip budget between turning and driving.
      const total = Math.hypot(along, across);
      if (total > limit && total > 0) {
        wheel.slip = Math.min(1, (total - limit) / (share * 1.5));
        along *= limit / total;
        across *= limit / total;
      }
      // Pushing near the centre of mass, not at the road, keeps body roll gentle.
      const at = contact.clone().addScaledVector(up, 0.75 * -arm.dot(up));
      const impulse = forward.multiplyScalar(along).addScaledVector(side, across);
      body.applyImpulseAtPoint(impulse, at, wake);
      body.applyImpulseAtPoint(up.clone().multiplyScalar(load * TICK_DT), contact, wake);
      wheel.spin += ((locked && Math.abs(vf) > 0.5 ? 0 : vf) / s.wheelRadius) * TICK_DT;
    }

    if (input) {
      body.applyImpulse(nose.clone().multiplyScalar(dragForce(s, this.speed) * TICK_DT), true);
      // A little help in the air to land on the wheels.
      if (grounded === 0) {
        const level = new Vector3(up.z, 0, -up.x).multiplyScalar(-s.mass * 2.2 * TICK_DT);
        body.applyTorqueImpulse(level, true);
      }
    }
    this.upsideDown = up.y < 0.35 && velocity.length() < 2 ? this.upsideDown + TICK_DT : 0;
    if (this.upsideDown > 1.5) this.setUpright();
  }

  /** Call after the physics step. */
  capture(): void {
    if (this.body.isSleeping()) return;
    this.position.copy(this.body.translation() as Vector3);
    this.rotation.copy(this.body.rotation() as Quaternion);
    const v = new Vector3().copy(this.body.linvel() as Vector3);
    this.impact = v.distanceTo(this.lastVelocity);
    this.lastVelocity.copy(v);
  }

  get yaw(): number {
    const f = new Vector3(0, 0, 1).applyQuaternion(this.rotation);
    return Math.atan2(f.x, f.z);
  }

  /** Total sideways or wheelspin slip, 0 to 1. */
  get slip(): number {
    return Math.max(...this.wheels.map((w) => w.slip));
  }

  /** Turns a local point, measured from the ground under the car, into world space. */
  toWorld(x: number, y: number, z: number): Vector3 {
    return new Vector3(x, y - RIDE_HEIGHT, z).applyQuaternion(this.rotation).add(this.position);
  }

  returnHome(): void {
    this.place({ x: this.home.x, y: this.home.y + RIDE_HEIGHT + 0.05, z: this.home.z }, this.homeYaw);
  }

  private setUpright(): void {
    this.upsideDown = 0;
    this.place({ x: this.position.x, y: this.position.y + 0.9, z: this.position.z }, this.yaw);
  }

  /** Moves the car and stops it. Never set the physics body directly: the springs use positions cached here. */
  place(at: Vec3, yaw: number): void {
    this.body.setTranslation(at, true);
    this.body.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.lastVelocity.set(0, 0, 0);
    this.capture();
    this.previousPosition.copy(this.position);
    this.previousRotation.copy(this.rotation);
  }
}
