import { AnimationMixer, BoxGeometry, Color, Group, LoopOnce, LoopRepeat, Mesh, MeshStandardMaterial, type AnimationAction, type Object3D, type SkinnedMesh } from 'three';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { assetUrl } from '../core/platform.ts';
import type { LocomotionState } from '@calder/shared';

/** Ground speed in m/s at which each clip's feet do not slide. */
const CLIP_SPEED = { Walk_Loop: 1.35, Jog_Fwd_Loop: 4.2, Sprint_Loop: 6.8 } as const;
type Clip = 'Idle_Loop' | 'Driving_Loop' | keyof typeof CLIP_SPEED | 'Jump_Start' | 'Jump_Loop' | 'Jump_Land';
const CLIPS: Clip[] = ['Idle_Loop', 'Walk_Loop', 'Jog_Fwd_Loop', 'Sprint_Loop', 'Jump_Start', 'Jump_Loop', 'Jump_Land', 'Driving_Loop'];

export const loadCourier = (): Promise<GLTF> => new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(assetUrl('models/courier.glb'));

/** The visible courier. It reads simulation state and never changes it. */
export class Avatar {
  readonly root = new Group();
  private readonly mixer: AnimationMixer;
  private readonly bag = new Group();
  private readonly actions = new Map<Clip, AnimationAction>();
  private current: Clip = 'Idle_Loop';
  private airborne = 0;
  private landing = 0;

  /** @param tint Bag colour, which tells players apart. */
  constructor(gltf: GLTF, tint = 0x3f6b5c) {
    // Each courier needs their own skeleton, but shares the shapes and textures.
    const model = clone(gltf.scene);
    this.root.add(model);
    model.traverse((o) => {
      if (!(o as Mesh).isMesh) return;
      o.castShadow = o.receiveShadow = true;
      // Skinned bounds are taken from the rest pose, which can cull a visible character.
      o.frustumCulled = false;
    });
    this.addBag(model, tint);

    this.mixer = new AnimationMixer(model);
    for (const name of CLIPS) {
      const clip = gltf.animations.find((a) => a.name === name);
      if (!clip) throw new Error(`Courier model is missing the ${name} clip`);
      const action = this.mixer.clipAction(clip);
      const once = name === 'Jump_Start' || name === 'Jump_Land';
      action.setLoop(once ? LoopOnce : LoopRepeat, Infinity);
      action.clampWhenFinished = once;
      this.actions.set(name, action);
    }
    this.actions.get('Idle_Loop')!.play();
  }

  /** Seated pose. Call instead of update() while in a vehicle. */
  drive(dt: number): void {
    this.play('Driving_Loop');
    this.bag.visible = false;
    this.mixer.update(dt);
  }

  dispose(): void {
    this.mixer.stopAllAction();
    this.root.removeFromParent();
    this.root.traverse((o) => { if ((o as { isSkinnedMesh?: boolean }).isSkinnedMesh) (o as SkinnedMesh).skeleton.dispose(); });
    this.bag.traverse((o) => {
      if (!(o as Mesh).isMesh) return;
      (o as Mesh).geometry.dispose();
      ((o as Mesh).material as MeshStandardMaterial).dispose();
    });
  }

  get clip(): string {
    return this.current;
  }

  update(state: LocomotionState, jumped: boolean, dt: number): void {
    this.bag.visible = true;
    const speed = Math.hypot(state.vx, state.vz);
    this.landing = Math.max(0, this.landing - dt);
    if (state.grounded) {
      if (this.airborne > 0.3 && speed < 1) this.landing = 0.35;
      this.airborne = 0;
    } else {
      this.airborne += dt;
    }

    let next: Clip;
    if (jumped) next = 'Jump_Start';
    // The short delay stops the fall pose flickering on kerbs and stairs.
    else if (!state.grounded && this.airborne > 0.12) next = this.current === 'Jump_Start' && this.airborne < 0.35 ? 'Jump_Start' : 'Jump_Loop';
    else if (!state.grounded && this.current === 'Jump_Start') next = 'Jump_Start';
    else if (this.landing > 0 && speed < 1) next = 'Jump_Land';
    else if (speed < 0.25) next = 'Idle_Loop';
    else if (speed < 2.6) next = 'Walk_Loop';
    else if (speed < 5.4) next = 'Jog_Fwd_Loop';
    else next = 'Sprint_Loop';

    this.play(next);
    if (next in CLIP_SPEED) this.actions.get(next)!.timeScale = Math.min(1.8, Math.max(0.5, speed / CLIP_SPEED[next as keyof typeof CLIP_SPEED]));
    this.mixer.update(dt);
  }

  private play(next: Clip): void {
    if (next === this.current) return;
    const from = this.actions.get(this.current)!;
    const to = this.actions.get(next)!;
    const bothMoving = this.current in CLIP_SPEED && next in CLIP_SPEED;
    to.reset();
    // Keep the same foot forward when changing gait.
    if (bothMoving) to.time = (from.time / from.getClip().duration) * to.getClip().duration;
    to.play();
    from.crossFadeTo(to, next === 'Jump_Start' ? 0.08 : 0.18, false);
    this.current = next;
  }

  /** Original prop: a courier bag worn across the back. */
  private addBag(scene: Object3D, tint: number): void {
    let spine: Object3D | undefined;
    scene.traverse((o) => {
      // Three.js strips dots from node names on load.
      if (/^DEF-spine\.?003$/.test(o.name)) spine = o;
    });
    if (!spine) throw new Error('Courier model is missing its upper spine bone');
    const { bag } = this;
    const canvas = new MeshStandardMaterial({ color: new Color(tint), roughness: 0.9 });
    const trim = new MeshStandardMaterial({ color: 0xf3e3b0, roughness: 0.7 });
    const body = new Mesh(new BoxGeometry(0.32, 0.36, 0.14), canvas);
    const flap = new Mesh(new BoxGeometry(0.34, 0.15, 0.16), canvas);
    const stripe = new Mesh(new BoxGeometry(0.345, 0.03, 0.165), trim);
    flap.position.y = 0.11;
    stripe.position.y = 0.05;
    for (const m of [body, flap, stripe]) m.castShadow = m.receiveShadow = true;
    bag.add(body, flap, stripe);
    bag.position.set(0, 0.06, -0.2);
    spine.add(bag);
  }
}
