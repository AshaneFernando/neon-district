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
  private readonly collider: RAPIER.Collider;
  private readonly controller: RAPIER.KinematicCharacterController;

  constructor(private readonly physics: Physics, private readonly spawn: Vec3, private readonly spawnFacing: number) {
    this.state = createLocomotion(spawnFacing);
    this.position = { ...spawn };
    this.previous = { ...spawn };
    this.body = physics.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(spawn.x, spawn.y + FOOT + SKIN, spawn.z));
    this.collider = physics.world.createCollider(RAPIER.ColliderDesc.capsule(CAPSULE.halfHeight, CAPSULE.radius), this.body);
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
    if (this.position.y < -20) this.respawn();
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

  respawn(): void {
    Object.assign(this.position, this.spawn);
    Object.assign(this.previous, this.spawn);
    Object.assign(this.state, createLocomotion(this.spawnFacing));
    this.body.setTranslation({ x: this.spawn.x, y: this.spawn.y + FOOT + SKIN, z: this.spawn.z }, true);
  }
}
