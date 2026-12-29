import { ACESFilmicToneMapping, Color, DirectionalLight, Fog, HalfFloatType, NoToneMapping, PCFShadowMap, PerspectiveCamera, Scene, WebGLRenderer, type Material, type Mesh, type Vector3 } from 'three';
import { CSM } from 'three/addons/csm/CSM.js';
import { BloomEffect, EffectComposer, EffectPass, RenderPass, SMAAEffect, ToneMappingEffect, ToneMappingMode } from 'postprocessing';
import { N8AOPostPass } from 'n8ao';
import type { Preset } from '../core/quality.ts';
import type { Sky } from './sky.ts';

const SUN_COLOR = new Color(0xfff0d8);
const SUN_INTENSITY = 3.2;

/** Owns the renderer, sun, shadows and post-processing, and rebuilds them when the preset changes. */
export class View {
  readonly renderer: WebGLRenderer;
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera(62, 1, 0.1, 1000);
  drawCalls = 0;
  triangles = 0;

  private sunDirection: Vector3 | null = null;
  private csm: CSM | null = null;
  private sun: DirectionalLight | null = null;
  private composer: EffectComposer | null = null;
  private preset: Preset | null = null;
  private scale = 1;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new WebGLRenderer({ canvas, powerPreference: 'high-performance', antialias: false });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    // Counters are reset once per frame so they cover every pass.
    this.renderer.info.autoReset = false;
    this.scene.fog = new Fog(0xb4c6d4, 60, 500);
    addEventListener('resize', () => this.resize());
  }

  setSky(sky: Sky): void {
    this.scene.background = this.scene.environment = sky.texture;
    this.scene.environmentIntensity = 0.75;
    this.sunDirection = sky.sunDirection.clone();
  }

  /** Call after the scene's meshes exist, because cascaded shadows patch every material. */
  applyPreset(preset: Preset): void {
    this.preset = preset;
    this.scale = preset.maxScale;
    this.camera.far = preset.viewDistance;
    const fog = this.scene.fog as Fog;
    fog.near = preset.viewDistance * 0.35;
    fog.far = preset.viewDistance;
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
    if (!this.sun || !this.sunDirection || !this.preset) return;
    // Snap to a coarse grid so shadow edges do not shimmer while moving.
    const snap = (v: number): number => Math.round(v * 2) / 2;
    this.sun.target.position.set(snap(target.x), snap(target.y), snap(target.z));
    this.sun.position.copy(this.sunDirection).multiplyScalar(80).add(this.sun.target.position);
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
    if (!this.sunDirection) throw new Error('setSky must be called before applyPreset');

    if (preset.cascades > 1) {
      this.csm = new CSM({
        camera: this.camera, parent: this.scene, cascades: preset.cascades, maxFar: preset.shadowDistance,
        mode: 'practical', shadowMapSize: preset.shadowMapSize, lightDirection: this.sunDirection.clone().negate(),
        lightIntensity: SUN_INTENSITY, lightMargin: 100, shadowBias: -0.0002,
      });
      this.csm.fade = true;
      for (const light of this.csm.lights) {
        light.color.copy(SUN_COLOR);
        light.shadow.normalBias = 0.04;
      }
      const seen = new Set<Material>();
      this.scene.traverse((o) => {
        const material = (o as Mesh).material;
        if (!material) return;
        for (const m of Array.isArray(material) ? material : [material]) {
          if (seen.has(m) || !('envMap' in m)) continue;
          seen.add(m);
          this.csm!.setupMaterial(m);
          m.needsUpdate = true;
        }
      });
      return;
    }
    const sun = new DirectionalLight(SUN_COLOR, SUN_INTENSITY);
    const d = preset.shadowDistance;
    sun.castShadow = true;
    sun.shadow.mapSize.setScalar(preset.shadowMapSize);
    Object.assign(sun.shadow.camera, { left: -d, right: d, top: d, bottom: -d, near: 1, far: 180 });
    sun.shadow.bias = -0.0005;
    sun.shadow.normalBias = 0.05;
    this.scene.add(sun, sun.target);
    this.sun = sun;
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
