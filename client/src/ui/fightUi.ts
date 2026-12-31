import { ammoOf, COMBAT, GUNS, isGun, LABELS, owns, TICK_RATE, WEAPONS, type Cause, type CombatState, type Score, type WeaponName } from '@calder/shared';
import { tintFor } from '../player/crowd.ts';
import type { Ui } from './ui.ts';

const ICONS: Record<Cause, string> = {
  fists: '<path d="M5 9h10a3 3 0 0 1 3 3v3a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4z"/><path d="M8 9V6m3 3V5m3 4V6"/>',
  bat: '<path d="M4 20l5-5M8 16L17 5c1-1 3 1 2 2L9 17z"/>',
  pistol: '<path d="M3 7h17v4h-8l-1 3H8l-1 5H4l1-8H3z"/>',
  rifle: '<path d="M1 10h5l1-2h9v2h7v2h-9l1 5h-3l-1-5H9l-1 4H6v-4H1z"/>',
  kick: '<path d="M7 3v9l-3 4v3h14c0-3-3-4-7-5V3z"/>',
  car: '<path d="M3 16v-4l3-5h11l4 5v4zM7 17.5h.1M17 17.5h.1"/>',
};
const icon = (c: Cause): string => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[c]}</svg>`;

export const FIGHT_HTML = `
<div class="hurt" aria-hidden="true"></div>
<div class="cross" hidden aria-hidden="true"><i></i><i></i><i></i><i></i><b></b></div>
<div class="mark" aria-hidden="true"></div>
<div class="from" aria-hidden="true"></div>
<div class="vitals" hidden>
  <div class="state" role="status" hidden></div>
  <div class="cash" aria-label="Cash"></div>
  <div class="ammo"><span class="held"></span> <b></b><small></small></div>
  <div class="meter armor" role="meter" aria-label="Armour" aria-valuemin="0" aria-valuemax="100"><i></i></div>
  <div class="meter health" role="meter" aria-label="Health" aria-valuemin="0" aria-valuemax="100"><i></i></div>
</div>
<ol class="feed" aria-live="polite" aria-label="Knockouts"></ol>
<div class="out" role="status" hidden><strong>Knocked out</strong><span></span></div>
<table class="scores" hidden><caption>Scores</caption><thead><tr><th>Player</th><th>Knockouts</th><th>Knocked out</th><th>Cash</th></tr></thead><tbody></tbody></table>
<div class="wheel" role="menu" aria-label="Weapons" hidden>${WEAPONS.map((w, i) => `<button role="menuitem" data-slot="${i + 1}">${icon(w)}<span>${LABELS[w]}</span><small></small></button>`).join('')}</div>`;

export interface HudState {
  combat: CombatState;
  driving: boolean;
  aiming: boolean;
  safe: boolean;
  pvp: boolean;
  inRoom: boolean;
}

/** Health, ammunition, crosshair, weapon wheel, knockout messages and scores. */
export class FightUi {
  /** Called with a weapon slot, 1 to 4. */
  onChoose: (slot: number) => void = () => undefined;
  private readonly wheel: HTMLElement;
  private wheelAt = { x: 0, y: 0 };
  private picked = 0;
  private openedAt = 0;
  private markUntil = 0;
  private hurtLevel = 0;
  private readonly shown = new Map<string, string>();

  constructor(private readonly ui: Ui) {
    this.wheel = ui.get('.wheel');
    for (const b of this.wheel.querySelectorAll('button')) b.addEventListener('click', () => {
      this.wheel.hidden = true;
      this.onChoose(Number(b.dataset.slot));
    });
  }

  /** Writes to the page only when something changed. */
  private set(selector: string, key: string, value: string, write: (el: HTMLElement) => void): void {
    const id = selector + key;
    if (this.shown.get(id) === value) return;
    this.shown.set(id, value);
    write(this.ui.get(selector));
  }
  private text(selector: string, value: string): void {
    this.set(selector, 'text', value, (el) => (el.textContent = value));
  }
  private show(selector: string, on: boolean): void {
    this.set(selector, 'show', String(on), (el) => (el.hidden = !on));
  }

  update(s: HudState, dt: number): void {
    const { combat: c } = s, ammo = ammoOf(c);
    this.show('.vitals', true);
    for (const k of ['health', 'armor'] as const) {
      const value = Math.ceil(c[k]);
      this.set(`.meter.${k}`, 'value', String(value), (el) => {
        el.setAttribute('aria-valuenow', String(value));
        (el.firstElementChild as HTMLElement).style.transform = `scaleX(${value / 100})`;
      });
    }
    this.show('.meter.armor', c.armor > 0);
    this.set('.meter.health', 'low', String(c.health < 30), (el) => el.classList.toggle('low', c.health < 30));
    this.text('.cash', `$${c.cash.toLocaleString('en')}`);
    this.show('.ammo', !s.driving);
    this.text('.held', c.reload > 0 ? 'Reloading' : LABELS[c.weapon]);
    this.text('.ammo b', ammo ? String(ammo.loaded) : '');
    this.text('.ammo small', ammo ? ` / ${ammo.spare}` : '');
    const seconds = (ticks: number): number => Math.ceil(ticks / TICK_RATE);
    const state = c.passiveIn > 0 ? `Passive mode ${c.passive ? 'off' : 'on'} in ${seconds(c.passiveIn)}` : c.passive ? 'Passive mode' : !s.inRoom ? '' : !s.pvp ? 'Fighting is off' : s.safe ? 'Safe zone' : c.protection > 0 ? 'Protected' : '';
    this.show('.state', state !== '');
    this.text('.state', state);

    const armed = isGun(c.weapon);
    this.show('.cross', !s.driving && c.knockedOut === 0 && (armed || s.aiming));
    if (armed) {
      const gun = GUNS[c.weapon as 'pistol' | 'rifle'], cone = (s.aiming ? gun.aimed : gun.hip) + gun.bloom * c.bloom * 6;
      const gap = Math.round(4 + cone * innerHeight * 0.9);
      this.set('.cross', 'gap', String(gap), (el) => el.style.setProperty('--gap', `${gap}px`));
    }
    this.show('.out', c.knockedOut > 0);
    if (c.knockedOut > 0) this.text('.out span', `Back on your feet in ${Math.max(1, seconds(c.knockedOut))}`);
    if ((c.knockedOut > 0 || s.driving) && this.wheelOpen) this.wheel.hidden = true;

    this.hurtLevel = Math.max(0, this.hurtLevel - dt * 1.6);
    const edge = Math.min(1, this.hurtLevel + (c.health < 30 ? (30 - c.health) / 60 : 0)).toFixed(2);
    this.set('.hurt', 'level', edge, (el) => (el.style.opacity = edge));
    if (this.markUntil && performance.now() > this.markUntil) {
      this.markUntil = 0;
      this.ui.get('.mark').className = 'mark';
    }
  }

  hide(): void {
    for (const s of ['.vitals', '.cross', '.out', '.scores']) this.show(s, false);
    this.wheel.hidden = true;
  }

  /** Tells the shooter that they hit, and whether that was the end of it. */
  mark(final: boolean): void {
    const el = this.ui.get('.mark');
    el.className = 'mark';
    void el.offsetWidth;
    el.classList.add('on', ...(final ? ['final'] : []));
    this.markUntil = performance.now() + 250;
  }

  /** @param angle Direction the harm came from, clockwise from straight ahead, or null when it has none. */
  hurt(amount: number, angle: number | null): void {
    this.hurtLevel = Math.min(0.9, this.hurtLevel + 0.15 + amount / 60);
    if (angle === null) return;
    const el = this.ui.get('.from');
    el.style.transform = `rotate(${angle}rad)`;
    el.classList.remove('on');
    void el.offsetWidth;
    el.classList.add('on');
  }

  feed(by: { id: number; name: string } | null, who: { id: number; name: string }, cause: Cause): void {
    const item = document.createElement('li'), list = this.ui.get('.feed');
    const name = (p: { id: number; name: string }): HTMLElement => {
      const b = document.createElement('b');
      b.textContent = p.name;
      b.style.setProperty('--who', `#${tintFor(p.id).toString(16).padStart(6, '0')}`);
      return b;
    };
    if (by) item.append(name(by));
    item.insertAdjacentHTML('beforeend', icon(cause));
    item.append(name(who));
    list.prepend(item);
    while (list.children.length > 5) list.lastChild!.remove();
    setTimeout(() => item.remove(), 7000);
  }

  scores(rows: (Score & { name: string })[] | null): void {
    this.show('.scores', rows !== null);
    if (!rows) return;
    const sorted = [...rows].sort((a, b) => b.knockouts - a.knockouts || a.times - b.times);
    this.set('.scores', 'rows', JSON.stringify(sorted), (el) => {
      el.querySelector('tbody')!.replaceChildren(...sorted.map((r) => {
        const row = document.createElement('tr');
        for (const v of [r.name, r.knockouts, r.times, `$${r.cash.toLocaleString('en')}`]) row.append(Object.assign(document.createElement('td'), { textContent: String(v) }));
        return row;
      }));
    });
  }

  get wheelOpen(): boolean {
    return !this.wheel.hidden;
  }

  private combat: CombatState | null = null;
  /** Keeps the wheel's contents ready. */
  know(c: CombatState): void {
    this.combat = c;
  }

  openWheel(): void {
    const c = this.combat;
    if (!c || c.knockedOut > 0) return;
    this.wheelAt = { x: 0, y: 0 };
    this.picked = 0;
    this.openedAt = performance.now();
    for (const b of this.wheel.querySelectorAll('button')) {
      const weapon = WEAPONS[Number(b.dataset.slot) - 1] as WeaponName, ammo = ammoOf({ ...c, weapon });
      const missing = !owns(c, weapon);
      // Still answers a tap, to say why it cannot be chosen.
      b.setAttribute('aria-disabled', String(missing));
      b.classList.toggle('now', c.weapon === weapon);
      b.classList.remove('picked');
      b.querySelector('small')!.textContent = missing ? 'not found yet' : ammo ? `${ammo.loaded} / ${ammo.spare}` : '';
    }
    this.wheel.hidden = false;
  }

  /** Points at a weapon with the mouse while the wheel is held open. */
  pointWheel(dx: number, dy: number): void {
    const p = this.wheelAt, length = Math.hypot((p.x += dx), (p.y += dy));
    if (length > 90) {
      p.x *= 90 / length;
      p.y *= 90 / length;
    }
    if (length < 25) return;
    // Top, right, bottom, left, in the order of the slots.
    this.picked = Math.abs(p.y) > Math.abs(p.x) ? (p.y < 0 ? 1 : 3) : p.x > 0 ? 2 : 4;
    for (const b of this.wheel.querySelectorAll('button')) b.classList.toggle('picked', Number(b.dataset.slot) === this.picked && b.ariaDisabled !== 'true');
  }

  /** Closes the wheel without choosing. */
  dropWheel(): void {
    this.wheel.hidden = true;
  }

  /** Closes the wheel and takes what was pointed at. @param tapped Leave it open after a quick tap, to point and click. */
  closeWheel(tapped = false): void {
    if (!this.wheelOpen || (tapped && !this.picked && performance.now() - this.openedAt < 250)) return;
    this.wheel.hidden = true;
    if (this.picked) this.onChoose(this.picked);
  }
}
export const PASSIVE_REFUSED = `You can only turn passive mode on after ${COMBAT.passiveCalm / TICK_RATE} seconds without fighting.`;
