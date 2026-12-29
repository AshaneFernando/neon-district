export const TICK_RATE = 60;
export const TICK_DT = 1 / TICK_RATE;

/** Turns variable frame times into a whole number of fixed simulation steps. */
export class FixedClock {
  private accumulator = 0;
  tick = 0;

  /** @param maxSteps Steps allowed per frame. Time beyond this is dropped so a slow frame cannot snowball. */
  constructor(readonly dt = TICK_DT, readonly maxSteps = 5) {}

  /** Runs due steps and returns how far we are into the next one, 0 to 1, for render interpolation. */
  advance(elapsed: number, step: (tick: number) => void): number {
    if (elapsed > 0) this.accumulator += elapsed;
    let steps = 0;
    // The epsilon absorbs rounding so 1/60 s frames give exactly one step each.
    while (this.accumulator >= this.dt - 1e-9) {
      if (steps++ >= this.maxSteps) {
        this.accumulator = 0;
        break;
      }
      this.accumulator -= this.dt;
      step(this.tick++);
    }
    return Math.min(1, Math.max(0, this.accumulator / this.dt));
  }
}
