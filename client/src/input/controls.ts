import type { InputFrame } from '@calder/shared';
import type { Settings } from '../core/settings.ts';

const STICK_RADIUS = 56;
const GAME_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'ShiftLeft', 'ShiftRight', 'KeyC', 'KeyF',
  'KeyR', 'KeyV', 'KeyQ', 'KeyP', 'Tab', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'KeyE']);

export interface TouchUi { stick: HTMLElement; knob: HTMLElement; jump: HTMLElement; use: HTMLElement; fire: HTMLElement; aim: HTMLElement; kick: HTMLElement; reload: HTMLElement; job: HTMLElement; pedals: HTMLElement; gas: HTMLElement; brake: HTMLElement; arms: HTMLElement }
/** What a gamepad is holding down. */
export interface PadInput { moveX: number; moveY: number; sprint: boolean; jump: boolean; fire: boolean; aim: boolean }

/** Collects keyboard, mouse and touch into one input frame. Nothing here touches game state. */
export class Controls {
  /** Called with a camera turn in radians. */
  onLook: (dx: number, dy: number) => void = () => undefined;
  /** Weapon wheel opened or closed. @param key By the keyboard, where a quick tap leaves it open. */
  onWheel: (open: boolean, key?: boolean) => void = () => undefined;
  /** A number key asked for a weapon. */
  onSlot: (slot: number) => void = () => undefined;
  /** Left click. Returns true when it was used for something other than attacking. */
  onClick: () => boolean = () => false;
  /** Next or previous weapon. */
  onCycle: (step: number) => void = () => undefined;
  onScores: (show: boolean) => void = () => undefined;
  onPassive: () => void = () => undefined;
  /** Start, join or retry a job. */
  onJob: () => void = () => undefined;
  /** The weapon button was slid towards a weapon, in pixels. */
  onPoint: (dx: number, dy: number) => void = () => undefined;
  /** Size of the on-screen buttons. */
  scale = 1;
  driving = false;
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
  /** Ticks left to keep asking, because a weapon cannot change until a blow has landed. */
  private slotFor = 0;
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
  /** 1 to accelerate, -1 to brake or reverse. */
  private pedal = 0;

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
      if (e.code === 'KeyQ') this.onWheel(true, true);
      if (e.code === 'Tab') this.onScores(true);
      if (e.code === 'KeyP') this.onPassive();
      if (e.code === 'KeyE') this.onJob();
      if (e.code.startsWith('Digit')) this.onSlot(Number(e.code.slice(5)));
      if (e.code === 'KeyC') this.walkToggle = !this.walkToggle;
    });
    addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
      if (e.code === 'KeyQ') this.onWheel(false, true);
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
    this.press(0);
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
    this.slotFor = 24;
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
    const { pad } = this, push = Math.hypot(this.stick.x, this.stick.y), pedals = this.driving && this.settings.pedals;
    const frame: InputFrame = {
      moveX: on('KeyD', 'ArrowRight') - on('KeyA', 'ArrowLeft') + this.stick.x + (pad?.moveX ?? 0),
      moveY: on('KeyW', 'ArrowUp') - on('KeyS', 'ArrowDown') + (pedals ? this.pedal : this.stick.y) + (pad?.moveY ?? 0),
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
    if (--this.slotFor <= 0) this.slot = 0;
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
      if (e.button === 0 && this.onClick()) return;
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
        if ((this.settings.leftHanded ? innerWidth - t.clientX : t.clientX) < innerWidth * 0.45 && this.stick.id === -1) {
          this.stick = { id: t.identifier, x0: t.clientX, y0: t.clientY, x: 0, y: 0 };
          this.touchUi.stick.style.transform = `translate(${t.clientX}px, ${t.clientY}px) scale(${this.scale})`;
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
    // A thumb can roll from one pedal to the other without letting go.
    const { pedals, gas, brake, arms } = this.touchUi;
    const tread = (e: TouchEvent): void => {
      e.preventDefault();
      const t = e.targetTouches[0], away = (el: HTMLElement): number => { const r = el.getBoundingClientRect(); return Math.hypot(t!.clientX - r.x - r.width / 2, t!.clientY - r.y - r.height / 2) / r.width; };
      this.press(!t || !this.enabled ? 0 : away(gas) <= away(brake) ? 1 : -1);
    };
    for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel'] as const) pedals.addEventListener(type, tread, { passive: false });
    // Tap to open the weapons, or slide towards one and let go.
    let from = { x: 0, y: 0 }, slid = false, wasOpen = false;
    arms.addEventListener('touchstart', (e) => {
      e.preventDefault();
      if (!this.enabled) return;
      const t = e.changedTouches[0]!;
      from = { x: t.clientX, y: t.clientY };
      slid = false;
      wasOpen = arms.classList.contains('on');
      if (!wasOpen) this.onWheel(true);
    }, { passive: false });
    arms.addEventListener('touchmove', (e) => {
      e.preventDefault();
      const t = e.changedTouches[0]!, dx = t.clientX - from.x, dy = t.clientY - from.y;
      if (!slid && Math.hypot(dx, dy) < 14) return;
      slid = true;
      from = { x: t.clientX, y: t.clientY };
      this.onPoint(dx * 1.6, dy * 1.6);
    }, { passive: false });
    for (const type of ['touchend', 'touchcancel'] as const) arms.addEventListener(type, () => { if (slid || wasOpen) this.onWheel(false); });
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

  private press(pedal: number): void {
    this.pedal = pedal;
    this.touchUi.gas.classList.toggle('on', pedal > 0);
    this.touchUi.brake.classList.toggle('on', pedal < 0);
  }

  private moveStick(x: number, y: number): void {
    const reach = STICK_RADIUS * this.scale;
    let dx = (x - this.stick.x0) / reach;
    let dy = (y - this.stick.y0) / reach;
    const length = Math.hypot(dx, dy);
    if (length > 1) {
      dx /= length;
      dy /= length;
      // The stick comes along with a thumb that goes too far, so turning back works at once.
      if (length > 1.25) {
        this.stick.x0 = x - dx * reach * 1.25;
        this.stick.y0 = y - dy * reach * 1.25;
        this.touchUi.stick.style.transform = `translate(${this.stick.x0}px, ${this.stick.y0}px) scale(${this.scale})`;
      }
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
