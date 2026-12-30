import {
  AnimationClip, AnimationMixer, BoxGeometry, Color, Group, LoopOnce, LoopRepeat, Matrix4, Mesh, MeshStandardMaterial, Quaternion, Vector3,
  type AnimationAction, type Object3D, type SkinnedMesh,
} from 'three';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { assetUrl } from '../core/platform.ts';
import { isGun, STRIKES, TICK_RATE, type LocomotionState, type StrikeName, type WeaponName } from '@calder/shared';
import { Ragdoll } from './ragdoll.ts';
import { MUZZLE, weaponModel } from './weapons.ts';

/** Ground speed in m/s at which each clip's feet do not slide. */
const CLIP_SPEED = { Walk_Loop: 1.35, Jog_Fwd_Loop: 4.2, Sprint_Loop: 6.8 } as const;
type Clip = 'Idle_Loop' | 'Driving_Loop' | keyof typeof CLIP_SPEED | 'Jump_Start' | 'Jump_Loop' | 'Jump_Land';
const CLIPS: Clip[] = ['Idle_Loop', 'Walk_Loop', 'Jog_Fwd_Loop', 'Sprint_Loop', 'Jump_Start', 'Jump_Loop', 'Jump_Land', 'Driving_Loop'];

/** Moves played by the upper body on top of walking or standing. */
const MOVES = ['Punch_Jab', 'Punch_Cross', 'Sword_Attack', 'Pistol_Aim_Neutral', 'Pistol_Reload', 'Hit_Chest'] as const;
type Move = (typeof MOVES)[number];
/** Where each blow starts in its clip and where it connects, in seconds. */
const BLOWS: Partial<Record<Move, { from: number; hit: number; to: number }>> = {
  Punch_Jab: { from: 0.06, hit: 0.22, to: 0.62 }, Punch_Cross: { from: 0.12, hit: 0.26, to: 0.85 }, Sword_Attack: { from: 0.08, hit: 0.44, to: 1 },
};
const UPPER = /spine|neck|head|shoulder|arm|hand|f_|thumb/;
const FALL = 'Death01';
/** How long someone knocked down lies there, matching COMBAT.down. */
const DOWN = 1.6;
const X = new Vector3(1, 0, 0), Y = new Vector3(0, 1, 0), Z = new Vector3(0, 0, 1);

/** What the simulation says about someone's body and fight this frame. */
export interface Look {
  state: LocomotionState; jumped: boolean; weapon: WeaponName; aiming: boolean; pitch: number;
  reloading: boolean; down: boolean; out: boolean; ghost: boolean;
}

const halves = new WeakMap<GLTF, Map<string, { lower: AnimationClip; upper: AnimationClip }>>();
/** Splits every clip at the waist, once, so legs and arms can do different things. */
function split(gltf: GLTF): Map<string, { lower: AnimationClip; upper: AnimationClip }> {
  let all = halves.get(gltf);
  if (!all) {
    all = new Map(gltf.animations.map((c) => {
      const half = (upper: boolean): AnimationClip => new AnimationClip(`${c.name}:${upper ? 'upper' : 'lower'}`, c.duration, c.tracks.filter((t) => UPPER.test(t.name) === upper));
      return [c.name, { lower: half(false), upper: half(true) }];
    }));
    halves.set(gltf, all);
  }
  return all;
}

/** A light copy of the courier, for people seen in numbers. */
export const loadCrowd = (): Promise<GLTF> => new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(assetUrl('models/crowd.glb'));
export const loadCourier = (): Promise<GLTF> => new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(assetUrl('models/courier.glb'));

/** The visible courier. It reads simulation state and never changes it. */
export class Avatar {
  readonly root = new Group();
  private readonly mixer: AnimationMixer;
  private readonly bag = new Group();
  /** Legs and arms of each way of moving. */
  private readonly actions = new Map<Clip, [AnimationAction, AnimationAction]>();
  private readonly moves = new Map<Move, AnimationAction>();
  private readonly fall: [AnimationAction, AnimationAction];
  private readonly bones = new Map<string, Object3D>();
  private readonly skins: MeshStandardMaterial[] = [];
  /** Bones changed after the clips were applied. They are put back first, because the mixer skips values it thinks are unchanged. */
  private readonly changed = new Map<Object3D, { q: Quaternion; p: Vector3 }>();
  /** Direction of the thumb from the wrist, in the right hand's own space. */
  private readonly thumb = new Vector3();
  private weapon: { name: WeaponName; model: Group | null } = { name: 'fists', model: null };
  private blow: { move: Move; left: number } | null = null;
  private kicking = 0;
  private flinching = 0;
  /** Seconds that the gun stays raised after a shot from the hip. */
  private raised = 0;
  private recoil = 0;
  private fallen = 0;
  private ragdoll: Ragdoll | null = null;
  private outFor = 0;
  private otherHand = false;
  private readonly push = new Vector3();
  private aim = false;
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
      // Own materials, so one courier can fade out alone.
      const m = o as Mesh, skin = (m.material as MeshStandardMaterial).clone();
      m.material = skin;
      this.skins.push(skin);
    });
    model.traverse((o) => { if (o.name.startsWith('DEF-')) this.bones.set(o.name.slice(4), o); });
    this.root.updateMatrixWorld(true);
    this.thumb.copy(this.bone('handR').worldToLocal(this.bone('thumb03R').getWorldPosition(new Vector3()))).setY(0).normalize();
    this.addBag(model, tint);

    this.mixer = new AnimationMixer(model);
    const clips = split(gltf);
    const pair = (name: string, once: boolean): [AnimationAction, AnimationAction] => {
      const clip = clips.get(name);
      if (!clip) throw new Error(`Courier model is missing the ${name} clip`);
      return [clip.lower, clip.upper].map((c) => {
        const action = this.mixer.clipAction(c);
        action.setLoop(once ? LoopOnce : LoopRepeat, Infinity);
        action.clampWhenFinished = once;
        return action;
      }) as [AnimationAction, AnimationAction];
    };
    for (const name of CLIPS) this.actions.set(name, pair(name, name === 'Jump_Start' || name === 'Jump_Land'));
    for (const name of MOVES) {
      const [, upper] = pair(name, name !== 'Pistol_Aim_Neutral');
      upper.weight = 0;
      this.moves.set(name, upper);
    }
    this.fall = pair(FALL, true);
    for (const a of this.fall) a.weight = 0;
    for (const a of this.actions.get('Idle_Loop')!) a.play();
  }

  private bone(name: string): Object3D {
    const b = this.bones.get(name);
    if (!b) throw new Error(`Courier model is missing the ${name} bone`);
    return b;
  }

  /** Starts a blow. The clip is timed so that it connects when the host says it does. */
  strike(name: StrikeName): void {
    const windup = STRIKES[name].windup / TICK_RATE;
    if (name === 'kick') {
      this.kicking = 1e-6;
      return;
    }
    this.otherHand = !this.otherHand;
    const move: Move = name === 'swing' ? 'Sword_Attack' : this.otherHand ? 'Punch_Jab' : 'Punch_Cross', b = BLOWS[move]!, action = this.moves.get(move)!;
    action.reset().play();
    action.time = b.from;
    action.timeScale = (b.hit - b.from) / windup;
    this.blow = { move, left: (b.to - b.from) / action.timeScale };
  }
  shot(): void {
    this.raised = 0.7;
    this.recoil = 1;
  }
  /** @param push Direction and strength of the hit, used if it knocks them out. */
  flinch(push: Vector3): void {
    this.push.copy(push);
    if (this.flinching > 0.1) return;
    this.flinching = 0.3;
    this.moves.get('Hit_Chest')!.reset().play();
  }

  /** End of the barrel in the world, or null without a gun in hand. */
  muzzle(): Vector3 | null {
    const { name, model } = this.weapon;
    if (!model || !isGun(name)) return null;
    model.updateWorldMatrix(true, false);
    return model.localToWorld(new Vector3(0, MUZZLE[name].y, MUZZLE[name].z));
  }

  /** Seated pose. Call instead of update() while in a vehicle. */
  drive(dt: number): void {
    this.play('Driving_Loop');
    this.bag.visible = false;
    this.settle();
    this.hold('fists');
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
    for (const m of this.skins) m.dispose();
  }

  get clip(): string {
    return this.current;
  }

  update(look: Look, dt: number): void {
    const { state, jumped } = look;
    this.bag.visible = true;
    if (look.out) return this.collapse(look, dt);
    if (this.ragdoll) this.settle();
    this.opacity(look.ghost ? 0.55 : 1);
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
    // Backing away while aiming plays the walk in reverse.
    const backward = state.vx * Math.sin(state.facing) + state.vz * Math.cos(state.facing) < -0.3 ? -1 : 1;
    if (next in CLIP_SPEED) for (const a of this.actions.get(next)!) a.timeScale = backward * Math.min(1.8, Math.max(0.5, speed / CLIP_SPEED[next as keyof typeof CLIP_SPEED]));
    this.hold(look.weapon);
    this.layer(look, dt);
    this.restore();
    this.mixer.update(dt);
    this.adjust(look, dt);
  }

  /** Shares the body between moving, fighting and lying down. */
  private layer(look: Look, dt: number): void {
    const near = (a: number, b: number, seconds: number): number => a + Math.max(-dt / seconds, Math.min(dt / seconds, b - a));
    this.raised = Math.max(0, this.raised - dt);
    this.flinching = Math.max(0, this.flinching - dt);
    if (this.blow && (this.blow.left -= dt) <= 0) this.blow = null;
    this.aim = look.aiming || this.raised > 0;
    const reload = this.moves.get('Pistol_Reload')!;
    if (look.reloading && reload.weight === 0) {
      reload.reset().play();
      reload.timeScale = look.weapon === 'rifle' ? 0.8 : 1.2;
    }
    const wanted: Partial<Record<Move, boolean>> = {
      [this.blow?.move ?? '']: true,
      Pistol_Reload: look.reloading, Pistol_Aim_Neutral: isGun(look.weapon) && this.aim && !this.blow && !look.reloading,
      Hit_Chest: this.flinching > 0 && !this.blow,
    };
    let arms = 0;
    for (const [name, action] of this.moves) {
      action.weight = near(action.weight, wanted[name] ? 1 : 0, 0.09);
      if (action.weight > 0 && !action.isRunning() && name === 'Pistol_Aim_Neutral') action.play();
      if (action.weight === 0) action.stop();
      arms += action.weight;
    }
    this.fallen = look.down ? this.fallen + dt : 0;
    const [legs] = this.fall, lying = look.down && this.fallen < DOWN - 0.35 ? 1 : 0;
    if (lying && legs.weight === 0) for (const a of this.fall) {
      a.reset().play();
      a.time = 0.55;
      a.timeScale = 1.9;
    }
    for (const a of this.fall) {
      a.weight = near(a.weight, lying, lying ? 0.12 : 0.35);
      if (a.weight === 0) a.stop();
    }
    for (const [lower, upper] of this.actions.values()) {
      lower.weight = 1 - legs.weight;
      upper.weight = Math.max(0, 1 - arms) * (1 - legs.weight);
    }
  }

  private restore(): void {
    for (const [bone, { q, p }] of this.changed) {
      bone.quaternion.copy(q);
      bone.position.copy(p);
    }
    this.changed.clear();
  }
  private touch(bone: Object3D): Object3D {
    if (!this.changed.has(bone)) this.changed.set(bone, { q: bone.quaternion.clone(), p: bone.position.clone() });
    return bone;
  }
  /** Turns a bone around an axis given in world space. */
  private twist(name: string, axis: Vector3, angle: number): void {
    this.turn(name, new Quaternion().setFromAxisAngle(axis, angle));
  }
  private turn(name: string, by: Quaternion): void {
    const bone = this.touch(this.bone(name)), parent = bone.parent!.getWorldQuaternion(new Quaternion());
    bone.quaternion.premultiply(parent.clone().invert().multiply(by).multiply(parent));
  }

  /** Everything that no clip covers: aiming up and down, recoil, the kick, and the two-handed rifle hold. */
  private adjust(look: Look, dt: number): void {
    const body = this.root.getWorldQuaternion(new Quaternion()), side = X.clone().applyQuaternion(body);
    const aim = this.moves.get('Pistol_Aim_Neutral')!.weight * (1 - this.fall[0].weight);
    this.recoil = Math.max(0, this.recoil - dt * 9);
    if (aim > 0) for (const s of ['spine002', 'spine003']) this.twist(s, side, -(look.pitch + this.recoil * 0.05) * 0.5 * aim);
    if (this.kicking > 0) this.kick(side, dt);
    const { name, model } = this.weapon;
    if (!model) return;

    const hand = this.bone('handR'), turned = hand.getWorldQuaternion(new Quaternion());
    const along = Y.clone().applyQuaternion(turned), thumb = this.thumb.clone().applyQuaternion(turned);
    const at = hand.getWorldPosition(new Vector3()).addScaledVector(along, 0.075);
    const cross = thumb.clone().cross(along).normalize();
    // A gun points along the forearm. A bat stands out past the thumb.
    const held = new Quaternion().setFromRotationMatrix(name === 'bat' ? new Matrix4().makeBasis(cross, thumb, cross.clone().cross(thumb)) : new Matrix4().makeBasis(cross, thumb.clone(), along));
    if (aim > 0 && isGun(name)) {
      const line = body.clone().multiply(new Quaternion().setFromAxisAngle(X, -look.pitch - this.recoil * 0.06));
      if (name === 'rifle') {
        const chest = this.bone('spine003').getWorldPosition(new Vector3());
        const grip = new Vector3(-0.13, 0.05, 0.2 - this.recoil * 0.035).applyQuaternion(line).add(chest);
        at.lerp(grip, aim);
        const down = new Vector3(0, -1, 0);
        this.reach('R', grip.clone().addScaledVector(Z.clone().applyQuaternion(line), -0.06), down.clone().addScaledVector(side, -0.7), aim);
        this.reach('L', new Vector3(0.02, 0.0, 0.2).applyQuaternion(line).add(grip), down.clone().addScaledVector(side, 0.5), aim);
      }
      held.slerp(line, aim);
    }
    const inverse = body.invert();
    model.quaternion.copy(inverse).multiply(held);
    model.position.copy(this.root.worldToLocal(at));
  }

  /** Original move: knee up, foot out, and back down. */
  private kick(side: Vector3, dt: number): void {
    this.kicking += dt;
    const hit = STRIKES.kick.windup / TICK_RATE, t = this.kicking;
    if (t > hit + 0.35) {
      this.kicking = 0;
      return;
    }
    const ease = (v: number): number => v * v * (3 - 2 * v);
    const raise = t < hit ? ease(Math.min(1, t / (hit * 0.6))) : 1 - ease((t - hit) / 0.35);
    const extend = t < hit * 0.55 ? 0 : t < hit ? ease((t - hit * 0.55) / (hit * 0.45)) : 1 - ease(Math.min(1, (t - hit) / 0.2));
    this.twist('spine001', side, -0.3 * raise);
    this.twist('thighR', side, -1.5 * raise + 0.3 * raise * 0.3);
    this.twist('shinR', side, 1.6 * raise * (1 - extend));
  }

  /** Bends an arm so its hand reaches a point, with the elbow towards a direction. */
  private reach(hand: 'L' | 'R', target: Vector3, elbow: Vector3, amount: number): void {
    const where = (n: string): Vector3 => this.bone(n + hand).getWorldPosition(new Vector3());
    const a = where('upper_arm'), b = where('forearm'), c = where('hand');
    const goal = c.clone().lerp(target, amount), upper = a.distanceTo(b), lower = b.distanceTo(c), way = goal.clone().sub(a);
    const far = Math.min(way.length(), (upper + lower) * 0.995);
    way.normalize();
    const bend = Math.acos(Math.max(-1, Math.min(1, (upper * upper + far * far - lower * lower) / (2 * upper * far))));
    const out = elbow.clone().addScaledVector(way, -elbow.dot(way)).normalize();
    const joint = a.clone().addScaledVector(way, Math.cos(bend) * upper).addScaledVector(out, Math.sin(bend) * upper);
    this.turn(`upper_arm${hand}`, new Quaternion().slerp(new Quaternion().setFromUnitVectors(b.clone().sub(a).normalize(), joint.sub(a).normalize()), amount));
    const b2 = where('forearm'), c2 = where('hand');
    this.turn(`forearm${hand}`, new Quaternion().slerp(new Quaternion().setFromUnitVectors(c2.sub(b2).normalize(), a.clone().addScaledVector(way, far).sub(b2).normalize()), amount));
  }

  private hold(name: WeaponName): void {
    if (this.weapon.name === name) return;
    this.weapon.model?.removeFromParent();
    const model = weaponModel(name);
    if (model) this.root.add(model);
    this.weapon = { name, model };
  }

  /** Falls loosely, lies still, then fades before coming back somewhere else. */
  private collapse(look: Look, dt: number): void {
    if (!this.ragdoll) {
      this.hold('fists');
      this.root.updateMatrixWorld(true);
      for (const b of this.bones.values()) this.touch(b);
      const { vx, vz } = look.state;
      this.ragdoll = new Ragdoll(this.bones, new Vector3(vx, 0, vz).add(this.push), this.root.position.y);
      this.outFor = 0;
      this.current = 'Idle_Loop';
    }
    this.outFor += dt;
    this.ragdoll.update(dt);
    const left = Math.max(0, Math.min(1, 4.4 - this.outFor));
    this.opacity(left);
    // Otherwise its shadow would stay behind.
    if (left < 0.05) this.root.visible = false;
  }

  /** Forgets every fight pose, for standing up again or sitting down. */
  private settle(): void {
    this.restore();
    this.blow = null;
    this.kicking = this.flinching = this.raised = this.fallen = 0;
    this.push.set(0, 0, 0);
    this.opacity(1);
    for (const a of [...this.moves.values(), ...this.fall]) {
      a.weight = 0;
      a.stop();
    }
    for (const [name, pair] of this.actions) for (const a of pair) {
      a.weight = 1;
      if (!this.ragdoll) continue;
      a.stop();
      if (name === this.current) a.play();
    }
    this.ragdoll = null;
  }

  private opacity(value: number): void {
    if (this.skins[0]!.opacity === value) return;
    for (const m of [...this.skins, ...this.bag.children.map((b) => (b as Mesh).material as MeshStandardMaterial)]) {
      if (m.transparent !== value < 1) {
        m.transparent = value < 1;
        m.needsUpdate = true;
      }
      m.opacity = value;
    }
  }

  private play(next: Clip): void {
    if (next === this.current) return;
    const bothMoving = this.current in CLIP_SPEED && next in CLIP_SPEED;
    this.actions.get(next)!.forEach((to, i) => {
      const from = this.actions.get(this.current)![i]!;
      to.reset();
      // Keep the same foot forward when changing gait.
      if (bothMoving) to.time = (from.time / from.getClip().duration) * to.getClip().duration;
      to.play();
      from.crossFadeTo(to, next === 'Jump_Start' ? 0.08 : 0.18, false);
    });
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
