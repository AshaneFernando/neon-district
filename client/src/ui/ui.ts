import './style.css';
import { platform, webUrl } from '../core/platform.ts';
import type { Settings } from '../core/settings.ts';
import type { TouchUi } from '../input/controls.ts';
import { FIGHT_HTML } from './fightUi.ts';
import { JOB_HUD, JOB_MENU } from './jobUi.ts';
import { ROOM_HTML } from './roomUi.ts';
import { VOICE_HTML, VOICE_HUD } from './voiceUi.ts';

const HTML = `
<div class="stats" hidden></div>
<button class="testing" hidden></button>
<div class="help" hidden>WASD move &nbsp; Space jump &nbsp; Shift sprint &nbsp; F car &nbsp; E job &nbsp; Click attack &nbsp; Right-click aim &nbsp; V kick &nbsp; R reload &nbsp; Q weapons &nbsp; Tab scores &nbsp; P passive &nbsp; T chat &nbsp; B talk &nbsp; Esc menu</div>
<div class="prompt" role="status" hidden></div>
<div class="speed" hidden><b></b> km/h</div>
<div class="play" hidden>
  <div class="corner touch-only">
    <button class="mic" hidden>Talk</button>
    <button class="board" aria-pressed="false" hidden>Scores</button>
    <button class="talk" hidden>Chat</button>
    <button class="menu">Menu</button>
  </div>
  ${VOICE_HUD}
  <div class="stick touch-only"><i></i></div>
  <button class="job touch-only" hidden>Start</button>
  <div class="thumb touch-only">
    <button class="use" hidden>Drive</button>
    <button class="jump">Jump</button>
    <button class="fire">Fire</button>
    <button class="aim" aria-pressed="false">Aim</button>
    <button class="kick">Kick</button>
    <button class="reload" hidden>Reload</button>
    <button class="arms">Weapon</button>
    <div class="pedals" hidden><button class="brake">Brake</button><button class="gas">Go</button></div>
  </div>
</div>
` + JOB_HUD + FIGHT_HTML + `
<div class="screen boot">
  <h1>Calder Run</h1>
  <p class="message" role="status">Loading Port Calder</p>
  <div class="bar"><i></i></div>
  <div class="buttons"><button class="primary start" hidden>Play</button><button class="with-friends" hidden>Play with friends</button><button class="install" hidden>Install</button></div>
</div>
<div class="screen pause" role="dialog" aria-label="Paused" hidden>
  <div class="panel">
    <h2>Paused</h2>
    <div class="room-panel" hidden></div>
    ${JOB_MENU}
    ${VOICE_HTML}
    <label class="row">Graphics quality
      <select name="quality"><option value="auto">Automatic</option><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select></label>
    <label class="row"><span>Time of day <output class="clock"></output></span> <input type="range" class="time" min="0" max="23.75" step="0.25"></label>
    <label class="row">Look sensitivity <input type="range" name="sensitivity" min="0.2" max="3" step="0.1"></label>
    <label class="row">Volume <input type="range" name="volume" min="0" max="1" step="0.05"></label>
    <label class="row">City sounds <input type="range" name="cityVolume" min="0" max="1" step="0.05"></label>
    <label class="row">Traffic and people
      <select name="traffic"><option value="full">Full</option><option value="light">Light</option><option value="off">Off</option></select></label>
    <label class="row touch-only">Pedals under the other thumb when driving <input type="checkbox" name="pedals"></label>
    <label class="row touch-only">Button size <input type="range" name="buttonSize" min="0.7" max="1.4" step="0.05"></label>
    <label class="row touch-only">Left-handed layout <input type="checkbox" name="leftHanded"></label>
    <label class="row touch-only vibration">Vibration <input type="checkbox" name="vibrate"></label>
    <label class="row touch-only">Save battery (30 frames per second) <input type="checkbox" name="saveBattery"></label>
    <label class="row">Aim help, for touch and gamepads <input type="checkbox" name="aimHelp"></label>
    <label class="row">Gamepad look speed <input type="range" name="padSpeed" min="0.2" max="3" step="0.1"></label>
    <label class="row">Invert vertical look <input type="checkbox" name="invertY"></label>
    <label class="row">Passive mode (nobody can hurt you, and you cannot fight) <input type="checkbox" class="passive"></label>
    <label class="row">Show performance figures <input type="checkbox" name="showStats"></label>
    <div class="buttons"><button class="primary resume">Resume</button><button class="respawn">Return to start</button><button class="fullscreen">Fullscreen</button><button class="with-friends">Play with friends</button><button class="host-test">Test hosting</button><button class="speed-test">Test speed</button><button class="speed-long">Test speed for 5 minutes</button><button class="install" hidden>Install</button></div>
    <p class="by-hand" hidden>To install the game, tap your browser's Share button, then <b>Add to Home Screen</b>. It then opens without the address bar.</p>
    <p class="test-result" role="status" hidden></p>
    <button class="copy-result" hidden>Copy the result</button>
    <p class="offline" hidden>Saved on this device, so solo play works without a connection.</p>
    <p><a href="${webUrl('privacy.html')}" target="_blank" rel="noopener">Privacy</a></p>
  </div>
</div>
<div class="screen rotate"><h2>Turn your device sideways</h2><p>Calder Run is played in landscape.</p></div>` + ROOM_HTML;

export class Ui {
  onStart: () => void = () => undefined;
  onResume: () => void = () => undefined;
  onPause: () => void = () => undefined;
  onRespawn: () => void = () => undefined;
  onPassive: (on: boolean) => void = () => undefined;
  onTime: (hours: number) => void = () => undefined;
  onSettings: (changed: keyof Settings) => void = () => undefined;
  onScores: (show: boolean) => void = () => undefined;
  readonly touch: TouchUi;
  /** Size of the on-screen buttons. */
  scale = 1;
  private readonly root: HTMLElement;

  constructor(private readonly settings: Settings) {
    this.root = document.getElementById('ui')!;
    this.root.innerHTML = HTML;
    document.body.classList.toggle('touch', platform.isTouch());
    this.touch = { stick: this.get('.stick'), knob: this.get('.stick i'), jump: this.get('.jump'), use: this.get('.use'), fire: this.get('.fire'), aim: this.get('.aim'), kick: this.get('.kick'), reload: this.get('.reload'), job: this.get('.job'), pedals: this.get('.pedals'), gas: this.get('.gas'), brake: this.get('.brake'), arms: this.get('.arms') };
    const passive = this.get('.passive') as HTMLInputElement;
    passive.addEventListener('change', () => this.onPassive(passive.checked));
    const time = this.get('.time') as HTMLInputElement;
    time.addEventListener('input', () => {
      this.showTime(Number(time.value));
      this.onTime(Number(time.value));
    });
    this.get('.start').addEventListener('click', () => this.onStart());
    this.get('.resume').addEventListener('click', () => this.onResume());
    this.get('.menu').addEventListener('click', () => this.onPause());
    this.get('.respawn').addEventListener('click', () => this.onRespawn());
    const full = this.get('.fullscreen');
    full.hidden = !platform.canFullscreen();
    full.addEventListener('click', () => void platform.toggleFullscreen().catch(() => undefined));
    this.get('.board').addEventListener('click', () => this.onScores(this.get('.board').getAttribute('aria-pressed') !== 'true'));
    this.get('.vibration').hidden = !platform.canVibrate();
    this.get('.copy-result').addEventListener('click', () => void platform.copy(this.get('.test-result').textContent ?? '').then((ok) => { this.get('.copy-result').textContent = ok ? 'Copied' : 'Copying is not allowed here'; }));
    for (const b of this.root.querySelectorAll('.install')) b.addEventListener('click', () => void platform.install().catch(() => undefined));
    platform.onInstallChange(() => this.showInstall());
    this.showInstall();
    this.bindSettings();
    this.layout();
    addEventListener('resize', () => this.layout());
  }

  private showInstall(): void {
    const how = platform.installs();
    for (const b of this.root.querySelectorAll<HTMLElement>('.install')) b.hidden = how !== 'button';
    this.get('.by-hand').hidden = how !== 'by hand';
  }

  /** Sizes the on-screen buttons for the screen and the player's thumbs. */
  layout(): void {
    document.body.classList.toggle('lefty', this.settings.leftHanded);
    const { right, left, bottom } = getComputedStyle(this.get('.thumb')), edge = parseFloat(this.settings.leftHanded ? left : right) || 0;
    // Never so large that they reach the middle of the screen or the row along the top.
    const room = Math.min((innerWidth / 2 - edge - 58) / 276, (innerHeight - (parseFloat(bottom) || 0) - 56) / 260);
    this.scale = Math.max(0.5, Math.min(room, this.settings.buttonSize * Math.min(1.15, Math.max(0.8, Math.min(innerHeight / 380, innerWidth / 760)))));
    this.root.style.setProperty('--k', this.scale.toFixed(3));
  }

  showScoresButton(inRoom: boolean, pressed: boolean): void {
    this.get('.board').hidden = !inRoom;
    this.get('.board').setAttribute('aria-pressed', String(pressed));
  }

  showOffline(): void {
    this.get('.offline').hidden = false;
  }

  progress(fraction: number): void {
    this.get('.bar i').style.width = `${Math.round(fraction * 100)}%`;
  }

  ready(): void {
    this.get('.message').textContent = platform.isTouch()
      ? 'Left thumb moves, right thumb looks. Push the stick to its edge to sprint.'
      : 'Port Calder is yours to explore. Three cars are parked beside you, and jobs are marked on your map.';
    this.get('.bar').hidden = true;
    this.get('.boot .with-friends').hidden = false;
    const start = this.get('.start');
    start.hidden = false;
    start.focus();
  }

  fail(message: string): void {
    this.show('boot');
    this.get('.message').textContent = message;
    this.get('.bar').hidden = this.get('.start').hidden = this.get('.boot .with-friends').hidden = true;
  }

  show(screen: 'boot' | 'pause' | 'play'): void {
    this.get('.boot').hidden = screen !== 'boot';
    this.get('.pause').hidden = screen !== 'pause';
    this.get('.play').hidden = screen !== 'play';
    if (screen !== 'play') this.get('.prompt').hidden = true;
    this.get('.stats').hidden = screen === 'boot' || !this.settings.showStats;
    if (screen !== 'play') this.get('.speed').hidden = true;
    if (screen === 'pause') {
      this.get('.resume').focus({ preventScroll: true });
      this.get('.pause').scrollTop = 0;
    }
    if (screen === 'play') (document.activeElement as HTMLElement | null)?.blur();
  }

  showHelp(): void {
    const help = this.get('.help');
    help.hidden = false;
    setTimeout(() => help.classList.add('gone'), 9000);
  }

  showTime(hours: number): void {
    const minutes = Math.floor(hours * 60);
    this.get('.clock').textContent = `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
    (this.get('.time') as HTMLInputElement).value = String(hours);
  }

  /** Takes everything off the screen except the city, for the speed test. */
  clear(on: boolean): void {
    this.root.classList.toggle('clear', on);
  }

  /** @param text What the speed test is showing, or nothing. */
  testing(text: string): void {
    const el = this.get('.testing');
    el.hidden = !text;
    if (el.textContent !== text) el.textContent = text;
  }

  /** @param near Name of a car in reach. @param kmh Speed, or null on foot. @param key Button that gets in. */
  hud(near: string | null, kmh: number | null, armed: boolean, key: string): void {
    const driving = kmh !== null;
    this.get('.reload').hidden = driving || !armed;
    for (const s of ['.fire', '.aim', '.kick', '.arms']) this.get(s).hidden = driving;
    this.get('.pedals').hidden = !driving || !this.settings.pedals;
    document.body.classList.toggle('driving', driving);
    this.set('.fire', armed ? 'Fire' : 'Hit', false);
    this.set('.prompt', near && !driving ? `${key}  Drive the ${near}` : '');
    this.get('.speed').hidden = !driving;
    if (driving) this.set('.speed b', String(Math.round(kmh)));
    this.set('.use', driving ? 'Exit' : near ? 'Drive' : '');
    this.set('.jump', driving ? 'Drift' : 'Jump');
  }

  showPassive(on: boolean): void {
    (this.get('.passive') as HTMLInputElement).checked = on;
  }

  /** Changes text only when needed, so the page is not laid out again every frame. */
  private set(selector: string, text: string, hide = true): void {
    const el = this.get(selector);
    if (el.textContent !== text) el.textContent = text;
    if (hide && selector !== '.speed b') el.hidden = text === '';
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

  /** Only the host, or a solo player, can change the time or run the hosting test. */
  setControl(canChangeTime: boolean, inRoom: boolean): void {
    (this.get('.time') as HTMLInputElement).disabled = !canChangeTime;
    for (const s of ['.pause .with-friends', '.host-test', '.speed-test', '.speed-long']) this.get(s).hidden = inRoom;
  }

  /** @param finished A result worth copying, rather than news of a test that is running. */
  testResult(text: string, finished = false): void {
    const el = this.get('.test-result');
    el.hidden = !text;
    el.textContent = text;
    const copy = this.get('.copy-result');
    copy.hidden = !finished;
    copy.textContent = 'Copy the result';
    if (finished) copy.scrollIntoView({ block: 'nearest' });
  }

  get(selector: string): HTMLElement {
    const el = this.root.querySelector<HTMLElement>(selector);
    if (!el) throw new Error(`Missing UI element ${selector}`);
    return el;
  }
}
