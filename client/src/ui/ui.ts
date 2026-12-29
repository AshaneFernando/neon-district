import './style.css';
import { platform } from '../core/platform.ts';
import type { Settings } from '../core/settings.ts';

const HTML = `
<div class="stats" hidden></div>
<div class="help" hidden>WASD move &nbsp; Mouse look &nbsp; Space jump &nbsp; Shift sprint &nbsp; C walk &nbsp; Esc menu</div>
<div class="play" hidden>
  <button class="menu touch-only">Menu</button>
  <div class="stick touch-only"><i></i></div>
  <button class="jump touch-only">Jump</button>
</div>
<div class="screen boot">
  <h1>Calder Run</h1>
  <p class="message" role="status">Loading the yard</p>
  <div class="bar"><i></i></div>
  <button class="primary start" hidden>Play</button>
</div>
<div class="screen pause" role="dialog" aria-label="Paused" hidden>
  <div class="panel">
    <h2>Paused</h2>
    <label class="row">Graphics quality
      <select name="quality"><option value="auto">Automatic</option><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select></label>
    <label class="row">Look sensitivity <input type="range" name="sensitivity" min="0.2" max="3" step="0.1"></label>
    <label class="row">Volume <input type="range" name="volume" min="0" max="1" step="0.05"></label>
    <label class="row">Invert vertical look <input type="checkbox" name="invertY"></label>
    <label class="row">Show performance figures <input type="checkbox" name="showStats"></label>
    <div class="buttons"><button class="primary resume">Resume</button><button class="respawn">Return to start</button><button class="fullscreen">Fullscreen</button></div>
  </div>
</div>
<div class="screen rotate"><h2>Turn your device sideways</h2><p>Calder Run is played in landscape.</p></div>`;

export class Ui {
  onStart: () => void = () => undefined;
  onResume: () => void = () => undefined;
  onPause: () => void = () => undefined;
  onRespawn: () => void = () => undefined;
  onSettings: (changed: keyof Settings) => void = () => undefined;
  readonly touch: { stick: HTMLElement; knob: HTMLElement; jump: HTMLElement };
  private readonly root: HTMLElement;

  constructor(private readonly settings: Settings) {
    this.root = document.getElementById('ui')!;
    this.root.innerHTML = HTML;
    document.body.classList.toggle('touch', platform.isTouch());
    this.touch = { stick: this.get('.stick'), knob: this.get('.stick i'), jump: this.get('.jump') };
    this.get('.start').addEventListener('click', () => this.onStart());
    this.get('.resume').addEventListener('click', () => this.onResume());
    this.get('.menu').addEventListener('click', () => this.onPause());
    this.get('.respawn').addEventListener('click', () => this.onRespawn());
    const full = this.get('.fullscreen');
    full.hidden = !platform.canFullscreen();
    full.addEventListener('click', () => void platform.toggleFullscreen().catch(() => undefined));
    this.bindSettings();
  }

  progress(fraction: number): void {
    this.get('.bar i').style.width = `${Math.round(fraction * 100)}%`;
  }

  ready(): void {
    this.get('.message').textContent = platform.isTouch()
      ? 'Left thumb moves, right thumb looks. Push the stick to its edge to sprint.'
      : 'Test yard: slopes, stairs, ledges and loose crates.';
    this.get('.bar').hidden = true;
    const start = this.get('.start');
    start.hidden = false;
    start.focus();
  }

  fail(message: string): void {
    this.show('boot');
    this.get('.message').textContent = message;
    this.get('.bar').hidden = this.get('.start').hidden = true;
  }

  show(screen: 'boot' | 'pause' | 'play'): void {
    this.get('.boot').hidden = screen !== 'boot';
    this.get('.pause').hidden = screen !== 'pause';
    this.get('.play').hidden = screen !== 'play';
    this.get('.stats').hidden = screen === 'boot' || !this.settings.showStats;
    if (screen === 'pause') this.get('.resume').focus();
    if (screen === 'play') (document.activeElement as HTMLElement | null)?.blur();
  }

  showHelp(): void {
    const help = this.get('.help');
    help.hidden = false;
    setTimeout(() => help.classList.add('gone'), 9000);
  }

  stats(text: string): void {
    this.get('.stats').textContent = text;
  }

  private bindSettings(): void {
    const s = this.settings;
    for (const el of this.root.querySelectorAll<HTMLInputElement | HTMLSelectElement>('.pause [name]')) {
      const key = el.name as keyof Settings;
      const box = el instanceof HTMLInputElement && el.type === 'checkbox' ? el : null;
      if (box) box.checked = Boolean(s[key]);
      else el.value = String(s[key]);
      el.addEventListener(box || el instanceof HTMLSelectElement ? 'change' : 'input', () => {
        Object.assign(s, { [key]: box ? box.checked : el instanceof HTMLSelectElement ? el.value : Number(el.value) });
        this.get('.stats').hidden = !s.showStats;
        this.onSettings(key);
      });
    }
  }

  private get(selector: string): HTMLElement {
    const el = this.root.querySelector<HTMLElement>(selector);
    if (!el) throw new Error(`Missing UI element ${selector}`);
    return el;
  }
}
