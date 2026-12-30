import { Vector3 } from 'three';
import { emptyInput, FixedClock, parseCode, TICK_DT, type InputFrame } from '@calder/shared';
import { GameAudio } from './audio/audio.ts';
import { addCityColliders, CityView } from './city/cityView.ts';
import { platform } from './core/platform.ts';
import { AdaptiveQuality, pickPreset, PRESETS, readDeviceHints, type PresetName } from './core/quality.ts';
import { saveSettings, type Settings } from './core/settings.ts';
import { BackgroundTicker } from './core/ticker.ts';
import { Controls } from './input/controls.ts';
import { ClientRole } from './net/client.ts';
import { HostTest } from './net/hostTest.ts';
import type { LinkConditions } from './net/link.ts';
import { Online } from './net/online.ts';
import { Physics, type CharacterBody } from './physics/physics.ts';
import { loadCourier } from './player/avatar.ts';
import { FollowCamera } from './player/camera.ts';
import { Crowd } from './player/crowd.ts';
import { DAY_SECONDS } from './render/daylight.ts';
import { loadSurfaces, setAnisotropy, setWindowLight, type Surfaces } from './render/surfaces.ts';
import { View } from './render/view.ts';
import { World } from './sim/world.ts';
import { RoomUi } from './ui/roomUi.ts';
import type { Ui } from './ui/ui.ts';
import { Fleet, type Vehicle } from './vehicles/fleet.ts';

const VEHICLE_DRAW_DISTANCE = 220;
/** Moving further than this in one frame means being placed somewhere new, not travelling. */
const TELEPORT_DISTANCE = 12;

export class Game {
  /** True while the simulation is advancing. In a room it keeps going behind the menu. */
  running = false;
  presetName: PresetName;
  readonly online: Online;
  readonly rooms: RoomUi;
  private menuOpen = true;
  private readonly crowd: Crowd;
  private readonly clock = new FixedClock();
  private readonly quality: AdaptiveQuality;
  private readonly audio = new GameAudio();
  private readonly background = new BackgroundTicker(() => this.hiddenFrame());
  private readonly shown = new Vector3(Infinity, 0, 0);
  private hostTest: HostTest | null = null;
  private near = -1;
  private wasInCar = -1;
  private last = 0;
  private statsAt = 0;
  private listAt = 0;
  private frames: number[] = [];

  private constructor(
    private readonly ui: Ui, private readonly settings: Settings, readonly view: View, private readonly surfaces: Surfaces,
    readonly world: World, readonly city: CityView, readonly fleet: Fleet, crowd: (w: World, f: Fleet) => Crowd,
    readonly camera: FollowCamera, private readonly controls: Controls, private readonly guess: PresetName, bad: LinkConditions | null,
  ) {
    this.presetName = settings.quality === 'auto' ? settings.autoPreset ?? guess : settings.quality;
    this.quality = new AdaptiveQuality(PRESETS[this.presetName], settings.quality === 'auto');
    this.crowd = crowd(world, fleet);
    // Until someone runs the hosting test, assume desktops host better than phones.
    this.online = new Online(world, [...world.players.values()][0]!, {
      changed: () => this.roomChanged(),
      chat: (line) => this.rooms.line(line),
      notice: (text) => this.rooms.notice(text),
      ended: (reason) => this.rooms.notice(reason),
    }, bad, settings.hostScore ?? (platform.isTouch() ? 25 : 60));
    this.rooms = new RoomUi(ui, settings, this.online, {
      entered: () => this.resume(),
      back: () => undefined,
      typing: (on) => {
        this.controls.release();
        this.controls.enabled = !on && !this.menuOpen;
      },
    });
    this.applyPreset(this.presetName);
    this.setTime(world.hours);
    this.audio.setVolume(settings.volume);
    controls.onLook = (dx, dy) => camera.look(dx, dy);
    ui.onStart = () => {
      this.resume();
      ui.showHelp();
    };
    ui.onResume = () => this.resume();
    ui.onPause = () => this.pause();
    ui.onRespawn = () => {
      this.online.role.respawn();
      this.resume();
    };
    ui.onTime = (hours) => {
      this.setTime(hours);
      this.draw(0, 1);
    };
    ui.onSettings = (key) => this.settingChanged(key);
    ui.get('.host-test').addEventListener('click', () => this.startHostTest());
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
      ui.progress(++done / 5);
      return value;
    };
    const [physics, view, surfaces, courier] = await Promise.all([
      track(Physics.create()), track(View.create(renderer)), track(loadSurfaces(renderer)), track(loadCourier()),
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
    const game = new Game(ui, settings, view, surfaces, world, city, fleet, (w, f) => new Crowd(view.scene, courier, w, f), camera, controls, guess, bad);
    await track(view.compile());
    // Draw once behind the menu, so starting to play is instant.
    game.draw(0, 1);
    return game;
  }

  /** Opens the join screen when the page came from an invitation link. */
  openInvite(): void {
    const code = parseCode(/room=([^&]+)/.exec(location.hash)?.[1] ?? '');
    if (code) this.rooms.invite(code);
  }

  resume(): void {
    void this.audio.unlock();
    this.menuOpen = false;
    this.controls.enabled = true;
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
    if (this.menuOpen) return;
    this.menuOpen = true;
    this.controls.enabled = false;
    this.controls.release();
    if (document.pointerLockElement) document.exitPointerLock();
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
  }

  private roomChanged(): void {
    this.rooms.refresh();
    const { room } = this.online;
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

  private listen(): void {
    addEventListener('keydown', (e) => {
      if (e.code === 'Escape' && !this.menuOpen) this.pause();
      if ((e.code === 'KeyT' || e.code === 'Enter') && this.controls.enabled && this.online.room) {
        // Stops the key itself from being typed into the message.
        e.preventDefault();
        this.rooms.talk();
      }
    });
    // The browser takes Esc for itself while the pointer is locked, so watch the lock too.
    document.addEventListener('pointerlockchange', () => {
      if (!document.pointerLockElement && this.controls.enabled) this.pause();
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        this.background.stop();
        this.last = performance.now();
        return;
      }
      this.pause();
      this.audio.pause();
      if (this.online.room) this.background.start();
    });
    // Tell the room at once, rather than leaving a motionless courier behind.
    addEventListener('pagehide', () => this.online.room?.leave());
    addEventListener('resize', () => {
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
    this.hostTest?.tick();
    online.tick(this.menuOpen ? { ...emptyInput(), yaw: raw.yaw } : raw);
    if (document.hidden) return;
    const { driving } = this;
    if (driving) {
      const hit = driving.body.impact;
      if (hit > 2.5) this.audio.play('impact', Math.min(1, hit / 14));
      this.near = -1;
      return;
    }
    this.near = world.nearestCar(me.body.position);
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
  }

  private readonly frame = (now: number): void => {
    if (!this.running) return;
    requestAnimationFrame(this.frame);
    if (document.hidden) return;
    const ms = Math.max(0, now - this.last);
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
    const alpha = this.clock.advance(dt * this.online.role.rate, () => this.tick(this.controls.read(this.camera.yaw)));
    if (this.hostTest?.frame(performance.now() - started, ms)) this.finishHostTest();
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
    this.draw(dt, alpha);
    if (!this.menuOpen) this.ui.hud(this.world.cars[this.near]?.spec.name ?? null, driving ? Math.abs(driving.body.speed) * 3.6 : null);
    if (this.menuOpen && this.online.room && now - this.listAt > 2000) {
      this.listAt = now;
      this.rooms.refreshPings();
    }
    this.updateStats(ms, now);
  };

  private draw(dt: number, alpha: number): void {
    const { view, city, camera, online, driving, player } = this;
    const { lamps } = view.daylight;
    const driven = new Set([...this.world.players.values()].map((p) => p.car));
    this.fleet.render(alpha, driven, online.me.car, lamps, view.camera.position, VEHICLE_DRAW_DISTANCE);
    this.crowd.render(alpha, dt, online.me, new Map(online.roster.map((r) => [r.id, r.name])), view.camera.position);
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
      camera.update(this.shown, player, dt);
      if (camera.insidePlayer) this.crowd.avatarOf(online.me).root.visible = false;
    }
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
  }

  private settingChanged(key: keyof Settings): void {
    if (key === 'volume') this.audio.setVolume(this.settings.volume);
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
