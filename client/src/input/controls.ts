import type { InputFrame } from '@calder/shared';
import type { Settings } from '../core/settings.ts';

const STICK_RADIUS = 56;
const GAME_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'ShiftLeft', 'ShiftRight', 'KeyC', 'KeyF',
  'KeyR', 'KeyV', 'KeyQ', 'KeyP', 'Tab', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'KeyE']);

export interface TouchUi { stick: HTMLElement; knob: HTMLElement; jump: HTMLElement; use: HTMLElement; fire: HTMLElement; aim: HTMLElement; kick: HTMLElement; reload: HTMLElement; job: HTMLElement }
/** What a gamepad is holding down. */
export interface PadInput { moveX: number; moveY: number; sprint: boolean; jump: boolean; fire: boolean; aim: boolean }

/** Collects keyboard, mouse and touch into one input frame. Nothing here touches game state. */
export class Controls {
  /** Called with a camera turn in radians. */
  onLook: (dx: number, dy: number) => void = () => undefined;
  /** Weapon wheel opened or closed by its key. */
  onWheel: (open: boolean) => void = () => undefined;
  /** Next or previous weapon. */
  onCycle: (step: number) => void = () => undefined;
  onScores: (show: boolean) => void = () => undefined;
  onPassive: () => void = () => undefined;
  /** Start, join or retry a job. */
  onJob: () => void = () => undefined;
  pad: PadInput | null = null;
  enabled = false;
  private fireHeld = false;
  private fireTapped = false;
  private aimHeld = false;
  /** On touch screens aiming stays on until tapped again. */
  private aimToggle = false;
  private kickTapped = false;
  private reloadTapped = false;
  private slot = 0;
  /** Clicks since the pointer was asked for but not given, which means this browser refuses it. */
  private refused = 0;
  private readonly keys = new Set<string>();
  private walkToggle = false;
  /** Holds a tap until the next tick reads it, so a press between ticks is never lost. */
  private jumpTapped = false;
  private jumpTouch = false;
  private useTapped = false;
  private stick = { id: -1, x0: 0, y0: 0, x: 0, y: 0 };
  private look = { id: -1, x: 0, y: 0 };

  constructor(private readonly canvas: HTMLCanvasElement, private readonly touchUi: TouchUi, private readonly settings: Settings) {
    addEventListener('keydown', (e) => {
      if (!this.enabled || (e.target as Element | null)?.matches?.('input, select, textarea') || e.ctrlKey || e.metaKey || !GAME_KEYS.has(e.code)) return;
      e.preventDefault();
      if (e.repeat) return;
      this.keys.add(e.code);
      if (e.code === 'Space') this.jumpTapped = true;
      if (e.code === 'KeyF') this.useTapped = true;
      if (e.code === 'KeyR') this.reloadTapped = true;
      if (e.code === 'KeyV') this.kickTapped = true;
      if (e.code === 'KeyQ') this.onWheel(true);
      if (e.code === 'Tab') this.onScores(true);
      if (e.code === 'KeyP') this.onPassive();
      if (e.code === 'KeyE') this.onJob();
      if (e.code.startsWith('Digit')) this.choose(Number(e.code.slice(5)));
      if (e.code === 'KeyC') this.walkToggle = !this.walkToggle;
    });
    addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
      if (e.code === 'KeyQ') this.onWheel(false);
      if (e.code === 'Tab') this.onScores(false);
    });
    addEventListener('blur', () => this.release());
    this.mouse();
    this.touch();
  }

  /** Drops everything held, so keys do not stick after a pause or a lost focus. */
  release(): void {
    this.keys.clear();
    this.pad = null;
    this.jumpTapped = this.jumpTouch = this.useTapped = false;
    this.fireHeld = this.fireTapped = this.aimHeld = this.kickTapped = this.reloadTapped = false;
    this.slot = 0;
    this.setAim(false);
    this.onScores(false);
    this.look.id = -1;
    this.endStick();
  }

  /** A single press from a gamepad. */
  tap(what: 'jump' | 'kick' | 'reload' | 'use'): void {
    if (what === 'jump') this.jumpTapped = true;
    if (what === 'kick') this.kickTapped = true;
    if (what === 'reload') this.reloadTapped = true;
    if (what === 'use') this.useTapped = true;
  }

  choose(slot: number): void {
    this.slot = slot;
  }

  get aiming(): boolean {
    return this.aimHeld || this.aimToggle || this.pad?.aim === true;
  }
  private setAim(on: boolean): void {
    this.aimToggle = on;
    this.touchUi.aim.classList.toggle('on', on);
    this.touchUi.aim.setAttribute('aria-pressed', String(on));
  }

  read(yaw: number, pitch: number): InputFrame {
    const on = (...codes: string[]): number => (codes.some((c) => this.keys.has(c)) ? 1 : 0);
    const { pad } = this, push = Math.hypot(this.stick.x, this.stick.y);
    const frame: InputFrame = {
      moveX: on('KeyD', 'ArrowRight') - on('KeyA', 'ArrowLeft') + this.stick.x + (pad?.moveX ?? 0),
      moveY: on('KeyW', 'ArrowUp') - on('KeyS', 'ArrowDown') + this.stick.y + (pad?.moveY ?? 0),
      yaw,
      // Pushing the stick to its edge sprints.
      sprint: on('ShiftLeft', 'ShiftRight') === 1 || push > 0.97 || pad?.sprint === true,
      walk: this.walkToggle,
      jump: this.jumpTapped || this.jumpTouch || this.keys.has('Space') || pad?.jump === true,
      use: this.useTapped,
      pitch,
      fire: this.fireHeld || this.fireTapped || pad?.fire === true,
      aim: this.aiming,
      kick: this.kickTapped,
      reload: this.reloadTapped,
      slot: this.slot,
    };
    this.jumpTapped = this.useTapped = this.fireTapped = this.kickTapped = this.reloadTapped = false;
    this.slot = 0;
    return frame;
  }

  private turn(dx: number, dy: number, scale: number): void {
    const s = scale * this.settings.sensitivity;
    this.onLook(dx * s, dy * s * (this.settings.invertY ? -1 : 1));
  }

  private mouse(): void {
    let dragging = false;
    this.canvas.addEventListener('mousedown', (e) => {
      if (!this.enabled) return;
      dragging = true;
      // The click that takes hold of the pointer is not a shot. Where the browser refuses, later clicks are.
      const held = document.pointerLockElement === this.canvas;
      if (held) this.refused = 0;
      else {
        this.lockPointer();
        if (this.refused++ < 1) return;
      }
      if (e.button === 0) this.fireHeld = this.fireTapped = true;
      if (e.button === 2) this.aimHeld = true;
    });
    addEventListener('mouseup', (e) => {
      dragging = false;
      if (e.button === 0) this.fireHeld = false;
      if (e.button === 2) this.aimHeld = false;
    });
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    this.canvas.addEventListener('wheel', (e) => {
      if (this.enabled && e.deltaY) this.onCycle(Math.sign(e.deltaY));
    }, { passive: true });
    addEventListener('mousemove', (e) => {
      // Dragging still works where pointer lock is refused.
      if (this.enabled && (document.pointerLockElement === this.canvas || dragging)) this.turn(e.movementX, e.movementY, 0.0022);
    });
  }

  lockPointer(): void {
    if (document.pointerLockElement === this.canvas || !this.canvas.requestPointerLock) return;
    // Safari returns nothing here; other browsers return a promise that may reject.
    void Promise.resolve(this.canvas.requestPointerLock()).catch(() => undefined);
  }

  private touch(): void {
    this.canvas.addEventListener('touchstart', (e) => {
      if (!this.enabled) return;
      e.preventDefault();
      for (const t of e.changedTouches) {
        if (t.clientX < innerWidth * 0.45 && this.stick.id === -1) {
          this.stick = { id: t.identifier, x0: t.clientX, y0: t.clientY, x: 0, y: 0 };
          this.touchUi.stick.style.transform = `translate(${t.clientX}px, ${t.clientY}px)`;
          this.touchUi.stick.classList.add('active');
        } else if (this.look.id === -1) {
          this.look = { id: t.identifier, x: t.clientX, y: t.clientY };
        }
      }
    }, { passive: false });
    this.canvas.addEventListener('touchmove', (e) => {
      e.preventDefault();
      for (const t of e.changedTouches) {
        if (t.identifier === this.stick.id) this.moveStick(t.clientX, t.clientY);
        else if (t.identifier === this.look.id) {
          this.turn(t.clientX - this.look.x, t.clientY - this.look.y, 0.005);
          this.look.x = t.clientX;
          this.look.y = t.clientY;
        }
      }
    }, { passive: false });
    const end = (e: TouchEvent): void => {
      for (const t of e.changedTouches) {
        if (t.identifier === this.stick.id) this.endStick();
        if (t.identifier === this.look.id) this.look.id = -1;
      }
    };
    this.canvas.addEventListener('touchend', end);
    this.canvas.addEventListener('touchcancel', end);
    this.touchUi.jump.addEventListener('touchstart', (e) => {
      e.preventDefault();
      if (this.enabled) this.jumpTapped = this.jumpTouch = true;
    }, { passive: false });
    this.touchUi.use.addEventListener('touchstart', (e) => {
      e.preventDefault();
      if (this.enabled) this.useTapped = true;
    }, { passive: false });
    const tap = (el: HTMLElement, act: () => void): void => el.addEventListener('touchstart', (e) => {
      e.preventDefault();
      if (this.enabled) act();
    }, { passive: false });
    tap(this.touchUi.aim, () => this.setAim(!this.aimToggle));
    tap(this.touchUi.job, () => this.onJob());
    tap(this.touchUi.kick, () => (this.kickTapped = true));
    tap(this.touchUi.reload, () => (this.reloadTapped = true));
    // The same thumb fires and keeps aiming.
    let x = 0, y = 0;
    this.touchUi.fire.addEventListener('touchstart', (e) => {
      e.preventDefault();
      if (!this.enabled) return;
      this.fireHeld = this.fireTapped = true;
      ({ clientX: x, clientY: y } = e.changedTouches[0]!);
    }, { passive: false });
    this.touchUi.fire.addEventListener('touchmove', (e) => {
      e.preventDefault();
      const t = e.changedTouches[0]!;
      this.turn(t.clientX - x, t.clientY - y, 0.005);
      x = t.clientX;
      y = t.clientY;
    }, { passive: false });
    for (const type of ['touchend', 'touchcancel'] as const) this.touchUi.fire.addEventListener(type, () => (this.fireHeld = false));
    for (const type of ['touchend', 'touchcancel'] as const) this.touchUi.jump.addEventListener(type, () => (this.jumpTouch = false));
  }

  private moveStick(x: number, y: number): void {
    let dx = (x - this.stick.x0) / STICK_RADIUS;
    let dy = (y - this.stick.y0) / STICK_RADIUS;
    const length = Math.hypot(dx, dy);
    if (length > 1) {
      dx /= length;
      dy /= length;
    }
    this.stick.x = dx;
    this.stick.y = -dy;
    this.touchUi.knob.style.transform = `translate(${dx * STICK_RADIUS}px, ${dy * STICK_RADIUS}px)`;
  }

  private endStick(): void {
    this.stick = { id: -1, x0: 0, y0: 0, x: 0, y: 0 };
    this.touchUi.stick.classList.remove('active');
    this.touchUi.knob.style.transform = '';
  }
}
