import { sanitizeInput, type InputFrame } from './input.ts';

export const LOCOMOTION = {
  walkSpeed: 1.7,
  runSpeed: 4.2,
  sprintSpeed: 6.8,
  /** Top speed while aiming or attacking, facing the way the camera looks. */
  aimSpeed: 2.6,
  groundAccel: 32,
  groundDecel: 40,
  airAccel: 10,
  gravity: 17,
  jumpSpeed: 6,
  terminalSpeed: 45,
  /** Radians per second. */
  turnRate: 12,
  /** Still allowed to jump this long after leaving a ledge. */
  coyoteTime: 0.1,
  /** A jump pressed this long before landing still counts. */
  jumpBuffer: 0.12,
} as const;

export interface LocomotionState {
  vx: number;
  vy: number;
  vz: number;
  /** Heading in radians. At 0 the character faces +Z. */
  facing: number;
  grounded: boolean;
  sinceGrounded: number;
  jumpQueued: number;
  jumpHeld: boolean;
}

export interface Step {
  x: number;
  y: number;
  z: number;
  jumped: boolean;
}

export const createLocomotion = (facing = 0): LocomotionState => ({
  vx: 0, vy: 0, vz: 0, facing, grounded: false, sinceGrounded: 1, jumpQueued: 0, jumpHeld: false,
});

export function wrapAngle(a: number): number {
  const t = (a + Math.PI) % (2 * Math.PI);
  return (t < 0 ? t + 2 * Math.PI : t) - Math.PI;
}

/** Advances velocity by one tick and returns the movement to attempt. Collision is applied by the caller. */
export function planMove(s: LocomotionState, raw: InputFrame, dt: number): Step {
  const L = LOCOMOTION;
  const input = sanitizeInput(raw);

  const sin = Math.sin(input.yaw);
  const cos = Math.cos(input.yaw);
  const fighting = input.aim || input.fire || input.kick;
  const speed = fighting ? L.aimSpeed : input.walk ? L.walkSpeed : input.sprint ? L.sprintSpeed : L.runSpeed;
  const targetX = (input.moveX * cos - input.moveY * sin) * speed;
  const targetZ = (-input.moveX * sin - input.moveY * cos) * speed;
  const moving = Math.hypot(input.moveX, input.moveY) > 0.05;

  const accel = s.grounded ? (moving ? L.groundAccel : L.groundDecel) : moving ? L.airAccel : 0;
  const dx = targetX - s.vx;
  const dz = targetZ - s.vz;
  const gap = Math.hypot(dx, dz);
  if (gap > 0) {
    const k = Math.min(1, (accel * dt) / gap);
    s.vx += dx * k;
    s.vz += dz * k;
  }

  if (moving || fighting) {
    const turn = wrapAngle((fighting ? input.yaw + Math.PI : Math.atan2(targetX, targetZ)) - s.facing);
    const limit = L.turnRate * (fighting ? 2 : 1) * dt;
    s.facing = wrapAngle(s.facing + Math.min(limit, Math.max(-limit, turn)));
  }

  if (input.jump && !s.jumpHeld) s.jumpQueued = L.jumpBuffer;
  else s.jumpQueued = Math.max(0, s.jumpQueued - dt);
  s.jumpHeld = input.jump;

  let jumped = false;
  if (s.jumpQueued > 0 && s.sinceGrounded <= L.coyoteTime) {
    s.vy = L.jumpSpeed;
    s.jumpQueued = 0;
    s.sinceGrounded = Infinity;
    s.grounded = false;
    jumped = true;
  } else if (s.grounded) {
    // Ground snapping keeps contact. Pushing down here makes the capsule catch on flat floors.
    s.vy = 0;
  } else {
    s.vy = Math.max(-L.terminalSpeed, s.vy - L.gravity * dt);
  }

  return { x: s.vx * dt, y: s.vy * dt, z: s.vz * dt, jumped };
}

/** Feeds the collision result back, so running into a wall removes speed instead of storing it. */
export function applyMove(s: LocomotionState, planned: Step, actual: { x: number; y: number; z: number }, grounded: boolean, dt: number): void {
  // A slope turns some forward motion into climbing, so compare full 3D distance: only a real obstacle shortens it.
  const wanted = Math.hypot(planned.x, planned.z);
  if (wanted > 0 && Math.hypot(actual.x, actual.y, actual.z) < wanted * 0.9) {
    s.vx = actual.x / dt;
    s.vz = actual.z / dt;
  }
  // Bumped a ceiling.
  if (planned.y > 0 && actual.y < planned.y * 0.5) s.vy = 0;

  s.grounded = grounded && !planned.jumped && s.vy <= 0;
  if (s.grounded) s.sinceGrounded = 0;
  else s.sinceGrounded += dt;
}
