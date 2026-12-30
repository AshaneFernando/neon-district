import { emptyInput, type InputFrame } from '../input.ts';

/** Ticks a silent player is held still before the host moves on without them. */
const PATIENCE = 15;
/** Longest backlog kept. Beyond this the player skips ahead instead of replaying old input. */
const BACKLOG = 30;
const SLACK_WINDOW = 30;

export interface NextInput {
  frame: InputFrame;
  /** Host tick on the player's screen when they made this input. */
  view: number;
  /** False while waiting for late input. */
  fresh: boolean;
  waiting: boolean;
}

/** The same input carried on, without repeating anything that is a single press. */
const held = (i: InputFrame): InputFrame => ({ ...i, use: false, kick: false, reload: false, slot: 0, fire: false });

/**
 * One remote player's inputs on the host. Exactly one is used per host tick, whatever arrives,
 * so sending faster can never make anyone move faster.
 */
export class InputQueue {
  /** Last input used. */
  ack = 0;
  private readonly frames = new Map<number, { frame: InputFrame; view: number }>();
  private newest = 0;
  private started = false;
  private silent = 0;
  private last: InputFrame = emptyInput();
  private lastView = 0;
  private depths: number[] = [];

  push(last: number, frames: InputFrame[], view = 0): void {
    const first = last - frames.length + 1;
    if (!this.started) {
      this.started = true;
      this.ack = first - 1;
      this.newest = first - 1;
    }
    // A number far ahead is either damage or an attempt to break the queue.
    if (last > this.newest + 3600) return;
    frames.forEach((f, i) => {
      const n = first + i;
      if (n > this.ack && !this.frames.has(n)) this.frames.set(n, { frame: f, view: view - (last - n) });
    });
    this.newest = Math.max(this.newest, last);
    if (this.newest - this.ack > BACKLOG) {
      this.ack = this.newest - 4;
      for (const n of this.frames.keys()) if (n <= this.ack) this.frames.delete(n);
    }
  }

  next(): NextInput {
    const n = this.ack + 1;
    const found = this.frames.get(n);
    if (found) {
      const { frame, view } = found;
      this.frames.delete(n);
      this.ack = n;
      this.silent = 0;
      this.last = frame;
      this.lastView = view;
      this.note(this.newest - n);
      return { frame, view, fresh: true, waiting: false };
    }
    if (this.newest > this.ack) {
      // Later input is here, so this one is lost for good. Repeat the last one, but never a button tap.
      this.ack = n;
      this.note(this.newest - n);
      return { frame: held(this.last), view: ++this.lastView, fresh: true, waiting: false };
    }
    this.note(0);
    this.silent++;
    const waiting = this.silent <= PATIENCE;
    return { frame: waiting ? held(this.last) : { ...emptyInput(), yaw: this.last.yaw, pitch: this.last.pitch }, view: ++this.lastView, fresh: false, waiting };
  }

  /** Fewest inputs left waiting over the last half second. */
  get slack(): number {
    return this.depths.length ? Math.min(...this.depths) : 0;
  }

  private note(depth: number): void {
    this.depths.push(depth);
    if (this.depths.length > SLACK_WINDOW) this.depths.shift();
  }
}
