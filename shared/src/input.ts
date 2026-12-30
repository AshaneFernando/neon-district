/** One tick of player intent. This is the only thing a client sends about its own movement. */
export interface InputFrame {
  /** Strafe, -1 left to 1 right. */
  moveX: number;
  /** Forward, -1 back to 1 forward. */
  moveY: number;
  /** Camera yaw in radians. At 0 the camera looks along -Z. */
  yaw: number;
  sprint: boolean;
  walk: boolean;
  /** Jump on foot, handbrake when driving. */
  jump: boolean;
  /** Enter or leave a vehicle. */
  use: boolean;
  /** Camera pitch in radians. Positive looks up. */
  pitch: number;
  fire: boolean;
  aim: boolean;
  kick: boolean;
  reload: boolean;
  /** Weapon to switch to, from 1, or 0 to keep the current one. */
  slot: number;
}

export const emptyInput = (): InputFrame => ({
  moveX: 0, moveY: 0, yaw: 0, sprint: false, walk: false, jump: false, use: false,
  pitch: 0, fire: false, aim: false, kick: false, reload: false, slot: 0,
});

const axis = (v: number): number => (Number.isFinite(v) ? Math.min(1, Math.max(-1, v)) : 0);

/** Makes any input safe to simulate: finite, in range, and never faster on the diagonal. */
export function sanitizeInput(input: InputFrame): InputFrame {
  let moveX = axis(input.moveX);
  let moveY = axis(input.moveY);
  const length = Math.hypot(moveX, moveY);
  if (length > 1) {
    moveX /= length;
    moveY /= length;
  }
  return {
    moveX, moveY,
    yaw: Number.isFinite(input.yaw) ? input.yaw : 0,
    sprint: input.sprint === true,
    walk: input.walk === true,
    jump: input.jump === true,
    use: input.use === true,
    pitch: Number.isFinite(input.pitch) ? Math.min(1.4, Math.max(-1.4, input.pitch)) : 0,
    fire: input.fire === true,
    aim: input.aim === true,
    kick: input.kick === true,
    reload: input.reload === true,
    slot: Number.isInteger(input.slot) && input.slot >= 0 && input.slot <= 4 ? input.slot : 0,
  };
}
