import { BackSide, DataTexture, DataUtils, EquirectangularReflectionMapping, HalfFloatType, LinearFilter, Mesh, NoToneMapping, OrthographicCamera, PlaneGeometry, PMREMGenerator, RepeatWrapping, Scene, ShaderMaterial, SphereGeometry, Vector3, WebGLRenderTarget, type Texture, type WebGLRenderer } from 'three';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { assetUrl } from '../core/platform.ts';
import type { Daylight } from './daylight.ts';

interface SkyImage { texture: DataTexture; /** Where the sun sits in the photo, as a share of the full circle. */ sunU: number }

/** Loads an HDR sky and flattens its sun, because the game draws a moving one. */
async function loadImage(name: string, limit: number): Promise<SkyImage> {
  const texture = await new HDRLoader().setDataType(HalfFloatType).loadAsync(assetUrl(`sky/${name}.hdr`));
  const { width } = texture.image;
  const data = texture.image.data as unknown as Uint16Array;
  let best = -1, bestIndex = 0;
  const cap = DataUtils.toHalfFloat(limit);
  for (let i = 0; i < data.length; i += 4) {
    // Positive half floats sort in the same order as their raw bits.
    const lum = data[i]! + data[i + 1]! + data[i + 2]!;
    if (lum > best) {
      best = lum;
      bestIndex = i / 4;
    }
    for (let c = i; c < i + 3; c++) if (data[c]! > cap) data[c] = cap;
  }
  texture.wrapS = RepeatWrapping;
  texture.minFilter = texture.magFilter = LinearFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return { texture, sunU: ((bestIndex % width) + 0.5) / width };
}

const MIX = /* glsl */ `
uniform sampler2D dayMap, duskMap, nightMap;
uniform vec3 weights, shift;
vec3 skyColor(vec2 uv) {
  vec3 c = vec3(0.0);
  if (weights.x > 0.0) c += weights.x * texture2D(dayMap, vec2(uv.x + shift.x, uv.y)).rgb;
  if (weights.y > 0.0) c += weights.y * texture2D(duskMap, vec2(uv.x + shift.y, uv.y)).rgb;
  if (weights.z > 0.0) c += weights.z * vec3(0.72, 0.9, 1.45) * texture2D(nightMap, vec2(uv.x + shift.z, uv.y)).rgb;
  return c;
}`;

/** The photos are all exposed to look bright, so dim them to match each other. */
const DUSK_GAIN = 0.42, NIGHT_GAIN = 0.075;
/** Real seconds between updates of the light that surfaces receive from the sky. */
const REFLECT_EVERY = 1.5;

/** Blends three sky photos through the day and turns them so their glow follows the sun. */
export class Sky {
  readonly dome: Mesh;
  /** Assign to scene.environment. */
  environment: Texture;
  private readonly uniforms;
  private readonly flat = new WebGLRenderTarget(256, 128, { type: HalfFloatType, depthBuffer: false });
  private readonly pmrem: PMREMGenerator;
  private target: WebGLRenderTarget;
  private readonly bakeScene = new Scene();
  private readonly bakeCamera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private sinceBake = 0;

  private constructor(private readonly renderer: WebGLRenderer, private readonly images: SkyImage[]) {
    this.uniforms = {
      dayMap: { value: images[0]!.texture }, duskMap: { value: images[1]!.texture }, nightMap: { value: images[2]!.texture },
      weights: { value: new Vector3(1, 0, 0) }, shift: { value: new Vector3() }, sun: { value: new Vector3(0, 1, 0) }, sunGlow: { value: 1 },
    };
    this.dome = new Mesh(new SphereGeometry(1, 48, 24), new ShaderMaterial({
      name: 'sky', uniforms: this.uniforms, side: BackSide, depthWrite: false, depthTest: false, fog: false,
      vertexShader: /* glsl */ `varying vec3 dir; void main() { dir = position; vec4 p = projectionMatrix * mat4(mat3(viewMatrix)) * vec4(position, 1.0); gl_Position = p.xyww; }`,
      fragmentShader: /* glsl */ `${MIX}
uniform vec3 sun; uniform float sunGlow; varying vec3 dir;
void main() {
  vec3 d = normalize(dir);
  vec2 uv = vec2(atan(d.z, d.x) * 0.15915494 + 0.5, asin(clamp(d.y, -1.0, 1.0)) * 0.31830989 + 0.5);
  // Fixed detail level avoids a seam where the image wraps around.
  vec3 c = skyColor(uv);
  float s = max(dot(d, sun), 0.0);
  c += sunGlow * (vec3(26.0, 22.0, 16.0) * smoothstep(0.99955, 0.9998, s) + vec3(0.5, 0.34, 0.18) * pow(s, 90.0));
  gl_FragColor = vec4(c, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
    }));
    this.dome.frustumCulled = false;
    this.dome.renderOrder = -1000;

    this.flat.texture.mapping = EquirectangularReflectionMapping;
    this.bakeScene.add(new Mesh(new PlaneGeometry(2, 2), new ShaderMaterial({
      uniforms: this.uniforms, depthTest: false, depthWrite: false, toneMapped: false,
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: `${MIX} varying vec2 vUv; void main() { gl_FragColor = vec4(skyColor(vUv), 1.0); }`,
    })));
    this.pmrem = new PMREMGenerator(renderer);
    this.renderFlat();
    this.target = this.pmrem.fromEquirectangular(this.flat.texture);
    this.environment = this.target.texture;
  }

  static async load(renderer: WebGLRenderer): Promise<Sky> {
    return new Sky(renderer, await Promise.all([loadImage('day', 5), loadImage('dusk', 5), loadImage('night', 2)]));
  }

  /** @param force Rebuild the reflected light now, for sudden changes of time. */
  update(d: Daylight, dt: number, force = false): void {
    this.uniforms.weights.value.set(d.day, d.dusk * DUSK_GAIN, d.night * NIGHT_GAIN);
    const sunU = Math.atan2(d.sunDirection.z, d.sunDirection.x) / (2 * Math.PI) + 0.5;
    this.uniforms.shift.value.set(this.images[0]!.sunU - sunU, this.images[1]!.sunU - sunU, 0);
    this.uniforms.sun.value.copy(d.sunDirection);
    this.uniforms.sunGlow.value = Math.max(0, 1 - d.night * 1.4);
    this.sinceBake += dt;
    if (!force && this.sinceBake < REFLECT_EVERY) return;
    this.sinceBake = 0;
    this.renderFlat();
    this.target = // Reuses the same memory. The published types ask for a cube target here, but the function takes its own output.
      this.pmrem.fromEquirectangular(this.flat.texture, this.target as never);
    this.environment = this.target.texture;
  }

  private renderFlat(): void {
    const { renderer } = this;
    const before = renderer.getRenderTarget(), tone = renderer.toneMapping;
    renderer.toneMapping = NoToneMapping;
    renderer.setRenderTarget(this.flat);
    renderer.render(this.bakeScene, this.bakeCamera);
    renderer.setRenderTarget(before);
    renderer.toneMapping = tone;
  }
}
