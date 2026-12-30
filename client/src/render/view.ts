import { ACESFilmicToneMapping, DirectionalLight, Fog, HalfFloatType, NoToneMapping, PCFShadowMap, PerspectiveCamera, PointLight, Scene, SpotLight, WebGLRenderer, type Material, type Mesh, type Object3D, type Vector3 } from 'three';
import { CSM } from 'three/addons/csm/CSM.js';
import { BloomEffect, EffectComposer, EffectPass, RenderPass, SMAAEffect, ToneMappingEffect, ToneMappingMode } from 'postprocessing';
import { N8AOPostPass } from 'n8ao';
import type { Preset } from '../core/quality.ts';
import { extensionOf } from './extend.ts';
import { shadows } from './merge.ts';
import { daylightAt, type Daylight } from './daylight.ts';
import { Sky } from './sky.ts';

/** Owns the renderer, sun, shadows and post-processing, and rebuilds them when the preset changes. */
export class View {
  readonly renderer: WebGLRenderer;
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera(62, 1, 0.2, 1000);
  drawCalls = 0;
  triangles = 0;

  readonly headlight = new SpotLight(0xfff1d6, 0, 75, 0.5, 0.7, 1.4);
  daylight: Daylight = daylightAt(10);
  private readonly sky: Sky;
  private lampLights: PointLight[] = [];
  private csm: CSM | null = null;
  private sun: DirectionalLight | null = null;
  private composer: EffectComposer | null = null;
  private preset: Preset | null = null;
  private readonly patched = new Set<Material>();
  private scale = 1;

  private constructor(renderer: WebGLRenderer, sky: Sky) {
    this.renderer = renderer;
    this.sky = sky;
    this.scene.add(sky.dome, this.headlight, this.headlight.target);
    this.scene.fog = new Fog(0xb4c6d4, 60, 500);
    this.setTime(10, 0, true);
    addEventListener('resize', () => this.resize());
  }

  static createRenderer(canvas: HTMLCanvasElement): WebGLRenderer {
    const renderer = new WebGLRenderer({ canvas, powerPreference: 'high-performance', antialias: false });
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = PCFShadowMap;
    // Counters are reset once per frame so they cover every pass.
    renderer.info.autoReset = false;
    return renderer;
  }

  static async create(renderer: WebGLRenderer): Promise<View> {
    return new View(renderer, await Sky.load(renderer));
  }

  /** @param force Update reflected light at once, for sudden changes of time. */
  setTime(hours: number, dt: number, force = false): void {
    const d = (this.daylight = daylightAt(hours));
    this.sky.update(d, dt, force);
    this.scene.environment = this.sky.environment;
    this.scene.environmentIntensity = d.ambient;
    (this.scene.fog as Fog).color.copy(d.fog);
    this.applyLight();
  }

  /** Moves the small pool of real lights to the nearest street lamps. */
  setLampPositions(positions: Vector3[]): void {
    this.lampLights.forEach((light, i) => {
      const p = positions[i];
      light.intensity = p ? 75 * this.daylight.lamps : 0;
      if (p) light.position.copy(p);
    });
  }

  get lampCount(): number {
    return this.lampLights.length;
  }

  /** Cascaded shadows patch each material, so ones created later must be registered. */
  prepare(root: Object3D): void {
    if (!this.csm) return;
    root.traverse((o) => {
      const material = (o as Mesh).material;
      if (!material) return;
      for (const m of Array.isArray(material) ? material : [material]) this.patch(m);
    });
  }

  private patch(m: Material): void {
    if (!this.csm || this.patched.has(m) || !('envMap' in m)) return;
    this.patched.add(m);
    this.csm.setupMaterial(m);
    const own = extensionOf(m), shadows = m.onBeforeCompile;
    if (own) m.onBeforeCompile = (shader, renderer) => {
      shadows.call(m, shader, renderer);
      own(shader);
    };
    m.needsUpdate = true;
  }

  private applyLight(): void {
    const { lightDirection, lightColor, lightIntensity } = this.daylight;
    for (const light of this.csm?.lights ?? (this.sun ? [this.sun] : [])) {
      light.color.copy(lightColor);
      light.intensity = lightIntensity;
    }
    this.csm?.lightDirection.copy(lightDirection).negate();
  }

  applyPreset(preset: Preset): void {
    this.preset = preset;
    this.scale = preset.startScale;
    this.camera.far = preset.viewDistance;
    const fog = this.scene.fog as Fog;
    fog.near = preset.viewDistance * 0.35;
    fog.far = preset.viewDistance;
    for (const light of this.lampLights) this.scene.remove(light);
    this.lampLights = Array.from({ length: preset.lampLights }, () => new PointLight(0xffcf94, 0, 24, 1.7));
    for (const light of this.lampLights) this.scene.add(light);
    // A single shadow map is a square around the player, seen from a few metres behind them.
    shadows.reach = preset.cascades > 1 ? preset.shadowDistance + 10 : preset.shadowDistance * 1.42 + 6;
    this.buildSun(preset);
    this.buildComposer(preset);
    this.resize();
  }

  setScale(scale: number): void {
    this.scale = scale;
    this.resize();
  }

  /** Keeps the single shadow map centred on the player. Cascades follow the camera by themselves. */
  follow(target: Vector3): void {
    if (!this.sun || !this.preset) return;
    // Snap to a coarse grid so shadow edges do not shimmer while moving.
    const snap = (v: number): number => Math.round(v * 2) / 2;
    this.sun.target.position.set(snap(target.x), snap(target.y), snap(target.z));
    this.sun.position.copy(this.daylight.lightDirection).multiplyScalar(110).add(this.sun.target.position);
  }

  /** Compiles every shader in the background, so the first frame does not freeze the page. */
  async compile(): Promise<void> {
    const before = this.renderer.getRenderTarget();
    // Shaders differ between drawing to the screen and to the effects buffer, so compile for the right one.
    this.renderer.setRenderTarget(this.composer?.inputBuffer ?? null);
    // Firefox cannot compile in the background, so there it happens in one go.
    const parallel = this.renderer.extensions.has('KHR_parallel_shader_compile');
    const done = parallel ? this.renderer.compileAsync(this.scene, this.camera) : this.renderer.compile(this.scene, this.camera);
    this.renderer.setRenderTarget(before);
    await done;
  }

  render(dt: number): void {
    this.renderer.info.reset();
    this.camera.updateMatrixWorld();
    this.csm?.update();
    if (this.composer) this.composer.render(dt);
    else this.renderer.render(this.scene, this.camera);
    this.drawCalls = this.renderer.info.render.calls;
    this.triangles = this.renderer.info.render.triangles;
  }

  private buildSun(preset: Preset): void {
    this.csm?.remove();
    this.csm?.dispose();
    this.csm = null;
    if (this.sun) {
      this.scene.remove(this.sun, this.sun.target);
      this.sun.dispose();
      this.sun = null;
    }
    this.patched.clear();

    if (preset.cascades > 1) {
      this.csm = new CSM({
        camera: this.camera, parent: this.scene, cascades: preset.cascades, maxFar: preset.shadowDistance,
        mode: 'practical', shadowMapSize: preset.shadowMapSize, lightDirection: this.daylight.lightDirection.clone().negate(),
        lightIntensity: 1, lightMargin: 120, lightFar: 900, shadowBias: -0.0002,
      });
      this.csm.fade = true;
      for (const light of this.csm.lights) light.shadow.normalBias = 0.04;
      this.applyLight();
      this.prepare(this.scene);
      return;
    }
    const sun = new DirectionalLight();
    const d = preset.shadowDistance;
    sun.castShadow = true;
    sun.shadow.mapSize.setScalar(preset.shadowMapSize);
    Object.assign(sun.shadow.camera, { left: -d, right: d, top: d, bottom: -d, near: 1, far: 260 });
    sun.shadow.bias = -0.0005;
    sun.shadow.normalBias = 0.05;
    this.scene.add(sun, sun.target);
    this.sun = sun;
    // Removing the cascades also removed our own changes to these materials.
    this.scene.traverse((o) => {
      const m = (o as Mesh).material as Material | undefined, own = m && !Array.isArray(m) ? extensionOf(m) : null;
      if (!m || !own) return;
      m.onBeforeCompile = own;
      m.needsUpdate = true;
    });
    this.applyLight();
  }

  private buildComposer(preset: Preset): void {
    this.composer?.dispose();
    this.composer = null;
    const usesEffects = preset.bloom || preset.antialias || preset.ambientOcclusion;
    // Tone mapping happens in the last effect pass, or in the renderer when there are no effects.
    this.renderer.toneMapping = usesEffects ? NoToneMapping : ACESFilmicToneMapping;
    if (!usesEffects) return;

    const composer = new EffectComposer(this.renderer, { frameBufferType: HalfFloatType });
    composer.addPass(new RenderPass(this.scene, this.camera));
    if (preset.ambientOcclusion) {
      const ao = new N8AOPostPass(this.scene, this.camera, 1, 1);
      Object.assign(ao.configuration, { aoRadius: 1.6, distanceFalloff: 1, intensity: 2.2, halfRes: true, gammaCorrection: false });
      ao.setQualityMode('Medium');
      composer.addPass(ao);
    }
    const effects = [];
    if (preset.bloom) effects.push(new BloomEffect({ mipmapBlur: true, luminanceThreshold: 1.1, luminanceSmoothing: 0.3, intensity: 0.5 }));
    effects.push(new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC }));
    composer.addPass(new EffectPass(this.camera, ...effects));
    // SMAA finds edges in the final picture, so it needs its own pass after tone mapping.
    if (preset.antialias) composer.addPass(new EffectPass(this.camera, new SMAAEffect()));
    this.composer = composer;
  }

  private resize(): void {
    if (!this.preset) return;
    const w = Math.max(1, innerWidth);
    const h = Math.max(1, innerHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, this.preset.maxPixelRatio) * this.scale);
    this.renderer.setSize(w, h, false);
    this.composer?.setSize(w, h, false);
    this.csm?.updateFrustums();
  }
}
