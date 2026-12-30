import RAPIER from '@dimforge/rapier3d-compat';
import { Quaternion, Vector3 } from 'three';
import { dragForce, driveForce, steerLimit, TICK_DT, VEHICLES, type CarState, type DriveInput, type VehicleKind, type VehicleSpec } from '@calder/shared';
import type { Physics, Vec3 } from './physics.ts';

/** Body centre height above the ground at rest. */
export const RIDE_HEIGHT = 0.62;
const TRAVEL = 0.28;
/** Suspension bounces per second. */
const BOUNCE = 1.9;
const DAMPING = 0.55;
const GRAVITY = 9.81;
const REVERSE_SPEED = 11;
export const LIMPING = 0.35;
const GONE_Y = -60;
/** Anything below this is a car that is not in the world. */
export const isGone = (y: number): boolean => y < -40;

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
  /** 1 is as new. Below LIMPING the engine weakens, and at 0 it is dead. */
  health = 1;
  /** Sudden speed change this tick, for crash sounds. */
  impact = 0;
  /** True when another computer simulates this car and this one only follows. */
  remote = false;
  /** Drawn this far from the true position, fading out, so network corrections do not show as jumps. */
  readonly offset = new Vector3();
  /** Driven by the city's own traffic. */
  npc = false;
  /** Waiting out of the world until traffic needs it. */
  gone = false;
  private upsideDown = 0;
  private readonly lastVelocity = new Vector3();
  private readonly ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });

  /** @param spare Part of the traffic pool: it has no parking space of its own. */
  constructor(private readonly physics: Physics, readonly kind: VehicleKind, private readonly home: Vec3, private readonly homeYaw: number, readonly spare = false) {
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
    if (spare) this.vanish();
  }

  /** Takes the car out of the world. */
  vanish(): void {
    this.setRemote(false);
    this.place({ x: this.home.x, y: GONE_Y, z: this.home.z }, 0);
    this.body.setEnabled(false);
    this.gone = true;
    this.npc = this.braking = false;
    this.speed = this.steer = 0;
    this.health = 1;
  }

  /** Puts a spare car on the road, already rolling. */
  appear(at: Vec3, yaw: number, speed = 0): void {
    this.gone = false;
    this.health = 1;
    this.body.setEnabled(true);
    this.place({ x: at.x, y: at.y + RIDE_HEIGHT + 0.05, z: at.z }, yaw);
    this.body.setLinvel({ x: Math.sin(yaw) * speed, y: 0, z: Math.cos(yaw) * speed }, true);
    this.lastVelocity.set(Math.sin(yaw) * speed, 0, Math.cos(yaw) * speed);
    this.speed = speed;
  }

  /** Pass null when nobody is driving. */
  tick(input: DriveInput | null): void {
    this.previousPosition.copy(this.position);
    this.previousRotation.copy(this.rotation);
    this.offset.multiplyScalar(0.9);
    this.impact = 0;
    if (this.remote || this.gone) return;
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
    push *= this.health <= 0 ? 0 : this.health < LIMPING ? 0.45 : 1;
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
    if (this.remote || this.gone || this.body.isSleeping()) return;
    this.position.copy(this.body.translation() as Vector3);
    this.rotation.copy(this.body.rotation() as Quaternion);
    const v = new Vector3().copy(this.body.linvel() as Vector3);
    this.impact = v.distanceTo(this.lastVelocity);
    this.lastVelocity.copy(v);
  }

  /** Everything another computer needs to continue this car. */
  read(i: number): CarState {
    const { position: p, rotation: q } = this, v = this.body.linvel(), w = this.body.angvel();
    return { i, px: p.x, py: p.y, pz: p.z, x: q.x, y: q.y, z: q.z, w: q.w, vx: v.x, vy: v.y, vz: v.z, wx: w.x, wy: w.y, wz: w.z, steer: this.steer, braking: this.braking, awake: !this.gone && !this.body.isSleeping(), health: this.health, npc: this.npc };
  }

  /** Continues from a state sent by the host. The visible car glides there unless it is far away. */
  write(s: CarState): void {
    if (isGone(s.py)) {
      if (!this.gone) this.vanish();
      return;
    }
    if (this.gone) this.appear({ x: s.px, y: s.py, z: s.pz }, 0);
    const before = this.position.clone();
    const q = new Quaternion(s.x, s.y, s.z, s.w).normalize();
    this.body.setTranslation({ x: s.px, y: s.py, z: s.pz }, s.awake);
    this.body.setRotation(q, s.awake);
    this.body.setLinvel({ x: s.vx, y: s.vy, z: s.vz }, s.awake);
    this.body.setAngvel({ x: s.wx, y: s.wy, z: s.wz }, s.awake);
    this.steer = s.steer;
    this.health = s.health;
    this.position.set(s.px, s.py, s.pz);
    this.rotation.copy(q);
    this.lastVelocity.set(s.vx, s.vy, s.vz);
    this.previousPosition.copy(this.position);
    this.previousRotation.copy(q);
    if (!s.awake) this.body.sleep();
    this.hide(before.sub(this.position));
  }

  /** Shifts the running simulation by a measured error without stopping it. */
  nudge(move: Vector3, turn: Quaternion, velocity: Vector3, spin: Vector3): void {
    const v = new Vector3().copy(this.body.linvel() as Vector3).add(velocity), w = new Vector3().copy(this.body.angvel() as Vector3).add(spin);
    this.position.add(move);
    this.previousPosition.add(move);
    this.rotation.premultiply(turn).normalize();
    this.previousRotation.premultiply(turn).normalize();
    this.body.setTranslation(this.position, true);
    this.body.setRotation(this.rotation, true);
    this.body.setLinvel(v, true);
    this.body.setAngvel(w, true);
    this.lastVelocity.copy(v);
    this.hide(move.clone().negate());
  }

  private hide(by: Vector3): void {
    this.offset.add(by);
    if (this.offset.length() > 6) this.offset.set(0, 0, 0);
  }

  setRemote(on: boolean): void {
    if (this.remote === on) return;
    this.remote = on;
    this.body.setBodyType(on ? RAPIER.RigidBodyType.KinematicPositionBased : RAPIER.RigidBodyType.Dynamic, true);
  }

  /** Moves a remote car to where it should be shown now. */
  follow(at: Vector3, rotation: Quaternion, velocity: Vector3, steer: number, braking: boolean): void {
    if (at.distanceTo(this.position) > 8) this.previousPosition.copy(at);
    this.position.copy(at);
    this.rotation.copy(rotation);
    this.body.setNextKinematicTranslation(at);
    this.body.setNextKinematicRotation(rotation);
    this.speed = velocity.dot(new Vector3(0, 0, 1).applyQuaternion(rotation));
    this.steer = steer;
    this.braking = braking;
    for (const w of this.wheels) {
      w.spin += (this.speed / this.spec.wheelRadius) * TICK_DT;
      w.y = this.spec.wheelRadius - RIDE_HEIGHT;
      w.slip = 0;
    }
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
    if (this.spare) return this.vanish();
    this.health = 1;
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
    this.offset.set(0, 0, 0);
  }
}
