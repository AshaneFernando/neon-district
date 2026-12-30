import {
  AnimationMixer, BufferAttribute, Color, DataTexture, DynamicDrawUsage, FloatType, InstancedBufferAttribute, InstancedMesh, Matrix4, MeshDepthMaterial, MeshStandardMaterial,
  Quaternion, RGBADepthPacking, RGBAFormat, Vector3, type BufferGeometry, type Scene, type SkinnedMesh, type WebGLProgramParametersWithUniforms,
} from 'three';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { MAX_FOLK, SPARE_CARS } from '@calder/shared';
import type { Walker } from '../net/role.ts';
import { RIDE_HEIGHT } from '../physics/vehicleBody.ts';
import type { Fleet } from '../vehicles/fleet.ts';
import { extend } from './extend.ts';
import { limitShadows, shadows } from './merge.ts';

const MOST = MAX_FOLK + SPARE_CARS.length;
const DRAW = 130, DRIVER_DRAW = 70;
/** Clips to record, how many poses to keep of each, and the ground speed at which feet do not slide. */
const CLIPS = [['Idle_Loop', 24, 0], ['Walk_Loop', 28, 1.35], ['Jog_Fwd_Loop', 22, 4.2], ['Driving_Loop', 2, 0], ['Death01', 30, 0]] as const;
type Clip = (typeof CLIPS)[number][0];

/** Parts of the courier's outfit, by the colours they were painted with. */
const PARTS = [[0xb98363, 0], [0x2a1d18, 1], [0xe0632b, 2], [0x23424a, 2], [0xf3e3b0, 2], [0x2c3442, 3], [0xe8e4da, 4], [0x1c1f24, 0]] as const;
const SKINS = [0xb98363, 0x8d5a3c, 0xe0b48f, 0x5f3b28, 0xc99572, 0xa26d4b];
const HAIR = [0x2a1d18, 0x15110f, 0x6b4226, 0x8f8a82, 0xa9743a, 0x3a2a24];
const TOPS = [0x7a9e9f, 0xd8c7a0, 0x8c4a3c, 0x40566b, 0xb8bcae, 0x4f6b4a, 0xc98b3c, 0x6d5a78, 0x2f3338, 0xe3ded2, 0xa65f56];
const LEGS = [0x2c3442, 0x4a4238, 0x23262b, 0x6e6a5e, 0x37506b, 0x59463a];
const SHOES = [0xe8e4da, 0x2a2622, 0x6b4a32, 0x4a5a66];

/** Every colour above in one list, so a person needs only five numbers (graphics chips allow few inputs per vertex). */
const CHOICES = [SKINS, HAIR, TOPS, LEGS, SHOES];
const WARDROBE = CHOICES.flat().map((hex) => new Color(hex));
const SHELF = CHOICES.map((_, i) => CHOICES.slice(0, i).reduce((n, l) => n + l.length, 0));

interface Seen { fall: number; phase: number }

/** Draws everyone in the street, and the drivers in traffic, in one go. Their poses are recorded from the courier's own clips. */
export class PeopleView {
  readonly mesh: InstancedMesh;
  private readonly pose: InstancedBufferAttribute;
  private readonly outfit: InstancedBufferAttribute;
  private readonly first = new Map<Clip, number>();
  private readonly seconds = new Map<Clip, number>();
  private readonly seen = new Map<number, Seen>();
  private time = 0;
  private shadowed = 0;

  constructor(scene: Scene, crowd: GLTF, courier: GLTF) {
    let skinned: SkinnedMesh | null = null;
    crowd.scene.traverse((o) => { if ((o as SkinnedMesh).isSkinnedMesh) skinned = o as SkinnedMesh; });
    if (!skinned) throw new Error('The crowd model has no skin');
    const mesh = skinned as SkinnedMesh, geometry = mesh.geometry.clone(), bones = this.record(crowd, courier, mesh);
    this.markParts(geometry);
    const extra = (s: WebGLProgramParametersWithUniforms): void => {
      s.uniforms.bones = { value: bones };
      s.uniforms.wardrobe = { value: WARDROBE };
      s.vertexShader = s.vertexShader.replace('#include <common>', `#include <common>
#ifndef USE_SKINNING
attribute vec4 skinIndex; attribute vec4 skinWeight;
#endif
attribute vec2 pose; attribute float part; attribute vec4 outfit;
uniform highp sampler2D bones; uniform vec3 wardrobe[${WARDROBE.length}];
mat4 boneAt(float i) { int x = int(i + 0.5) * 3, y = int(pose.x + 0.5); return transpose(mat4(texelFetch(bones, ivec2(x, y), 0), texelFetch(bones, ivec2(x + 1, y), 0), texelFetch(bones, ivec2(x + 2, y), 0), vec4(0.0, 0.0, 0.0, 1.0))); }
mat4 posed() { return boneAt(skinIndex.x) * skinWeight.x + boneAt(skinIndex.y) * skinWeight.y + boneAt(skinIndex.z) * skinWeight.z + boneAt(skinIndex.w) * skinWeight.w; }`)
        .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nobjectNormal = mat3(posed()) * objectNormal;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed = (posed() * vec4(transformed, 1.0)).xyz;')
        .replace('#include <color_vertex>', '#include <color_vertex>\nvColor.rgb *= wardrobe[int((part < 0.5 ? outfit.x : part < 1.5 ? outfit.y : part < 2.5 ? outfit.z : part < 3.5 ? outfit.w : pose.y) + 0.5)];');
    };
    const material = extend(new MeshStandardMaterial({ vertexColors: true, roughness: 0.82 }), 'people', extra);
    this.mesh = new InstancedMesh(geometry, material, MOST);
    this.mesh.customDepthMaterial = extend(new MeshDepthMaterial({ depthPacking: RGBADepthPacking }), 'people-depth', extra);
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.pose = new InstancedBufferAttribute(new Float32Array(MOST * 2), 2).setUsage(DynamicDrawUsage) as InstancedBufferAttribute;
    geometry.setAttribute('pose', this.pose);
    this.outfit = new InstancedBufferAttribute(new Float32Array(MOST * 4), 4).setUsage(DynamicDrawUsage) as InstancedBufferAttribute;
    geometry.setAttribute('outfit', this.outfit);
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    limitShadows(this.mesh, () => this.shadowed);
    scene.add(this.mesh);
  }

  /** Turns each vertex's painted colour into the number of the garment it belongs to. */
  private markParts(g: BufferGeometry): void {
    const color = g.getAttribute('color'), part = new Float32Array(color.count), white = new Float32Array(color.count * 3).fill(1), c = new Color();
    const known = PARTS.map(([hex, n]) => ({ c: new Color(hex), n }));
    for (let i = 0; i < color.count; i++) {
      c.setRGB(color.getX(i), color.getY(i), color.getZ(i));
      const far = (k: Color): number => Math.hypot(k.r - c.r, k.g - c.g, k.b - c.b);
      part[i] = known.reduce((a, b) => (far(b.c) < far(a.c) ? b : a)).n;
    }
    g.setAttribute('part', new BufferAttribute(part, 1));
    g.setAttribute('color', new BufferAttribute(white, 3));
  }

  /** Plays each clip once and writes down where every bone was. */
  private record(crowd: GLTF, courier: GLTF, mesh: SkinnedMesh): DataTexture {
    const { skeleton } = mesh, width = skeleton.bones.length * 3, height = CLIPS.reduce((n, c) => n + c[1], 0), data = new Float32Array(width * height * 4);
    const mixer = new AnimationMixer(crowd.scene), m = new Matrix4();
    let row = 0;
    for (const [name, poses] of CLIPS) {
      const clip = courier.animations.find((a) => a.name === name);
      if (!clip) throw new Error(`Courier model is missing the ${name} clip`);
      this.first.set(name, row);
      this.seconds.set(name, clip.duration);
      mixer.stopAllAction();
      mixer.clipAction(clip).play();
      const ends = name === 'Death01';
      for (let i = 0; i < poses; i++) {
        mixer.setTime(ends ? Math.min(clip.duration - 0.001, (i / (poses - 1)) * clip.duration) : (i / poses) * clip.duration);
        crowd.scene.updateMatrixWorld(true);
        skeleton.bones.forEach((b, k) => {
          m.multiplyMatrices(b.matrixWorld, skeleton.boneInverses[k]!).multiply(mesh.bindMatrix);
          const e = m.elements;
          for (let r = 0; r < 3; r++) data.set([e[r]!, e[r + 4]!, e[r + 8]!, e[r + 12]!], (row * width + k * 3 + r) * 4);
        });
        row++;
      }
    }
    const t = new DataTexture(data, width, height, RGBAFormat, FloatType);
    t.needsUpdate = true;
    return t;
  }

  private frame(clip: Clip, at: number): number {
    const [, poses] = CLIPS.find((c) => c[0] === clip)!;
    return this.first.get(clip)! + (clip === 'Death01' ? Math.min(poses - 1, Math.round(at * (poses - 1))) : Math.floor((((at % 1) + 1) % 1) * poses));
  }

  update(dt: number, folk: Iterable<Walker>, fleet: Fleet, camera: Vector3): void {
    this.time += dt;
    const m = new Matrix4(), q = new Quaternion(), up = new Vector3(0, 1, 0), one = new Vector3(1, 1, 1), at = new Vector3();
    let n = 0;
    const list: { far: number; who: number; pose: number; matrix: Matrix4 }[] = [];
    const add = (who: number, pose: number): void => void list.push({ far: at.setFromMatrixPosition(m).distanceTo(camera), who, pose, matrix: m.clone() });
    const write = ({ who, pose, matrix }: (typeof list)[number]): void => {
      this.mesh.setMatrixAt(n, matrix);
      // Always the same person for the same number.
      const [skin, hair, top, legs, shoes] = CHOICES.map((list, i) => SHELF[i]! + ((who * [7, 5, 3, 11, 13][i]! + (who >> 2) + i * 3) % list.length)) as [number, number, number, number, number];
      this.outfit.setXYZW(n, skin, hair, top, legs);
      this.pose.setXY(n, pose, shoes);
      n++;
    };
    const here = new Set<number>();
    for (const f of folk) {
      here.add(f.n);
      let s = this.seen.get(f.n);
      if (!s) this.seen.set(f.n, (s = { fall: f.state === 'down' ? 1 : 0, phase: f.n * 0.37 }));
      s.fall = Math.max(0, Math.min(1, s.fall + (f.state === 'down' ? 1.1 : -1.9) * dt));
      const clip: Clip = f.speed > 2.8 ? 'Jog_Fwd_Loop' : f.speed > 0.15 ? 'Walk_Loop' : 'Idle_Loop', pace = CLIPS.find((k) => k[0] === clip)![2];
      s.phase += (dt * (pace ? f.speed / pace : 1)) / this.seconds.get(clip)!;
      if (list.length >= MOST || Math.hypot(f.x - camera.x, f.z - camera.z) > DRAW) continue;
      m.compose(at.set(f.x, f.y, f.z), q.setFromAxisAngle(up, f.facing), one.setScalar(0.94 + ((f.n * 29) % 12) / 100));
      add(f.n, s.fall > 0 ? this.frame('Death01', s.fall) : this.frame(clip, s.phase));
    }
    for (const n of this.seen.keys()) if (!here.has(n)) this.seen.delete(n);
    one.setScalar(1);
    fleet.vehicles.forEach(({ body, model }, i) => {
      if (!body.npc || body.gone || list.length >= MOST || model.root.position.distanceTo(camera) > DRIVER_DRAW) return;
      const { seat } = body.spec, { root } = model;
      m.compose(at.set(seat.x, seat.y - RIDE_HEIGHT, seat.z).applyQuaternion(root.quaternion).add(root.position), root.quaternion, one);
      add(i, this.frame('Driving_Loop', this.time * 0.2));
    });
    list.sort((a, b) => a.far - b.far).forEach(write);
    this.shadowed = list.filter((p) => p.far < shadows.reach).length;
    this.mesh.count = n;
    this.mesh.visible = n > 0;
    if (!n) return;
    for (const a of [this.mesh.instanceMatrix, this.pose, this.outfit]) a.needsUpdate = true;
  }
}
