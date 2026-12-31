import { Vector3 } from 'three';
import {
  BODY, combatPlaces, emptyInput, FixedClock, groundHeight, GUNS, inJob, isGun, isRival, jobPlaces, MISSIONS, nearestRoad, route, type Flat, type Job, type JobResult, owns, parseCode, streets, STRIKE_NAMES, TARGET, TICK_DT, WEAPONS, wrapAngle, type Effect, type InputFrame,
} from '@calder/shared';
import { GameAudio } from './audio/audio.ts';
import { addCityColliders, CityView } from './city/cityView.ts';
import { platform } from './core/platform.ts';
import { AdaptiveQuality, pickPreset, PRESETS, readDeviceHints, type PresetName } from './core/quality.ts';
import { saveSettings, type Settings } from './core/settings.ts';
import { BackgroundTicker } from './core/ticker.ts';
import { SpeedTest } from './core/speedTest.ts';
import { AIM, nearestAim } from './input/aim.ts';
import { Controls } from './input/controls.ts';
import { Pad } from './input/gamepad.ts';
import { ClientRole } from './net/client.ts';
import { HostTest } from './net/hostTest.ts';
import type { LinkConditions } from './net/link.ts';
import { Online } from './net/online.ts';
import { Physics, type CharacterBody } from './physics/physics.ts';
import { loadCourier, loadCrowd } from './player/avatar.ts';
import { FollowCamera } from './player/camera.ts';
import { Crowd, tintFor } from './player/crowd.ts';
import { DAY_SECONDS } from './render/daylight.ts';
import { loadSurfaces, setAnisotropy, setWindowLight, type Surfaces } from './render/surfaces.ts';
import { FightView } from './render/fight.ts';
import { Markers } from './render/markers.ts';
import { PeopleView } from './render/people.ts';
import { View } from './render/view.ts';
import { inSafeZone, type Bustle } from './net/role.ts';
import { goalOf, standings, startNear } from './sim/jobs.ts';
import { World } from './sim/world.ts';
import { FightUi, PASSIVE_REFUSED } from './ui/fightUi.ts';
import { JobUi } from './ui/jobUi.ts';
import { Minimap } from './ui/minimap.ts';
import { RoomUi } from './ui/roomUi.ts';
import type { Ui } from './ui/ui.ts';
import { Voice } from './voice/voice.ts';
import { Fleet, type Vehicle } from './vehicles/fleet.ts';

const VEHICLE_DRAW_DISTANCE = 220;
/** Moving further than this in one frame means being placed somewhere new, not travelling. */
const TELEPORT_DISTANCE = 12;

const flat = (p: Flat): Flat => ({ x: p.x, z: p.z });

export class Game {
  /** True while the simulation is advancing. In a room it keeps going behind the menu. */
  running = false;
  presetName: PresetName;
  readonly online: Online;
  readonly voice: Voice;
  readonly rooms: RoomUi;
  readonly fights: FightView;
  readonly fightUi: FightUi;
  readonly pad: Pad;
  private readonly jobUi: JobUi;
  private readonly map: Minimap;
  private readonly markers: Markers;
  /** Start of a job chosen from the menu. */
  private waypoint: Flat | null = null;
  private route: Flat[] = [];
  private routeLength = 0;
  private routeAt = 0;
  private passed = 0;
  private scoresShown = false;
  private menuOpen = true;
  private readonly crowd: Crowd;
  private readonly clock = new FixedClock();
  private readonly quality: AdaptiveQuality;
  private readonly audio = new GameAudio();
  private readonly background = new BackgroundTicker(() => this.hiddenFrame());
  private readonly shown = new Vector3(Infinity, 0, 0);
  private hostTest: HostTest | null = null;
  private speedTest: { test: SpeedTest; back: { x: number; y: number; z: number; facing: number; hours: number; car: number } } | null = null;
  /** Someone is near the crosshair, so the view turns more finely. */
  private aimed = false;
  private near = -1;
  private wasInCar = -1;
  private reloading = 0;
  private triggered = false;
  private last = 0;
  private statsAt = 0;
  private listAt = 0;
  private frames: number[] = [];

  private constructor(
    private readonly ui: Ui, private readonly settings: Settings, readonly view: View, private readonly surfaces: Surfaces,
    readonly world: World, readonly city: CityView, readonly fleet: Fleet, crowd: (w: World, f: Fleet) => Crowd, readonly people: PeopleView,
    readonly camera: FollowCamera, private readonly controls: Controls, private readonly guess: PresetName, bad: LinkConditions | null,
  ) {
    this.presetName = settings.quality === 'auto' ? settings.autoPreset ?? guess : settings.quality;
    this.quality = new AdaptiveQuality(PRESETS[this.presetName], settings.quality === 'auto');
    this.crowd = crowd(world, fleet);
    // Until someone runs the hosting test, assume desktops host better than phones.
    this.online = new Online(world, [...world.players.values()][0]!, {
      changed: () => this.roomChanged(),
      chat: (line) => this.rooms.line(line),
      voice: (from, news) => this.voice.receive(from, news),
      out: (who, by, cause) => {
        const name = (id: number): { id: number; name: string } => ({ id, name: this.online.nameOf(id) });
        this.fightUi.feed(by ? name(by) : null, name(who), cause);
        if (by === this.online.me.id) this.fightUi.mark(true);
        if (who === this.online.me.id) this.audio.effect('out', null, 0.7);
      },
      result: (r) => this.jobEnded(r),
      notice: (text) => this.rooms.notice(text),
      ended: (reason) => this.rooms.notice(reason),
    }, bad, settings.hostScore ?? (platform.isTouch() ? 25 : 60), this.bustle());
    this.voice = new Voice(this.online, settings, this.audio, { changed: () => this.rooms.refresh(), notice: (text) => this.rooms.notice(text) });
    this.crowd.speaking = this.voice.speaking;
    this.rooms = new RoomUi(ui, settings, this.online, this.voice, {
      entered: () => this.resume(),
      back: () => undefined,
      typing: (on) => {
        this.controls.release();
        this.controls.enabled = !on && !this.menuOpen;
      },
    });
    this.fights = new FightView(view.scene, city.city);
    this.fightUi = new FightUi(ui);
    this.jobUi = new JobUi(ui);
    this.map = new Minimap(ui.get('.map') as HTMLCanvasElement);
    this.markers = new Markers(view.scene);
    this.pad = new Pad(controls, settings, {
      driving: () => this.driving !== null,
      look: (dx, dy) => controls.onLook(dx, dy),
      wheel: (open) => controls.onWheel(open),
      point: (x, y) => this.fightUi.pointWheel(x, y),
      menu: () => this.pause(),
      resume: () => (ui.get('.boot').hidden ? this.resume() : ui.get('.start').click()),
      job: () => this.jobKey(),
      talk: (on) => { if (this.online.room && this.voice.on) this.voice.hold(on && !this.menuOpen); },
    });
    this.applyPreset(this.presetName);
    this.setTime(world.hours);
    this.audio.setVolume(settings.volume);
    this.audio.setCityVolume(settings.cityVolume);
    controls.onJob = () => this.jobKey();
    this.jobUi.onSound = (s) => this.audio.effect(s, null, 0.7);
    this.jobUi.onGiveUp = () => {
      this.online.role.quitJob();
      this.resume();
    };
    this.jobUi.onFind = (n) => {
      this.waypoint = jobPlaces()[n]!.start;
      this.routeAt = 0;
      this.resume();
    };
    controls.onLook = (dx, dy) => {
      if (this.fightUi.wheelOpen && !platform.isTouch()) return this.fightUi.pointWheel(dx * 450, dy * 450);
      const steady = (this.online.me.aiming ? 0.6 : 1) * (this.aimed ? AIM.slow : 1);
      camera.look(dx * steady, dy * steady);
    };
    controls.onWheel = (open, key) => {
      if (!open) this.fightUi.closeWheel(key);
      else if (this.driving || (key && this.fightUi.wheelOpen)) this.fightUi.closeWheel();
      else this.fightUi.openWheel();
    };
    controls.onSlot = (slot) => {
      this.fightUi.dropWheel();
      this.chooseWeapon(slot);
    };
    controls.onClick = () => {
      if (!this.fightUi.wheelOpen) return false;
      this.fightUi.closeWheel();
      return true;
    };
    controls.onPoint = (x, y) => this.fightUi.pointWheel(x, y);
    controls.onCycle = (step) => this.cycleWeapon(step);
    controls.onScores = (show) => (this.scoresShown = show);
    controls.onPassive = () => {
      const c = this.online.me.combat;
      // Asking again during the wait calls it off.
      this.setPassive(c.passiveIn > 0 ? c.passive : !c.passive);
    };
    this.fightUi.onChoose = (slot) => this.chooseWeapon(slot);
    ui.onPassive = (on) => this.setPassive(on);
    ui.onScores = (show) => (this.scoresShown = show);
    ui.onStart = () => {
      // Browsers only allow this straight after a tap.
      if (platform.isTouch() && platform.canFullscreen() && !platform.isInstalled() && !platform.isFullscreen()) void platform.toggleFullscreen().catch(() => undefined);
      this.resume();
      ui.showHelp();
    };
    ui.onResume = () => this.resume();
    ui.onPause = () => this.pause();
    ui.onRespawn = () => {
      if (!this.online.role.respawn()) this.rooms.notice('You can go back to the start after 10 seconds without fighting.');
      this.resume();
    };
    ui.onTime = (hours) => {
      this.setTime(hours);
      this.draw(0, 1);
    };
    ui.onSettings = (key) => this.settingChanged(key);
    ui.get('.host-test').addEventListener('click', () => this.startHostTest());
    ui.get('.speed-test').addEventListener('click', () => this.startSpeedTest(1));
    ui.get('.speed-long').addEventListener('click', () => this.startSpeedTest(9));
    ui.get('.testing').addEventListener('click', () => this.finishSpeedTest(false));
    controls.scale = ui.scale;
    this.quality.limit(settings.saveBattery ? 30 : 0);
    this.listen();
  }

  get player(): CharacterBody {
    return this.online.me.body;
  }
  get driving(): Vehicle | null {
    return this.fleet.vehicles[this.online.me.car] ?? null;
  }
  get avatar(): { clip: string } {
    return this.crowd.avatarOf(this.online.me);
  }

  static async load(canvas: HTMLCanvasElement, ui: Ui, settings: Settings): Promise<Game> {
    const renderer = View.createRenderer(canvas);
    let done = 0;
    const track = async <T>(job: Promise<T>): Promise<T> => {
      const value = await job;
      ui.progress(++done / 6);
      return value;
    };
    const [physics, view, surfaces, courier, light] = await Promise.all([
      track(Physics.create()), track(View.create(renderer)), track(loadSurfaces(renderer)), track(loadCourier()), track(loadCrowd()),
    ]);
    const city = new CityView(view.scene, surfaces);
    addCityColliders(physics, city.city);
    const world = new World(physics, city.city);
    const fleet = new Fleet(view.scene, world.cars, city.city);
    // Collision queries only see colliders after a step.
    physics.step();
    const spawn = city.city.spawns[0]!;
    world.add(1, false);
    const camera = new FollowCamera(view.camera, physics, spawn.yaw + Math.PI);
    const controls = new Controls(canvas, ui.touch, settings);
    const guess = pickPreset(readDeviceHints(renderer.getContext() as WebGL2RenderingContext, platform.isTouch()));
    // A pretend bad network, for testing only: ?debug&lag=75&jitter=20&loss=3
    const q = new URLSearchParams(location.search);
    const bad = q.has('debug') && q.has('lag') ? { delayMs: Number(q.get('lag')), jitterMs: Number(q.get('jitter') ?? 0), loss: Number(q.get('loss') ?? 0) / 100 } : null;
    const game = new Game(ui, settings, view, surfaces, world, city, fleet, (w, f) => new Crowd(view.scene, courier, w, f, (o) => view.prepare(o)), new PeopleView(view.scene, light, courier), camera, controls, guess, bad);
    game.fights.warm(new Vector3(spawn.x, spawn.y + 1, spawn.z));
    game.draw(0, 1);
    await track(view.compile());
    // Draw once behind the menu, so starting to play is instant.
    game.draw(0, 1);
    return game;
  }

  /** Opens the join screen when the page came from an invitation link. */
  openInvite(): void {
    const code = parseCode(/room=([^&]+)/.exec(location.hash)?.[1] ?? '');
    if (code) this.rooms.invite(code);
    // From the shortcut on the installed game's icon.
    else if (new URLSearchParams(location.search).has('friends')) this.ui.get('.boot .with-friends').click();
  }

  get job(): Job | undefined {
    const { me, role } = this.online;
    return role.jobs.find((j) => inJob(j, me.id));
  }

  /** How busy this device can make the city. */
  private bustle(): Bustle {
    const size = { full: 1, light: 0.5, off: 0 }[this.settings.traffic], [cars, people] = platform.isTouch() ? [12, 20] : this.presetName === 'low' ? [15, 26] : [20, 40];
    return { cars: Math.round(cars * size), people: Math.round(people * size) };
  }

  private jobKey(): void {
    const { role, me } = this.online;
    if (this.job || me.combat.knockedOut) return;
    if (this.jobUi.canRetry) role.startJob(true);
    else if (startNear(this.world.where(me)) >= 0) role.startJob(false);
  }

  private jobEnded(r: JobResult): void {
    if (r.who !== this.online.me.id) {
      if (r.end === 'done') this.rooms.notice(`${this.online.nameOf(r.who)} ${r.place ? `finished ${MISSIONS[r.n]!.title}` : `completed ${MISSIONS[r.n]!.title}`}.`);
      return;
    }
    this.waypoint = null;
    this.jobUi.result(r);
    if (r.end === 'done') this.feel(0.4, 180);
  }

  /** Shakes the gamepad, or the phone when there is none. */
  private feel(strength: number, ms: number): void {
    if (this.pad.active) this.pad.rumble(strength, ms);
    else if (this.settings.vibrate) platform.buzz(ms * Math.min(1, strength + 0.15) * 0.6);
  }

  private setPassive(on: boolean): void {
    if (!this.online.role.setPassive(on)) this.rooms.notice(PASSIVE_REFUSED);
    this.ui.showPassive(this.online.me.combat.passive || (on && this.online.me.combat.passiveIn > 0));
  }

  private chooseWeapon(slot: number): void {
    const weapon = WEAPONS[slot - 1];
    if (!weapon || this.driving) return;
    if (owns(this.online.me.combat, weapon)) this.controls.choose(slot);
    else this.rooms.notice(`You have not found a ${weapon} yet. Look for one lying in the city.`);
  }

  private cycleWeapon(step: number): void {
    const c = this.online.me.combat, now = WEAPONS.indexOf(c.weapon);
    for (let i = 1; i <= WEAPONS.length; i++) {
      const n = (now + step * i + WEAPONS.length * 4) % WEAPONS.length;
      if (owns(c, WEAPONS[n]!)) return this.controls.choose(n + 1);
    }
  }

  resume(): void {
    void this.audio.unlock();
    this.menuOpen = false;
    this.controls.enabled = true;
    void platform.keepAwake(true);
    if (!platform.isTouch()) this.controls.lockPointer();
    this.ui.show('play');
    this.run();
  }

  private run(): void {
    if (this.running) return;
    this.running = true;
    this.quality.reset();
    this.last = performance.now();
    requestAnimationFrame(this.frame);
  }

  pause(): void {
    if (this.speedTest) return this.finishSpeedTest(false);
    if (this.menuOpen) return;
    this.menuOpen = true;
    this.controls.enabled = false;
    this.controls.release();
    if (document.pointerLockElement) document.exitPointerLock();
    this.fightUi.hide();
    this.jobUi.hide();
    this.jobUi.list(this.job !== undefined);
    const c = this.online.me.combat;
    this.ui.showPassive(c.passive !== c.passiveIn > 0);
    this.ui.showTime(this.world.hours);
    this.ui.testResult('');
    this.rooms.refresh();
    this.ui.show('pause');
    // Other people are still playing, so a room never stops for one menu.
    if (!this.online.room) this.halt();
  }

  private halt(): void {
    this.running = false;
    this.audio.pause();
    void platform.keepAwake(false);
  }

  private roomChanged(): void {
    const { room } = this.online;
    if (!room) this.voice.disable();
    this.rooms.refresh();
    if (room) {
      // Joining a friend matters more than finishing the test.
      this.hostTest?.finish(this.presetName);
      this.hostTest = null;
      this.run();
      if (document.hidden) this.background.start();
    } else {
      this.background.stop();
      if (this.menuOpen && !this.hostTest) this.halt();
    }
  }

  setTime(hours: number): void {
    this.world.hours = hours;
    this.view.setTime(hours, 0, true);
  }

  private startHostTest(): void {
    if (this.hostTest || this.online.room) return;
    this.hostTest = new HostTest(this.world, this.online.me);
    this.ui.testResult('Pretending that 7 friends are driving in your room. This takes 20 seconds…');
    this.run();
  }

  private finishHostTest(): void {
    const { summary, score } = this.hostTest!.finish(this.presetName);
    this.hostTest = null;
    this.settings.hostScore = score;
    saveSettings(this.settings);
    this.online.setFit(score);
    this.ui.testResult(summary);
    if (this.menuOpen) this.halt();
  }

  /** Goes round the city by itself, measuring how fast it is drawn. @param rounds One takes about half a minute. */
  private startSpeedTest(rounds: number): void {
    if (this.speedTest || this.hostTest || this.online.room) return;
    const { me } = this.online, at = this.world.where(me), y = groundHeight(at.z) + 0.2;
    this.speedTest = { test: new SpeedTest(rounds), back: { x: at.x, y, z: at.z, facing: me.body.state.facing, hours: this.world.hours, car: me.car } };
    if (me.car >= 0) this.world.exit(me, true);
    this.resume();
    this.controls.enabled = false;
    this.ui.clear(true);
  }

  /** @param complete False when it was stopped early, so there is nothing to report. */
  private finishSpeedTest(complete: boolean): void {
    const { speedTest } = this;
    if (!speedTest) return;
    this.speedTest = null;
    const { back, test } = speedTest, { me } = this.online, canvas = this.view.renderer.domElement;
    me.body.teleport(back, back.facing);
    me.combat.health = Math.max(me.combat.health, 1);
    if (back.car >= 0 && !this.world.driverOf(back.car) && !this.world.cars[back.car]!.gone) this.world.seat(me, back.car);
    this.setTime(back.hours);
    this.ui.clear(false);
    this.ui.testing('');
    this.pause();
    if (!complete) return this.ui.testResult('The speed test was stopped.');
    const { gpu } = readDeviceHints(this.view.renderer.getContext() as WebGL2RenderingContext, false);
    this.ui.testResult(test.report(this.settings.saveBattery ? 30 : PRESETS[this.presetName].targetFps, `Quality ${this.presetName}, scale ${this.quality.scale.toFixed(2)}`, {
      gpu, screen: `drawn at ${canvas.width}x${canvas.height}`, browser: navigator.userAgent,
    }), true);
  }

  /** Puts the player and the camera where the speed test wants them. */
  private tour(ms: number): void {
    const { speedTest: t, online: { me }, camera } = this;
    if (!t) return;
    const at = t.test.frame(ms);
    if (!at) return this.finishSpeedTest(true);
    me.body.teleport({ x: at.x, y: groundHeight(at.z) + 0.2, z: at.z }, at.yaw + Math.PI);
    this.world.hours = at.hours;
    camera.yaw = at.yaw;
    camera.pitch = -0.08;
    this.ui.testing(`${at.name}. ${t.test.secondsLeft} seconds left. Tap to stop.`);
  }

  private listen(): void {
    addEventListener('keydown', (e) => {
      if (e.code === 'Escape' && !this.menuOpen) this.pause();
      if ((e.code === 'KeyT' || e.code === 'Enter') && this.controls.enabled && this.online.room) {
        // Stops the key itself from being typed into the message.
        e.preventDefault();
        this.rooms.talk();
      }
      if (!this.online.room || e.repeat || e.ctrlKey || e.metaKey || (e.target as Element | null)?.matches?.('input:not([type=range], [type=checkbox]), select, textarea')) return;
      if (e.code === 'KeyB') {
        if (this.voice.on) this.voice.hold(true);
        else this.rooms.notice(this.settings.chat === 'child' ? 'Voice chat is off for players under 13.' : 'Voice chat is off. Turn it on from the menu.');
      }
      if (e.code === 'KeyN' && this.voice.on) this.rooms.voiceUi.switchChannel();
    });
    addEventListener('keyup', (e) => { if (e.code === 'KeyB' && this.settings.voiceMode === 'push') this.voice.hold(false); });
    addEventListener('blur', () => this.voice.release());
    for (const type of ['pointerup', 'keyup'] as const) addEventListener(type, () => {
      this.voice.wake();
      // A gamepad press may start the game, but only a tap, click or key may start sound.
      if (!this.menuOpen) void this.audio.unlock();
    });
    platform.onBack(() => {
      const open = [...document.querySelectorAll<HTMLElement>('.screen:not(.boot, .pause)')].filter((s) => !s.hidden).at(-1);
      const close = open?.querySelector<HTMLElement>('.later, .cancel, .close, .back');
      if (close) close.click();
      else if (!this.menuOpen) this.pause();
      else if (this.ui.get('.boot').hidden) this.resume();
      else return false;
      return true;
    });
    // The browser takes Esc for itself while the pointer is locked, so watch the lock too.
    document.addEventListener('pointerlockchange', () => {
      if (!document.pointerLockElement && this.controls.enabled) this.pause();
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        // The browser lets the screen dim again whenever the page is left.
        if (this.running) void platform.keepAwake(true);
        this.background.stop();
        this.last = performance.now();
        return;
      }
      this.pause();
      this.voice.release();
      this.audio.pause();
      if (this.online.room) this.background.start();
    });
    // Tell the room at once, rather than leaving a motionless courier behind.
    addEventListener('pagehide', () => this.online.room?.leave());
    addEventListener('resize', () => {
      this.controls.scale = this.ui.scale;
      this.quality.reset();
      if (!this.running) this.draw(0, 1);
    });
    this.view.renderer.domElement.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.pause();
      this.online.leave();
      this.ui.fail('The graphics driver stopped responding. Reload the page to continue.');
    });
  }

  private tick(raw: InputFrame): void {
    const { world, online } = this;
    const { me } = online;
    world.hours = (world.hours + (TICK_DT / DAY_SECONDS) * 24) % 24;
    this.hostTest?.tick(online.role.walkers);
    online.tick(this.menuOpen ? { ...emptyInput(), yaw: raw.yaw } : raw);
    this.voice.update(performance.now(), this.camera.yaw);
    if (document.hidden) return;
    const { driving } = this;
    if (driving) {
      const hit = driving.body.impact;
      if (hit > 2.5) {
        this.audio.play('impact', Math.min(1, hit / 14));
        this.feel(hit / 12, 160);
      }
      this.near = -1;
      return;
    }
    this.near = world.nearestCar(me.body.position);
    const c = me.combat;
    if (c.reload > 0 && this.reloading === 0) this.audio.effect('reload', null, 0.6);
    this.reloading = c.reload;
    if (raw.fire && !this.triggered && isGun(c.weapon) && c.reload === 0 && (c.weapon === 'pistol' ? c.pistolAmmo : c.rifleAmmo) === 0 && c.cooldown === 0) this.audio.effect('empty', null, 0.6);
    this.triggered = raw.fire;
    if (me.body.jumped) this.audio.play('jump', 0.5);
    if (me.body.landingSpeed > 2) this.audio.play('land', Math.min(1, me.body.landingSpeed / 10));
  }

  /** Keeps the room going while nobody can see this page. */
  private hiddenFrame(): void {
    if (!document.hidden || !this.running) return;
    const now = performance.now();
    const dt = Math.min((now - this.last) / 1000, 0.1);
    this.last = now;
    this.clock.advance(dt * this.online.role.rate, () => this.tick(emptyInput()));
    // Nobody is there to see or hear these.
    this.online.role.takeEffects();
  }

  private readonly frame = (now: number): void => {
    if (!this.running) return;
    requestAnimationFrame(this.frame);
    if (document.hidden) return;
    const ms = Math.max(0, now - this.last);
    // Skips every other frame on an ordinary screen, and more on faster ones.
    if (this.settings.saveBattery && ms < 1000 / 30 - 4) return;
    this.last = now;

    const change = this.hostTest ? null : this.quality.sample(ms);
    if (change && 'scale' in change) this.view.setScale(change.scale);
    else if (change) {
      this.settings.autoPreset = change.preset;
      saveSettings(this.settings);
      this.applyPreset(change.preset);
    }

    const dt = Math.min(ms / 1000, 0.1);
    const started = performance.now();
    const alpha = this.clock.advance(dt * this.online.role.rate, () => this.tick(this.controls.read(this.camera.yaw, this.camera.pitch)));
    this.aimed = false;
    if (this.settings.aimHelp && (platform.isTouch() || this.pad.active)) this.assist(dt);
    if (this.hostTest?.frame(performance.now() - started, ms)) this.finishHostTest();
    this.tour(ms);
    if (!this.running) return;
    this.view.setTime(this.world.hours, dt);

    const { driving, player } = this;
    if (driving) {
      const { body } = driving;
      this.audio.setSteps(0);
      this.audio.setEngine({ speed: body.speed, throttle: this.online.me.drive.throttle, slip: body.slip });
    } else {
      if (this.wasInCar >= 0) this.audio.setEngine(null);
      this.audio.setSteps(player.state.grounded ? Math.hypot(player.state.vx, player.state.vz) : 0);
    }
    this.wasInCar = this.online.me.car;
    this.streetSounds();
    this.draw(dt, alpha);
    if (!this.menuOpen) this.hud(dt);
    this.rooms.voiceUi.update(this.menuOpen);
    if (this.menuOpen && this.online.room && now - this.listAt > 2000) {
      this.listAt = now;
      this.rooms.refreshPings();
    }
    this.updateStats(ms, now);
  };

  private hud(dt: number): void {
    const { online, driving, fightUi } = this, { me, role } = online;
    const pad = this.pad.active;
    this.controls.driving = driving !== null;
    this.ui.get('.arms').classList.toggle('on', fightUi.wheelOpen);
    this.ui.showScoresButton(online.room !== null, this.scoresShown);
    this.ui.hud(me.combat.knockedOut ? null : this.world.cars[this.near]?.spec.name ?? null, driving ? Math.abs(driving.body.speed) * 3.6 : null, isGun(me.combat.weapon), pad ? 'Y' : 'F');
    this.jobHud(dt, pad ? 'D-pad up' : platform.isTouch() ? '' : 'E');
    fightUi.know(me.combat);
    fightUi.update({ combat: me.combat, driving: driving !== null, aiming: me.aiming, safe: inSafeZone(this.world, me), pvp: role.pvp, inRoom: online.room !== null }, dt);
    fightUi.scores(this.scoresShown && online.room ? role.scoreList.map((s) => ({ ...s, name: online.nameOf(s.id) })) : null);
  }

  /** Where the player is heading, how their job goes, and the map. */
  private jobHud(dt: number, key: string): void {
    const { online: { me, role, room }, world, job, camera } = this, now = performance.now(), at = world.where(me), car = world.cars[me.car];
    const racer = job?.racers.find((r) => r.id === me.id), goal = job && job.phase !== 'gather' ? goalOf(job, me.id) : job ? null : this.waypoint;
    if (racer && racer.next > this.passed) this.audio.effect('gate', null, 0.6);
    if (job && !racer && job.stage > this.passed) this.audio.effect('gate', null, 0.7);
    this.passed = racer?.next ?? job?.stage ?? 0;
    if (!job && this.waypoint && Math.hypot(at.x - this.waypoint.x, at.z - this.waypoint.z) < 8) this.waypoint = null;
    if (now > this.routeAt) {
      this.routeAt = now + 400;
      this.route = [];
      if (goal) {
        // At speed, do not suggest turning round.
        const { a, b } = nearestRoad(at), found = route(at, goal, car && Math.abs(car.speed) > 6 ? this.aheadOf(a, b, car.yaw) : -1);
        this.route = [{ x: at.x, z: at.z }, ...found.points, goal];
        this.routeLength = found.length;
      }
    }
    const near = job || me.combat.knockedOut ? -1 : startNear(at), where = (r: { id: number; car: number }): Flat => { const p = world.players.get(r.id); return p ? world.where(p) : world.cars[r.car]?.position ?? { x: 0, z: 0 }; };
    this.jobUi.update({
      job, left: job ? (job.end - role.time) / 60 : 0, metres: goal ? Math.max(this.routeLength, Math.hypot(goal.x - at.x, goal.z - at.z)) : null, vehicle: car?.kind ?? null,
      position: job && racer && job.phase === 'run' ? standings(job, where).indexOf(racer) + 1 : 0, next: racer?.next ?? 0, near, joining: near >= 0 && role.jobs.some((j) => j.n === near && j.phase === 'gather'), key,
    });
    const others = world.people.filter((p) => p !== me);
    this.map.draw({
      me: { x: at.x, z: at.z, yaw: car ? car.yaw : me.body.state.facing }, look: camera.yaw, speed: car?.speed ?? 0,
      friends: room ? others.map((p) => ({ ...flat(world.where(p)), colour: `#${tintFor(p.id).toString(16).padStart(6, '0')}` })) : [],
      rivals: [...world.players.values()].filter((p) => isRival(p.id) && !p.combat.knockedOut).map((p) => flat(world.where(p))),
      cars: world.cars.filter((c) => c.npc && !c.gone).map((c) => flat(c.position)),
      racers: job ? job.racers.filter((r) => r.id === 0 && !r.place && world.cars[r.car]?.npc).map((r) => flat(where(r))) : [],
      goal, route: this.route, jobs: !job,
    }, dt);
  }

  /** The junction in front of a car, of the two at the ends of its road. */
  private aheadOf(a: number, b: number, yaw: number): number {
    const { junctions } = streets(), p = junctions[a]!, q = junctions[b]!;
    return (q.x - p.x) * Math.sin(yaw) + (q.z - p.z) * Math.cos(yaw) > 0 ? b : a;
  }

  /** The town by day, crickets by night, waves by the harbour, and cars going past. */
  private streetSounds(): void {
    const { hours, cars } = this.world, day = Math.max(0, Math.min(1, Math.min(hours - 5.5, 21.5 - hours) / 2)), { x, z } = this.shown;
    const sea = Math.max(0, Math.min(1, (z - 250) / 150)), green = Math.hypot(x - 32, z - 56) < 90 || z < -200 ? 1 : 0.45;
    this.audio.surround(0.35 + day * 0.65, (1 - day) * green * (1 - sea * 0.7), sea);
    const { me } = this.online, driven = new Set([...this.world.players.values()].map((p) => p.car));
    this.audio.setPassing(cars.flatMap((c, i) => (i !== me.car && !c.gone && (c.npc || driven.has(i)) ? [{ car: i, at: c.position, speed: c.speed }] : [])));
  }

  /** Slows the view near a target and, while aiming or firing, draws it gently there. Only for thumbs. */
  private assist(dt: number): void {
    const { online: { me, role }, camera, world } = this;
    if (this.menuOpen || me.car >= 0 || !isGun(me.combat.weapon)) return;
    const from = world.muzzleLine(me, camera.yaw);
    const points = combatPlaces().targets.filter((_, i) => (role.targets >>> i) & 1).map((t) => ({ x: t.x, y: t.y + TARGET.y, z: t.z }));
    for (const p of world.players.values()) {
      if (!role.pvp && !isRival(p.id)) continue;
      const { x, y, z } = p.body.position, c = p.combat;
      if (p !== me && p.car < 0 && !c.knockedOut && !c.passive && !c.protection) points.push({ x, y: y + BODY.height * 0.65, z });
    }
    const found = nearestAim(from, camera.yaw, camera.pitch, points, (way, far) => world.physics.ray(from, way, far, true) >= far - 0.3);
    if (!found) return;
    this.aimed = true;
    if (!me.aiming && !me.combat.triggerHeld) return;
    const pull = 1 - Math.exp(-AIM.pull * dt);
    camera.yaw += found.turn * pull;
    camera.pitch += found.lift * pull;
  }

  /** Shows and plays everything that happened in fights since the last frame. */
  private playEffects(): void {
    const { online: { me, role }, crowd, audio, fights, world } = this;
    for (const e of role.takeEffects()) {
      const at = new Vector3(e.x, e.y, e.z), by = world.players.get(e.by), mine = e.by === me.id, where = mine ? null : at;
      if (e.kind === 'shot' && by && isGun(e.weapon)) {
        const avatar = crowd.avatarOf(by);
        avatar.shot();
        const { x, y, z } = by.body.position, chest = new Vector3(x, y + 1.35, z), muzzle = avatar.muzzle() ?? chest;
        fights.shot(muzzle.distanceTo(chest) < 2 ? muzzle : chest, at, !e.target && e.amount < Math.min(255, GUNS[e.weapon].range) - 0.1);
        audio.effect(e.weapon, mine ? null : muzzle, mine ? 0.5 : 0.9, 22);
        if (mine) {
          this.camera.kick(GUNS[e.weapon].kick);
          this.feel(e.weapon === 'rifle' ? 0.25 : 0.4, 70);
        }
      }
      if (e.kind === 'strike' && by) {
        crowd.avatarOf(by).strike(STRIKE_NAMES[e.strike] ?? 'jab');
        audio.effect('swing', where, 0.7, 7);
      }
      if (e.kind === 'hurt') this.showHurt(e, at);
      if (e.kind === 'honk') audio.effect('horn', at, 0.6, 14);
      if (e.kind === 'target') {
        audio.effect('ding', where, 0.8, 14);
        fights.hit(at, true);
        if (mine) this.fightUi.mark(false);
      }
      if (e.kind === 'pickup') {
        audio.effect('pickup', where, 0.7, 6);
        fights.sparkle(at);
      }
    }
  }

  private showHurt(e: Effect, at: Vector3): void {
    const { online: { me }, crowd, audio, fights, world } = this;
    const victim = world.players.get(e.target), by = world.players.get(e.by);
    if (victim && by) {
      const a = world.where(victim), b = world.where(by), push = new Vector3(a.x - b.x, 0, a.z - b.z).normalize();
      crowd.avatarOf(victim).flinch(push.multiplyScalar(e.strike === 9 ? 6 : isGun(e.weapon) ? 1.8 : 3.2).setY(e.strike === 9 ? 2.5 : 0.8));
    }
    fights.hit(at, !isGun(e.weapon));
    if (!isGun(e.weapon)) audio.effect(e.weapon === 'bat' ? 'crack' : 'thud', e.target === me.id || e.by === me.id ? null : at, 0.8, 8);
    if (e.by === me.id && e.target) this.fightUi.mark(false);
    if (e.target !== me.id) return;
    audio.effect('hurt', null, 0.7);
    this.feel(0.7, 140);
    if (!by) return this.fightUi.hurt(e.amount, null);
    const a = world.where(me), b = world.where(by);
    this.fightUi.hurt(e.amount, wrapAngle(this.camera.yaw - Math.atan2(a.x - b.x, a.z - b.z)));
  }

  private draw(dt: number, alpha: number): void {
    const { view, city, camera, online, driving, player } = this;
    const { lamps } = view.daylight;
    const driven = new Set([...this.world.players.values()].map((p) => p.car));
    this.fleet.render(alpha, driven, online.me.car, lamps, view.camera.position, VEHICLE_DRAW_DISTANCE, PRESETS[this.presetName].carDetail);
    // Weapons in hand must be up to date before shots are drawn from them.
    this.crowd.render(alpha, dt, online.me, new Map([...online.roster.map((r) => [r.id, r.name] as const), ...[...this.world.players.keys()].filter(isRival).map((id) => [id, 'Rival'] as const)]), view.camera.position);
    this.people.update(dt, online.role.walkers, this.fleet, view.camera.position);
    const before = this.shown.clone();
    if (driving) {
      this.shown.copy(driving.model.root.position);
      this.moved(before, driving.body.yaw);
      camera.updateVehicle(this.shown, driving.body, dt);
      const nose = new Vector3(0, 0, 1).applyQuaternion(driving.model.root.quaternion);
      view.headlight.position.copy(this.shown).addScaledVector(nose, driving.body.spec.length / 2 + 0.1);
      view.headlight.target.position.copy(view.headlight.position).addScaledVector(nose, 12).y -= 0.9;
    } else {
      const { previous: a, position: b, offset: o } = player;
      this.shown.set(a.x + (b.x - a.x) * alpha + o.x, a.y + (b.y - a.y) * alpha + o.y, a.z + (b.z - a.z) * alpha + o.z);
      this.moved(before, player.state.facing);
      camera.update(this.shown, player, online.me.aiming, dt);
      if (camera.insidePlayer) this.crowd.avatarOf(online.me).root.visible = false;
    }
    this.audio.listen(view.camera.position, camera.yaw);
    this.playEffects();
    const { job } = this, racer = job?.racers.find((r) => r.id === online.me.id);
    this.markers.update(dt, view.camera.position, job, racer?.next ?? 0, this.waypoint ? { ...this.waypoint, y: groundHeight(this.waypoint.z) } : null);
    this.fights.update(dt, view.camera.position, view.renderer.domElement.height, online.role, this.world.cars);
    view.headlight.intensity = driving ? lamps * 420 : 0;
    setWindowLight(this.surfaces, lamps);
    city.props.lampGlow.emissiveIntensity = lamps * 5;
    this.lightLamps();
    city.update(this.shown.x, this.shown.z);
    view.follow(this.shown);
    view.render(dt);
  }

  /** Turns the camera and loads the streets after being placed somewhere else. */
  private moved(from: Vector3, facing: number): void {
    if (from.distanceTo(this.shown) < TELEPORT_DISTANCE) return;
    this.camera.yaw = facing + Math.PI;
    this.city.preload(this.shown.x, this.shown.z, Math.min(200, PRESETS[this.presetName].viewDistance));
  }

  private lightLamps(): void {
    const n = this.view.lampCount;
    if (n === 0 || this.view.daylight.lamps === 0) return this.view.setLampPositions([]);
    const { x, z } = this.shown;
    const near = this.city.lamps.filter((p) => Math.abs(p.x - x) < 60 && Math.abs(p.z - z) < 60).sort((a, b) => Math.hypot(a.x - x, a.z - z) - Math.hypot(b.x - x, b.z - z)).slice(0, n);
    // The bulb hangs at the end of the arm, which points along the lamp's own +X.
    this.view.setLampPositions(near.map((p) => new Vector3(p.x + Math.cos(p.yaw) * 1.5, p.y + 5.9, p.z - Math.sin(p.yaw) * 1.5)));
  }

  private applyPreset(name: PresetName): void {
    this.presetName = name;
    this.view.applyPreset(PRESETS[name]);
    this.city.setDistances(PRESETS[name].viewDistance);
    const { x, z } = this.driving?.body.position ?? this.player.position;
    this.city.preload(x, z, Math.min(200, PRESETS[name].viewDistance));
    setAnisotropy(this.surfaces, PRESETS[name].anisotropy);
    this.quality.setPreset(PRESETS[name]);
    this.online.setBustle(this.bustle());
  }

  private settingChanged(key: keyof Settings): void {
    if (key === 'volume') this.audio.setVolume(this.settings.volume);
    if (key === 'cityVolume') this.audio.setCityVolume(this.settings.cityVolume);
    if (key === 'buttonSize' || key === 'leftHanded') {
      this.ui.layout();
      this.controls.scale = this.ui.scale;
    }
    if (key === 'saveBattery') this.quality.limit(this.settings.saveBattery ? 30 : 0);
    if (key === 'vibrate' && this.settings.vibrate) platform.buzz(60);
    if (key === 'traffic') this.online.setBustle(this.bustle());
    if (key === 'voiceVolume') this.voice.setVolume();
    if (key === 'voiceMode') {
      this.voice.release();
      this.rooms.voiceUi.refresh();
    }
    if (key === 'quality') {
      const auto = this.settings.quality === 'auto';
      if (auto) this.settings.autoPreset = null;
      this.quality.setCanChangePreset(auto);
      this.applyPreset(this.settings.quality === 'auto' ? this.guess : this.settings.quality);
      this.draw(0, 1);
    }
    saveSettings(this.settings);
  }

  private updateStats(ms: number, now: number): void {
    this.frames.push(ms);
    if (now - this.statsAt < 500) return;
    const sorted = this.frames.sort((a, b) => a - b);
    const average = sorted.reduce((s, v) => s + v, 0) / sorted.length;
    const worst = sorted[Math.floor(sorted.length * 0.95)] ?? average;
    this.frames = [];
    this.statsAt = now;
    if (!this.settings.showStats) return;
    const { view } = this;
    this.ui.stats(`${(1000 / average).toFixed(0)} fps  worst 5%: ${worst.toFixed(1)} ms
${this.presetName}, scale ${this.quality.scale.toFixed(2)}, ${view.renderer.domElement.width}x${view.renderer.domElement.height}
${view.drawCalls} draws  ${(view.triangles / 1000).toFixed(0)}k triangles  ${this.city.loaded} chunks${this.networkStats()}`);
  }

  private networkStats(): string {
    const { role, room, pings } = this.online;
    if (!room) return '';
    const open = [...room.links.values()].filter((l) => l.open).length;
    if (role instanceof ClientRole) return `\nclient of ${role.hostId}, ${pings.get(role.hostId) ?? '?'} ms, others shown ${role.playout.delayMs.toFixed(0)} ms late, corrected ${(role.correction * 100).toFixed(1)} cm`;
    return `\nhost, ${open} connected`;
  }
}
