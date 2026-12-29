import { Vector3 } from 'three';
import { FixedClock } from '@calder/shared';
import { GameAudio } from './audio/audio.ts';
import { assetUrl, platform } from './core/platform.ts';
import { AdaptiveQuality, pickPreset, PRESETS, readDeviceHints, type PresetName } from './core/quality.ts';
import { saveSettings, type Settings } from './core/settings.ts';
import { Controls } from './input/controls.ts';
import { CharacterBody, Physics } from './physics/physics.ts';
import { Avatar, loadCourier } from './player/avatar.ts';
import { FollowCamera } from './player/camera.ts';
import { loadSky } from './render/sky.ts';
import { loadSurfaces, setAnisotropy, type Surfaces } from './render/surfaces.ts';
import { View } from './render/view.ts';
import { TestYard, YARD_SPAWN } from './scene/testYard.ts';
import type { Ui } from './ui/ui.ts';

export class Game {
  running = false;
  presetName: PresetName;
  private readonly clock = new FixedClock();
  private readonly quality: AdaptiveQuality;
  private readonly audio = new GameAudio();
  private readonly shown = new Vector3();
  private last = 0;
  private statsAt = 0;
  private frames: number[] = [];

  private constructor(
    private readonly ui: Ui, private readonly settings: Settings, readonly view: View, private readonly surfaces: Surfaces,
    private readonly physics: Physics, private readonly yard: TestYard, readonly player: CharacterBody,
    readonly avatar: Avatar, readonly camera: FollowCamera, private readonly controls: Controls, private readonly guess: PresetName,
  ) {
    this.presetName = settings.quality === 'auto' ? settings.autoPreset ?? guess : settings.quality;
    this.quality = new AdaptiveQuality(PRESETS[this.presetName], settings.quality === 'auto');
    this.applyPreset(this.presetName);
    this.audio.setVolume(settings.volume);
    controls.onLook = (dx, dy) => camera.look(dx, dy);
    ui.onStart = () => {
      this.resume();
      ui.showHelp();
    };
    ui.onResume = () => this.resume();
    ui.onPause = () => this.pause();
    ui.onRespawn = () => {
      player.respawn();
      this.resume();
    };
    ui.onSettings = (key) => this.settingChanged(key);
    this.listen();
    // Draw once behind the menu, which also compiles shaders before play starts.
    this.draw(0, 1);
  }

  static async load(canvas: HTMLCanvasElement, ui: Ui, settings: Settings): Promise<Game> {
    const view = new View(canvas);
    let done = 0;
    const track = async <T>(job: Promise<T>): Promise<T> => {
      const value = await job;
      ui.progress(++done / 4);
      return value;
    };
    const [physics, sky, surfaces, courier] = await Promise.all([
      track(Physics.create()), track(loadSky(assetUrl('sky/day.hdr'))), track(loadSurfaces(view.renderer)), track(loadCourier()),
    ]);
    view.setSky(sky);
    const yard = new TestYard(view.scene, physics, surfaces);
    // Collision queries only see colliders after a step.
    physics.step();
    const player = new CharacterBody(physics, YARD_SPAWN.position, YARD_SPAWN.yaw + Math.PI);
    const avatar = new Avatar(courier);
    view.scene.add(avatar.root);
    const camera = new FollowCamera(view.camera, physics, YARD_SPAWN.yaw);
    const controls = new Controls(canvas, ui.touch, settings);
    const guess = pickPreset(readDeviceHints(view.renderer.getContext() as WebGL2RenderingContext, platform.isTouch()));
    return new Game(ui, settings, view, surfaces, physics, yard, player, avatar, camera, controls, guess);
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
    this.ui.show('pause');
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
    let jumped = false;
    const alpha = this.clock.advance(dt, () => {
      this.player.tick(this.controls.read(this.camera.yaw));
      this.physics.step();
      this.yard.tick();
      if (this.player.jumped) {
        jumped = true;
        this.audio.play('jump', 0.5);
      }
      if (this.player.landingSpeed > 2) this.audio.play('land', Math.min(1, this.player.landingSpeed / 10));
    });
    const { state } = this.player;
    this.audio.setSteps(state.grounded ? Math.hypot(state.vx, state.vz) : 0);
    this.avatar.update(state, jumped, dt);
    this.draw(dt, alpha);
    this.updateStats(ms, now);
  };

  private draw(dt: number, alpha: number): void {
    const { previous: a, position: b, state } = this.player;
    this.shown.set(a.x + (b.x - a.x) * alpha, a.y + (b.y - a.y) * alpha, a.z + (b.z - a.z) * alpha);
    this.avatar.root.position.copy(this.shown);
    this.avatar.root.rotation.y = state.facing;
    this.camera.update(this.shown, this.player, dt);
    this.avatar.root.visible = !this.camera.insidePlayer;
    this.yard.render(alpha);
    this.view.follow(this.shown);
    this.view.render(dt);
  }

  private applyPreset(name: PresetName): void {
    this.presetName = name;
    this.view.applyPreset(PRESETS[name]);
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
    const { view, player } = this;
    const speed = Math.hypot(player.state.vx, player.state.vz);
    this.ui.stats(`${(1000 / average).toFixed(0)} fps  worst 5%: ${worst.toFixed(1)} ms
${this.presetName}, scale ${this.quality.scale.toFixed(2)}, ${view.renderer.domElement.width}x${view.renderer.domElement.height}
${view.drawCalls} draws  ${(view.triangles / 1000).toFixed(0)}k triangles
${speed.toFixed(1)} m/s  ${this.avatar.clip}`);
  }
}
