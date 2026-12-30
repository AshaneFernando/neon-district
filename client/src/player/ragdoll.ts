import { Matrix4, Quaternion, Vector3, type Object3D } from 'three';

const RADIUS = 0.09;
const GRAVITY = 9.81;
const STEP = 1 / 60;
/** Bones that become loose points. Three.js strips dots from node names on load. */
const POINTS = ['hips', 'spine003', 'head', 'upper_armL', 'upper_armR', 'forearmL', 'forearmR', 'handL', 'handR', 'thighL', 'thighR', 'shinL', 'shinR', 'footL', 'footR'] as const;
type Name = (typeof POINTS)[number];
const LINKS: [Name, Name][] = [
  // The trunk is braced so it keeps its shape.
  ['hips', 'spine003'], ['spine003', 'upper_armL'], ['spine003', 'upper_armR'], ['upper_armL', 'upper_armR'], ['hips', 'thighL'], ['hips', 'thighR'], ['thighL', 'thighR'],
  ['upper_armL', 'thighL'], ['upper_armR', 'thighR'], ['upper_armL', 'thighR'], ['upper_armR', 'thighL'], ['spine003', 'head'], ['head', 'upper_armL'], ['head', 'upper_armR'],
  ['upper_armL', 'forearmL'], ['forearmL', 'handL'], ['upper_armR', 'forearmR'], ['forearmR', 'handR'], ['thighL', 'shinL'], ['shinL', 'footL'], ['thighR', 'shinR'], ['shinR', 'footR'],
];
/** Bones turned by the line from their own point to the next, parents first. */
const LIMBS: [Name, Name][] = [
  ['upper_armL', 'forearmL'], ['forearmL', 'handL'], ['upper_armR', 'forearmR'], ['forearmR', 'handR'], ['thighL', 'shinL'], ['shinL', 'footL'], ['thighR', 'shinR'], ['shinR', 'footR'],
];

/** A body that falls loosely. It is only for show: the simulation knows nothing about it. */
export class Ragdoll {
  private readonly at = new Map<Name, Vector3>();
  private readonly before = new Map<Name, Vector3>();
  private readonly lengths: number[];
  private readonly start = new Map<Name, Quaternion>();
  private readonly startDirection = new Map<Name, Vector3>();
  private readonly hipsBasis: Quaternion;
  private readonly chestBasis: Quaternion;
  private left = 0;

  /** @param velocity What they were doing, plus the push that felled them. @param floor Height of the ground. */
  constructor(private readonly bones: Map<string, Object3D>, velocity: Vector3, private readonly floor: number) {
    for (const name of POINTS) {
      const bone = this.bone(name), p = bone.getWorldPosition(new Vector3());
      this.at.set(name, p);
      // Higher parts carry more of the push, so the body topples instead of sliding.
      this.before.set(name, p.clone().addScaledVector(velocity, -STEP * Math.min(1.3, Math.max(0.2, (p.y - floor) / 1.1))));
      this.start.set(name, bone.getWorldQuaternion(new Quaternion()));
    }
    this.lengths = LINKS.map(([a, b]) => this.p(a).distanceTo(this.p(b)));
    for (const [a, b] of LIMBS) this.startDirection.set(a, this.p(b).clone().sub(this.p(a)).normalize());
    this.startDirection.set('head', this.p('head').clone().sub(this.p('spine003')).normalize());
    this.hipsBasis = this.basis('hips', 'spine003', 'thighL', 'thighR').invert();
    this.chestBasis = this.basis('hips', 'head', 'upper_armL', 'upper_armR').invert();
  }

  private bone(name: Name): Object3D {
    return this.bones.get(name)!;
  }
  private p(name: Name): Vector3 {
    return this.at.get(name)!;
  }
  private basis(low: Name, high: Name, left: Name, right: Name): Quaternion {
    const x = this.p(left).clone().sub(this.p(right)).normalize(), up = this.p(high).clone().sub(this.p(low));
    const z = x.clone().cross(up).normalize();
    return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, z.clone().cross(x), z));
  }

  update(dt: number): void {
    this.left = Math.min(0.1, this.left + dt);
    for (; this.left >= STEP; this.left -= STEP) this.step();
    this.pose();
  }

  private step(): void {
    const low = this.floor + RADIUS;
    for (const name of POINTS) {
      const p = this.p(name), b = this.before.get(name)!, v = p.clone().sub(b).multiplyScalar(0.99);
      if (p.y <= low + 0.01) {
        v.x *= 0.8;
        v.z *= 0.8;
      }
      b.copy(p);
      p.add(v);
      p.y -= GRAVITY * STEP * STEP;
    }
    for (let i = 0; i < 8; i++) {
      LINKS.forEach(([a, b], n) => {
        const pa = this.p(a), pb = this.p(b), d = pb.clone().sub(pa), length = d.length() || 1e-6;
        d.multiplyScalar((length - this.lengths[n]!) / length / 2);
        pa.add(d);
        pb.sub(d);
      });
      for (const p of this.at.values()) p.y = Math.max(low, p.y);
    }
  }

  private turn(name: Name, world: Quaternion): void {
    const bone = this.bone(name), parent = bone.parent!.getWorldQuaternion(new Quaternion());
    bone.quaternion.copy(parent.invert().multiply(world));
  }

  private pose(): void {
    const hips = this.bone('hips');
    hips.position.copy(hips.parent!.worldToLocal(this.p('hips').clone()));
    this.turn('hips', this.basis('hips', 'spine003', 'thighL', 'thighR').multiply(this.hipsBasis).multiply(this.start.get('hips')!));
    this.turn('spine003', this.basis('hips', 'head', 'upper_armL', 'upper_armR').multiply(this.chestBasis).multiply(this.start.get('spine003')!));
    const along = (name: Name, from: Name, to: Name): void => {
      const d = this.p(to).clone().sub(this.p(from)).normalize();
      this.turn(name, new Quaternion().setFromUnitVectors(this.startDirection.get(name)!, d).multiply(this.start.get(name)!));
    };
    along('head', 'spine003', 'head');
    for (const [a, b] of LIMBS) along(a, a, b);
  }
}
