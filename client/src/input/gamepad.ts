import { platform } from '../core/platform.ts';
import type { Settings } from '../core/settings.ts';
import type { Controls } from './controls.ts';

const DEAD = 0.16;
/** Standard layout: A, B, X, Y, bumpers, triggers, back, start, sticks, then the direction pad. */
const B = { a: 0, b: 1, x: 2, y: 3, lb: 4, rb: 5, lt: 6, rt: 7, back: 8, start: 9, l3: 10, r3: 11, up: 12, down: 13, left: 14, right: 15 } as const;
const TURN = 3.1;

export interface PadHooks {
  driving: () => boolean;
  /** Slower turning while taking aim. */
  look: (dx: number, dy: number) => void;
  wheel: (open: boolean) => void;
  point: (x: number, y: number) => void;
  menu: () => void;
  resume: () => void;
  job: () => void;
  talk: (on: boolean) => void;
}

const shape = (x: number, y: number): [number, number] => {
  const r = Math.hypot(x, y);
  if (r < DEAD) return [0, 0];
  const k = Math.min(1, (r - DEAD) / (1 - DEAD)) / r;
  return [x * k, y * k];
};

/** Plays the game and works the menus with a gamepad. It keeps its own loop, because the game's stops in the menu. */
export class Pad {
  /** True while the gamepad was the last thing used. */
  active = false;
  private before: boolean[] = [];
  private last = 0;
  private running = false;
  private sprint = false;
  private wheelOpen = false;
  private stepAt = 0;

  constructor(private readonly controls: Controls, private readonly settings: Settings, private readonly hooks: PadHooks) {
    addEventListener('gamepadconnected', () => this.start());
    addEventListener('gamepaddisconnected', () => {
      if (platform.gamepad()) return;
      this.active = false;
      this.controls.release();
    });
    for (const type of ['keydown', 'mousedown', 'touchstart'] as const) addEventListener(type, () => (this.active = false), { passive: true });
    if (platform.gamepad()) this.start();
  }

  private start(): void {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    requestAnimationFrame(this.loop);
  }

  private readonly loop = (now: number): void => {
    const pad = platform.gamepad();
    if (!pad) {
      this.running = false;
      this.controls.pad = null;
      return;
    }
    requestAnimationFrame(this.loop);
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    if (!document.hidden) this.read(pad, dt, now);
  };

  private read(pad: Gamepad, dt: number, now: number): void {
    const down = pad.buttons.map((b) => b.pressed || b.value > 0.5), hit = (i: number): boolean => (down[i] ?? false) && !this.before[i], let_go = (i: number): boolean => !down[i] && (this.before[i] ?? false);
    const [lx, ly] = shape(pad.axes[0] ?? 0, pad.axes[1] ?? 0), [rx, ry] = shape(pad.axes[2] ?? 0, pad.axes[3] ?? 0);
    if (down.some(Boolean) || lx || ly || rx || ry) this.active = true;
    if (this.controls.enabled && this.active) this.play(pad, down, hit, let_go, [lx, ly, rx, ry], dt);
    else {
      this.controls.pad = null;
      if (this.wheelOpen) this.hooks.wheel((this.wheelOpen = false));
      if (this.active) this.menu(hit, down, lx, ly, now);
    }
    this.before = down;
  }

  private play(pad: Gamepad, down: boolean[], hit: (i: number) => boolean, letGo: (i: number) => boolean, [lx, ly, rx, ry]: [number, number, number, number], dt: number): void {
    const { controls: c, hooks } = this, driving = hooks.driving(), rt = pad.buttons[B.rt]?.value ?? 0, lt = pad.buttons[B.lt]?.value ?? 0;
    if (hit(B.l3)) this.sprint = !this.sprint;
    if (Math.hypot(lx, ly) < 0.3) this.sprint = false;
    c.pad = {
      moveX: lx, moveY: driving ? (rt > 0.05 || lt > 0.05 ? rt - lt : -ly) : -ly, sprint: this.sprint, jump: down[B.a] ?? false,
      fire: !driving && rt > 0.4, aim: !driving && lt > 0.4,
    };
    if (hit(B.a)) c.tap('jump');
    if (hit(B.b)) c.tap('kick');
    if (hit(B.x)) c.tap('reload');
    if (hit(B.y)) c.tap('use');
    if (hit(B.lb)) hooks.wheel((this.wheelOpen = true));
    if (letGo(B.lb) && this.wheelOpen) hooks.wheel((this.wheelOpen = false));
    if (hit(B.rb) || hit(B.right)) c.onCycle(1);
    if (hit(B.left)) c.onCycle(-1);
    if (hit(B.up)) hooks.job();
    if (hit(B.down)) hooks.talk(true);
    if (letGo(B.down)) hooks.talk(false);
    if (hit(B.back)) c.onScores(true);
    if (letGo(B.back)) c.onScores(false);
    if (hit(B.start)) return hooks.menu();
    if (this.wheelOpen) return void ((rx || ry) && hooks.point(rx * 90, ry * 90));
    // Fine movements near the middle, full speed at the edge.
    const curve = (v: number): number => v * Math.abs(v), turn = TURN * this.settings.padSpeed * dt;
    if (rx || ry) hooks.look(curve(rx) * turn, curve(ry) * turn * 0.7 * (this.settings.invertY ? -1 : 1));
  }

  /** Moves between buttons and settings, and presses or changes them. */
  private menu(hit: (i: number) => boolean, down: boolean[], lx: number, ly: number, now: number): void {
    const screens = [...document.querySelectorAll<HTMLElement>('#ui .screen')].filter((s) => s.offsetParent !== null || getComputedStyle(s).display !== 'none').filter((s) => !s.matches('.rotate'));
    const level = (e: HTMLElement): number => Number(getComputedStyle(e).zIndex) || 0, screen = screens.sort((a, b) => level(a) - level(b)).at(-1);
    if (!screen) return;
    if (hit(B.start) || (hit(B.b) && screen.matches('.pause'))) return this.hooks.resume();
    if (hit(B.b)) return screen.querySelector<HTMLElement>('.back, .cancel, .later')?.click();
    const items = [...screen.querySelectorAll<HTMLElement>('button, input, select, summary, a')].filter((e) => e.offsetParent !== null && !(e as HTMLButtonElement).disabled);
    const now_ = document.activeElement as HTMLElement | null, i = now_ ? items.indexOf(now_) : -1;
    if (hit(B.a)) {
      if (now_ instanceof HTMLSelectElement) this.change(now_, 1, true);
      else if (i >= 0) now_!.click();
      else items[0]?.focus();
      return;
    }
    const y = (down[B.down] ? 1 : 0) - (down[B.up] ? 1 : 0) || (Math.abs(ly) > 0.6 ? Math.sign(ly) : 0), x = (down[B.right] ? 1 : 0) - (down[B.left] ? 1 : 0) || (Math.abs(lx) > 0.6 ? Math.sign(lx) : 0);
    if (!x && !y) return void (this.stepAt = 0);
    if (now < this.stepAt) return;
    // The first repeat waits longer, as on a keyboard.
    this.stepAt = now + (this.stepAt ? 110 : 340);
    if (x && now_ && (now_ instanceof HTMLSelectElement || (now_ instanceof HTMLInputElement && now_.type === 'range'))) return this.change(now_, x, false);
    const next = items[Math.max(0, Math.min(items.length - 1, i + (y || x)))];
    next?.focus();
    next?.scrollIntoView({ block: 'nearest' });
  }

  private change(e: HTMLSelectElement | HTMLInputElement, by: number, wrap: boolean): void {
    if (e instanceof HTMLSelectElement) {
      const n = e.options.length;
      e.selectedIndex = wrap ? (e.selectedIndex + by + n) % n : Math.max(0, Math.min(n - 1, e.selectedIndex + by));
      e.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }
    if (by > 0) e.stepUp();
    else e.stepDown();
    e.dispatchEvent(new Event('input', { bubbles: true }));
  }

  rumble(strength: number, ms: number): void {
    if (this.active) platform.rumble(strength, ms);
  }
}
