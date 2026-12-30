import RAPIER from '@dimforge/rapier3d-compat';
import { applyMove, createLocomotion, planMove, TICK_DT, type InputFrame, type LocomotionState } from '@calder/shared';

export interface Vec3 { x: number; y: number; z: number }
export interface Quat extends Vec3 { w: number }

export const CAPSULE = { radius: 0.32, halfHeight: 0.58 };
/** Distance from the capsule centre to the feet. */
const FOOT = CAPSULE.radius + CAPSULE.halfHeight;
const SKIN = 0.02;
/** How far the character is pulled down to stay on stairs and slopes. */
const SNAP = 0.35;
const PROBE_RADIUS = 0.18;

export class Physics {
  private constructor(readonly world: RAPIER.World) {}

  static async create(): Promise<Physics> {
    await RAPIER.init();
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    world.timestep = TICK_DT;
    return new Physics(world);
  }

  addStaticBox(center: Vec3, half: Vec3, rotation: Quat = { x: 0, y: 0, z: 0, w: 1 }): void {
    this.world.createCollider(RAPIER.ColliderDesc.cuboid(half.x, half.y, half.z)
      .setTranslation(center.x, center.y, center.z).setRotation(rotation).setFriction(0.9));
  }

  /** A solid from any set of corner points, for ramps and roofs. */
  addStaticHull(points: Float32Array): void {
    const hull = RAPIER.ColliderDesc.convexHull(points);
    if (!hull) throw new Error('Collision shape has no volume');
    this.world.createCollider(hull.setFriction(0.9));
  }

  addStaticPost(x: number, y: number, z: number, height: number, radius: number): void {
    this.world.createCollider(RAPIER.ColliderDesc.cylinder(height / 2, radius).setTranslation(x, y + height / 2, z));
  }

  addDynamicBox(center: Vec3, half: Vec3, density: number): RAPIER.RigidBody {
    const body = this.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(center.x, center.y, center.z).setLinearDamping(0.2).setAngularDamping(0.4));
    this.world.createCollider(RAPIER.ColliderDesc.cuboid(half.x, half.y, half.z).setDensity(density).setFriction(0.7), body);
    return body;
  }

  /** Sweeps a ball from a point and returns how far it can travel. */
  sweep(from: Vec3, direction: Vec3, distance: number, radius: number, ignore: RAPIER.RigidBody): number {
    const hit = this.world.castShape(from, { x: 0, y: 0, z: 0, w: 1 }, direction, new RAPIER.Ball(radius), 0, distance, true, undefined, undefined, undefined, ignore);
    return hit ? hit.time_of_impact : distance;
  }

  /** Distance along a ray to the first solid thing, or the full distance when there is none. */
  ray(from: Vec3, direction: Vec3, distance: number, onlyBuildings: boolean, ignore?: RAPIER.RigidBody): number {
    const flags = onlyBuildings ? RAPIER.QueryFilterFlags.ONLY_FIXED : undefined;
    return this.world.castRay(new RAPIER.Ray(from, direction), distance, true, flags, undefined, undefined, ignore)?.timeOfImpact ?? distance;
  }

  step(): void {
    this.world.step();
  }
}

/** A player capsule. Movement rules live in shared code; this class adds collision. */
export class CharacterBody {
  readonly state: LocomotionState;
  readonly body: RAPIER.RigidBody;
  /** Feet position after the last tick, and the one before it. */
  readonly position: Vec3;
  readonly previous: Vec3;
  jumped = false;
  /** Downward speed at touchdown, or 0 when not landing this tick. */
  landingSpeed = 0;
  /** Drawn this far from the true position, fading out, so network corrections do not show as jumps. */
  readonly offset: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly collider: RAPIER.Collider;
  private readonly controller: RAPIER.KinematicCharacterController;

  constructor(private readonly physics: Physics, spawn: Vec3, spawnFacing: number) {
    this.state = createLocomotion(spawnFacing);
    this.position = { x: spawn.x, y: spawn.y, z: spawn.z };
    this.previous = { ...this.position };
    this.body = physics.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(spawn.x, spawn.y + FOOT + SKIN, spawn.z));
    this.collider = physics.world.createCollider(RAPIER.ColliderDesc.capsule(CAPSULE.halfHeight, CAPSULE.radius)
      // Cars never bounce off people. World.shove moves people aside instead.
      .setSolverGroups(0), this.body);
    const c = physics.world.createCharacterController(SKIN);
    c.enableSnapToGround(SNAP);
    c.setMaxSlopeClimbAngle((48 * Math.PI) / 180);
    c.setMinSlopeSlideAngle((50 * Math.PI) / 180);
    c.setApplyImpulsesToDynamicBodies(true);
    c.setCharacterMass(80);
    c.setNormalNudgeFactor(0.001);
    this.controller = c;
  }

  tick(input: InputFrame): void {
    const wasGrounded = this.state.grounded;
    const falling = -this.state.vy;
    const plan = planMove(this.state, input, TICK_DT);
    // Stepping up in mid-air would add its height to every jump.
    if (this.state.grounded) this.controller.enableAutostep(0.38, 0.2, false);
    else this.controller.disableAutostep();
    this.controller.computeColliderMovement(this.collider, plan, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS);
    const moved = this.controller.computedMovement();
    applyMove(this.state, plan, moved, this.controller.computedGrounded() && this.hasFloor(moved), TICK_DT);
    this.jumped = plan.jumped;
    this.landingSpeed = !wasGrounded && this.state.grounded ? Math.max(0, falling) : 0;

    Object.assign(this.previous, this.position);
    this.position.x += moved.x;
    this.position.y += moved.y;
    this.position.z += moved.z;
    this.body.setNextKinematicTranslation({ x: this.position.x, y: this.position.y + FOOT + SKIN, z: this.position.z });
  }

  /**
   * True when there is floor under the middle of the capsule. Without this, its rounded end can hang
   * from the corner of a high ledge and count as standing, which allows a second jump.
   */
  private hasFloor(moved: Vec3): boolean {
    const at = this.body.translation();
    const reach = FOOT - PROBE_RADIUS + SNAP;
    const from = { x: at.x + moved.x, y: at.y + moved.y, z: at.z + moved.z };
    return this.physics.sweep(from, { x: 0, y: -1, z: 0 }, reach, PROBE_RADIUS, this.body) < reach;
  }

  /** Moves straight to a position without waiting for the physics step, so several ticks can run at once. */
  private settle(): void {
    this.body.setTranslation({ x: this.position.x, y: this.position.y + FOOT + SKIN, z: this.position.z }, true);
    this.physics.world.propagateModifiedBodyPositionsToColliders();
  }

  /** Goes back to a confirmed state, then repeats the inputs since. The visible position glides to the result. */
  rewind(at: Vec3, state: LocomotionState, inputs: InputFrame[], each: (index: number) => void): void {
    const { x, y, z } = this.position;
    Object.assign(this.position, { x: at.x, y: at.y, z: at.z });
    Object.assign(this.previous, this.position);
    Object.assign(this.state, state);
    this.settle();
    inputs.forEach((input, i) => {
      this.tick(input);
      this.settle();
      each(i);
    });
    this.hide(x - this.position.x, y - this.position.y, z - this.position.z);
  }

  private hide(x: number, y: number, z: number): void {
    const o = this.offset;
    o.x += x;
    o.y += y;
    o.z += z;
    // A long way is a respawn, not a correction.
    if (Math.hypot(o.x, o.y, o.z) > 3) o.x = o.y = o.z = 0;
  }

  fadeOffset(): void {
    this.offset.x *= 0.88;
    this.offset.y *= 0.88;
    this.offset.z *= 0.88;
  }

  /** Follows a player simulated elsewhere. */
  follow(at: Vec3, state: Partial<LocomotionState>): void {
    Object.assign(this.previous, this.position);
    Object.assign(this.position, { x: at.x, y: at.y, z: at.z });
    if (Math.hypot(at.x - this.previous.x, at.y - this.previous.y, at.z - this.previous.z) > 4) Object.assign(this.previous, this.position);
    this.jumped = Boolean(this.state.grounded && state.grounded === false && (state.vy ?? 0) > 2);
    Object.assign(this.state, state);
    this.body.setNextKinematicTranslation({ x: at.x, y: at.y + FOOT + SKIN, z: at.z });
  }

  /** Slides sideways, ignoring the car that is pushing. */
  slide(dx: number, dz: number, ignore: RAPIER.RigidBody): void {
    this.settle();
    this.controller.computeColliderMovement(this.collider, { x: dx, y: 0.02, z: dz }, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, (c) => c.parent()?.handle !== ignore.handle);
    const m = this.controller.computedMovement();
    this.position.x += m.x;
    this.position.y += m.y;
    this.position.z += m.z;
    this.settle();
  }

  dispose(): void {
    this.physics.world.removeCharacterController(this.controller);
    this.physics.world.removeRigidBody(this.body);
  }

  /** Moves the feet to a point and stops all motion. */
  teleport(to: Vec3, facing: number): void {
    Object.assign(this.position, { x: to.x, y: to.y, z: to.z });
    Object.assign(this.previous, this.position);
    Object.assign(this.offset, { x: 0, y: 0, z: 0 });
    Object.assign(this.state, createLocomotion(facing));
    this.body.setTranslation({ x: to.x, y: to.y + FOOT + SKIN, z: to.z }, true);
  }

  /** Off while sitting in a vehicle, so the two do not collide. */
  setSolid(on: boolean): void {
    this.collider.setEnabled(on);
  }

  /** Finds standing room at a point, up to a metre above or below it. Returns the feet position, or null. */
  standingRoom(at: Vec3, ignore: RAPIER.RigidBody): Vec3 | null {
    const from = { x: at.x, y: at.y + 1.6, z: at.z };
    const drop = this.physics.sweep(from, { x: 0, y: -1, z: 0 }, 3, 0.2, ignore);
    if (drop >= 3) return null;
    const feet = { x: at.x, y: from.y - drop - 0.2 + 0.03, z: at.z };
    const shape = new RAPIER.Capsule(CAPSULE.halfHeight, CAPSULE.radius);
    const blocked = this.physics.world.intersectionWithShape({ x: at.x, y: feet.y + FOOT + SKIN, z: at.z }, { x: 0, y: 0, z: 0, w: 1 }, shape, undefined, undefined, this.collider);
    return blocked ? null : feet;
  }
}
