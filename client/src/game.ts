import { Vector3 } from 'three';
import { CITY, FixedClock, sanitizeInput, type DriveInput, type InputFrame } from '@calder/shared';
import { GameAudio } from './audio/audio.ts';
import { addCityColliders, CityView } from './city/cityView.ts';
import { platform } from './core/platform.ts';
import { AdaptiveQuality, pickPreset, PRESETS, readDeviceHints, type PresetName } from './core/quality.ts';
import { saveSettings, type Settings } from './core/settings.ts';
import { Controls } from './input/controls.ts';
import { CharacterBody, Physics } from './physics/physics.ts';
import { RIDE_HEIGHT } from './physics/vehicleBody.ts';
import { Avatar, loadCourier } from './player/avatar.ts';
import { FollowCamera } from './player/camera.ts';
import { DAY_SECONDS } from './render/daylight.ts';
import { loadSurfaces, setAnisotropy, setWindowLight, type Surfaces } from './render/surfaces.ts';
import { View } from './render/view.ts';
import type { Ui } from './ui/ui.ts';
import { Fleet, type Vehicle } from './vehicles/fleet.ts';

const IDLE: DriveInput = { throttle: 0, steer: 0, handbrake: false };
/** Leaving a car is only allowed below this speed, in m/s. */
const EXIT_SPEED = 6;
const VEHICLE_DRAW_DISTANCE = 220;

export class Game {
  running = false;
  presetName: PresetName;
  driving: Vehicle | null = null;
  hours = 10;
  private readonly clock = new FixedClock();
  private readonly quality: AdaptiveQuality;
  private readonly audio = new GameAudio();
  private readonly shown = new Vector3();
  private drive: DriveInput = IDLE;
  private near: Vehicle | null = null;
  private last = 0;
  private statsAt = 0;
  private frames: number[] = [];
  private jumped = false;

  private constructor(
    private readonly ui: Ui, private readonly settings: Settings, readonly view: View, private readonly surfaces: Surfaces,
    private readonly physics: Physics, readonly city: CityView, readonly fleet: Fleet, readonly player: CharacterBody,
    readonly avatar: Avatar, readonly camera: FollowCamera, private readonly controls: Controls, private readonly guess: PresetName,
  ) {
    this.presetName = settings.quality === 'auto' ? settings.autoPreset ?? guess : settings.quality;
    this.quality = new AdaptiveQuality(PRESETS[this.presetName], settings.quality === 'auto');
    this.applyPreset(this.presetName);
    this.setTime(this.hours);
    this.audio.setVolume(settings.volume);
    controls.onLook = (dx, dy) => camera.look(dx, dy);
    ui.onStart = () => {
      this.resume();
      ui.showHelp();
    };
    ui.onResume = () => this.resume();
    ui.onPause = () => this.pause();
    ui.onRespawn = () => {
      this.respawn(this.city.city.spawns[0]!);
      this.resume();
    };
    ui.onTime = (hours) => {
      this.setTime(hours);
      this.draw(0, 1);
    };
    ui.onSettings = (key) => this.settingChanged(key);
    this.listen();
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
    const fleet = new Fleet(view.scene, physics, city.city.parking);
    // Collision queries only see colliders after a step.
    physics.step();
    const spawn = city.city.spawns[0]!;
    const player = new CharacterBody(physics, spawn, spawn.yaw);
    const avatar = new Avatar(courier);
    view.scene.add(avatar.root);
    const camera = new FollowCamera(view.camera, physics, spawn.yaw + Math.PI);
    const controls = new Controls(canvas, ui.touch, settings);
    const guess = pickPreset(readDeviceHints(renderer.getContext() as WebGL2RenderingContext, platform.isTouch()));
    const game = new Game(ui, settings, view, surfaces, physics, city, fleet, player, avatar, camera, controls, guess);
    await track(view.compile());
    // Draw once behind the menu, so starting to play is instant.
    game.draw(0, 1);
    return game;
  }

  resume(): void {
    void this.audio.unlock();
    this.controls.enabled = true;
    if (!platform.isTouch()) this.controls.lockPointer();
    this.ui.show('play');
    if (this.running) return;
    this.running = true;
    this.quality.reset();
    this.last = performance.now();
    requestAnimationFrame(this.frame);
  }

  pause(): void {
    if (!this.running) return;
    this.running = false;
    this.controls.enabled = false;
    this.controls.release();
    this.audio.pause();
    if (document.pointerLockElement) document.exitPointerLock();
    this.ui.showTime(this.hours);
    this.ui.show('pause');
  }

  setTime(hours: number): void {
    this.hours = hours;
    this.view.setTime(hours, 0, true);
  }

  enter(vehicle: Vehicle): void {
    this.driving = vehicle;
    this.player.setSolid(false);
    const { seat } = vehicle.body.spec;
    vehicle.model.root.add(this.avatar.root);
    this.avatar.root.position.set(seat.x, seat.y - RIDE_HEIGHT, seat.z);
    this.avatar.root.rotation.set(0, 0, 0);
    this.avatar.root.visible = true;
  }

  /** Gets out beside the car, trying each side and then the roof. Returns false when there is no room or it is moving. */
  exit(): boolean {
    const car = this.driving?.body;
    if (!car || Math.abs(car.speed) > EXIT_SPEED) return false;
    const side = car.spec.width / 2 + 0.55;
    const spots = [car.toWorld(side, 0, 0.1), car.toWorld(-side, 0, 0.1), car.toWorld(0, 0, -car.spec.length / 2 - 0.6), car.toWorld(0, 0, car.spec.length / 2 + 0.6)];
    let feet = null;
    for (const s of spots) if ((feet = this.player.standingRoom(s, car.body))) break;
    this.leaveSeat(feet ?? car.toWorld(0, car.spec.height + 0.15, 0), car.yaw);
    return true;
  }

  private leaveSeat(feet: { x: number; y: number; z: number }, yaw: number): void {
    this.driving = null;
    this.view.scene.add(this.avatar.root);
    this.player.setSolid(true);
    this.player.teleport(feet, yaw);
    this.audio.setEngine(null);
  }

  respawn(at: { x: number; y: number; z: number; yaw: number }): void {
    this.leaveSeat(at, at.yaw);
    this.camera.yaw = at.yaw + Math.PI;
    this.city.preload(at.x, at.z, 200);
  }

  private respawnNearby(): void {
    const { x, z } = this.driving?.body.position ?? this.player.position;
    this.respawn([...this.city.city.spawns].sort((a, b) => Math.hypot(a.x - x, a.z - z) - Math.hypot(b.x - x, b.z - z))[0]!);
  }

  private listen(): void {
    addEventListener('keydown', (e) => {
      if (e.code === 'Escape' && this.running) this.pause();
    });
    // The browser takes Esc for itself while the pointer is locked, so watch the lock too.
    document.addEventListener('pointerlockchange', () => {
      if (!document.pointerLockElement) this.pause();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.pause();
    });
    addEventListener('resize', () => {
      this.quality.reset();
      if (!this.running) this.draw(0, 1);
    });
    this.view.renderer.domElement.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.pause();
      this.ui.fail('The graphics driver stopped responding. Reload the page to continue.');
    });
  }

  private tick(raw: InputFrame): void {
    const input = sanitizeInput(raw);
    if (input.use) {
      if (this.driving) this.exit();
      else if (this.near) this.enter(this.near);
    }
    this.drive = this.driving ? { throttle: input.moveY, steer: input.moveX, handbrake: input.jump } : IDLE;
    this.fleet.tick(this.driving, this.drive);
    if (!this.driving) this.player.tick(input);
    this.physics.step();
    const sunk = this.fleet.afterStep(this.driving);

    if (this.driving) {
      const hit = this.driving.body.impact;
      if (hit > 2.5) this.audio.play('impact', Math.min(1, hit / 14));
    } else {
      this.near = this.fleet.nearest(this.player.position);
      if (this.player.jumped) {
        this.jumped = true;
        this.audio.play('jump', 0.5);
      }
      if (this.player.landingSpeed > 2) this.audio.play('land', Math.min(1, this.player.landingSpeed / 10));
    }
    if (sunk || (!this.driving && this.player.position.y < CITY.waterLevel)) this.respawnNearby();
  }

  private readonly frame = (now: number): void => {
    if (!this.running) return;
    requestAnimationFrame(this.frame);
    const ms = Math.max(0, now - this.last);
    this.last = now;

    const change = this.quality.sample(ms);
    if (change && 'scale' in change) this.view.setScale(change.scale);
    else if (change) {
      this.settings.autoPreset = change.preset;
      saveSettings(this.settings);
      this.applyPreset(change.preset);
    }

    const dt = Math.min(ms / 1000, 0.1);
    this.jumped = false;
    const alpha = this.clock.advance(dt, () => this.tick(this.controls.read(this.camera.yaw)));
    this.hours = (this.hours + (dt / DAY_SECONDS) * 24) % 24;
    this.view.setTime(this.hours, dt);

    const { state } = this.player;
    if (this.driving) {
      const { body } = this.driving;
      this.audio.setSteps(0);
      this.audio.setEngine({ speed: body.speed, throttle: this.drive.throttle, slip: body.slip });
      this.avatar.drive(dt);
    } else {
      this.audio.setSteps(state.grounded ? Math.hypot(state.vx, state.vz) : 0);
      this.avatar.update(state, this.jumped, dt);
    }
    this.draw(dt, alpha);
    this.ui.hud(this.near?.body.spec.name ?? null, this.driving ? Math.abs(this.driving.body.speed) * 3.6 : null);
    this.updateStats(ms, now);
  };

  private draw(dt: number, alpha: number): void {
    const { view, city, camera } = this;
    const { lamps } = view.daylight;
    this.fleet.render(alpha, this.driving, lamps, view.camera.position, VEHICLE_DRAW_DISTANCE);
    if (this.driving) {
      this.shown.copy(this.driving.model.root.position);
      camera.updateVehicle(this.shown, this.driving.body, dt);
      const nose = new Vector3(0, 0, 1).applyQuaternion(this.driving.model.root.quaternion);
      view.headlight.position.copy(this.shown).addScaledVector(nose, this.driving.body.spec.length / 2 + 0.1);
      view.headlight.target.position.copy(view.headlight.position).addScaledVector(nose, 12).y -= 0.9;
    } else {
      const { previous: a, position: b, state } = this.player;
      this.shown.set(a.x + (b.x - a.x) * alpha, a.y + (b.y - a.y) * alpha, a.z + (b.z - a.z) * alpha);
      this.avatar.root.position.copy(this.shown);
      this.avatar.root.rotation.y = state.facing;
      camera.update(this.shown, this.player, dt);
      this.avatar.root.visible = !camera.insidePlayer;
    }
    view.headlight.intensity = this.driving ? lamps * 420 : 0;
    setWindowLight(this.surfaces, lamps);
    city.props.lampGlow.emissiveIntensity = lamps * 5;
    this.lightLamps();
    city.update(this.shown.x, this.shown.z);
    view.follow(this.shown);
    view.render(dt);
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
${view.drawCalls} draws  ${(view.triangles / 1000).toFixed(0)}k triangles  ${this.city.loaded} chunks`);
  }
}
