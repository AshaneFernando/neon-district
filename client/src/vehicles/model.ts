import { BoxGeometry, BufferAttribute, Color, CylinderGeometry, ExtrudeGeometry, Group, Mesh, MeshPhysicalMaterial, MeshStandardMaterial, Shape, TorusGeometry, type BufferGeometry, type Material } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { VEHICLES, type VehicleKind } from '@calder/shared';
import { RIDE_HEIGHT, type VehicleBody } from '../physics/vehicleBody.ts';

type Pt = readonly [number, number];
/** Side view of each car as [forward, up] in metres, from the ground at the middle of the car. */
interface Profile { body: Pt[]; cabin: Pt[]; roof: Pt[]; inset: number; hood: number; tail: number; belt: number }
const PROFILES: Record<VehicleKind, Profile> = {
  hatchback: {
    body: [[-1.92, 0.34], [-1.95, 0.62], [-1.88, 0.95], [-1.7, 1.0], [0.72, 0.98], [1.7, 0.84], [1.92, 0.66], [1.94, 0.36]],
    cabin: [[-1.8, 0.97], [-1.42, 1.4], [0.05, 1.42], [0.85, 0.96]], roof: [[-1.5, 1.38], [-1.42, 1.45], [0.02, 1.47], [0.14, 1.38]], inset: 0.13, hood: 0.8, tail: 0.84, belt: 0.98,
  },
  coupe: {
    body: [[-2.17, 0.36], [-2.2, 0.66], [-2.1, 0.88], [-1.5, 0.92], [0.55, 0.86], [1.75, 0.7], [2.15, 0.54], [2.18, 0.32]],
    cabin: [[-1.75, 0.89], [-0.85, 1.19], [-0.15, 1.2], [0.82, 0.84]], roof: [[-0.98, 1.16], [-0.85, 1.23], [-0.18, 1.24], [-0.02, 1.16]], inset: 0.17, hood: 0.58, tail: 0.76, belt: 0.88,
  },
  van: {
    body: [[-2.54, 0.36], [-2.55, 1.2], [-2.52, 2.02], [-2.36, 2.15], [1.0, 2.15], [1.12, 2.1], [1.75, 1.22], [2.4, 1.02], [2.54, 0.8], [2.55, 0.38]],
    cabin: [[1.02, 1.26], [1.02, 2.0], [1.16, 2.0], [1.72, 1.26]], roof: [], inset: -0.012, hood: 0.86, tail: 1.05, belt: 1.24,
  },
};

const tinted = (g: BufferGeometry, hex: number): BufferGeometry => {
  const plain = g.index ? g.toNonIndexed() : g;
  const c = new Color(hex), n = plain.getAttribute('position').count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
  plain.setAttribute('color', new BufferAttribute(a, 3));
  return plain;
};
const block = (w: number, h: number, l: number, x: number, y: number, z: number, hex: number): BufferGeometry => tinted(new BoxGeometry(w, h, l).translate(x, y, z), hex);

/** Pulls a side view across the car's width with softened edges. */
function extrude(points: Pt[], width: number, bevel: number, arches?: { z: number[]; r: number }, coarse = false): BufferGeometry {
  const s = new Shape();
  const [first, ...rest] = points;
  s.moveTo(first![0], first![1]);
  for (const [z, y] of rest) s.lineTo(z, y);
  if (arches) {
    // Run back along the sill, cutting a half circle over each wheel. Front wheel first.
    const y = points[0]![1];
    for (const z of [...arches.z].sort((a, b) => b - a)) {
      s.lineTo(z + arches.r, y);
      s.absarc(z, y, arches.r, 0, Math.PI, false);
    }
  }
  s.closePath();
  const g = new ExtrudeGeometry(s, { depth: width - bevel * 2, bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel, bevelSegments: coarse ? 1 : 2, bevelOffset: -bevel, curveSegments: coarse ? 3 : 10 });
  // The shape is drawn as (forward, up), so swing it round to face +Z.
  return g.translate(0, 0, -(width - bevel * 2) / 2).rotateY(-Math.PI / 2);
}

const glass = new MeshStandardMaterial({ color: 0x0f1a1f, roughness: 0.06, metalness: 0.2, transparent: true, opacity: 0.62 });
const trim = new MeshStandardMaterial({ vertexColors: true, roughness: 0.6 });
const rubber = new MeshStandardMaterial({ color: 0x17181a, roughness: 0.92 });
const alloy = new MeshStandardMaterial({ color: 0xb8bdc2, roughness: 0.3, metalness: 0.85 });

/** What the player sees. Body and wheels are placed from physics each frame. */
export class VehicleModel {
  readonly root = new Group();
  private readonly wheels: Group[] = [];
  readonly paint: MeshPhysicalMaterial;
  readonly headlamp = new MeshStandardMaterial({ color: 0xf4f6f2, emissive: 0xfff1d6, emissiveIntensity: 0, roughness: 0.2 });
  readonly tailLamp = new MeshStandardMaterial({ color: 0x6d1410, emissive: 0xff2a18, emissiveIntensity: 0, roughness: 0.3 });

  /** @param coarse The simple shape used for cars in the distance. */
  constructor(private readonly physics: VehicleBody, tint: number, coarse = false) {
    const { kind } = physics;
    const s = VEHICLES[kind], p = PROFILES[kind];
    const chassis = new Group();
    chassis.position.y = -RIDE_HEIGHT;
    const paint = (this.paint = new MeshPhysicalMaterial({ color: tint, roughness: 0.42, metalness: 0.15, clearcoat: 0.8, clearcoatRoughness: 0.12 }));
    const add = (g: BufferGeometry, m: Material, shadow = true): void => {
      const mesh = new Mesh(g, m);
      mesh.castShadow = shadow;
      mesh.receiveShadow = true;
      chassis.add(mesh);
    };
    const archR = s.wheelRadius + 0.09, z = s.wheelBase / 2, halfL = s.length / 2, halfW = s.width / 2;
    const painted = [extrude(p.body, s.width, 0.07, { z: [z, -z], r: archR }, coarse)];
    if (p.roof.length) painted.push(extrude(p.roof, s.width - p.inset * 2 - 0.04, 0.03, undefined, coarse));
    if (p.roof.length) {
      // Front and rear pillars join the body to the roof along the edges of the glass.
      for (const [low, high] of [[p.cabin[0]!, p.cabin[1]!], [p.cabin[3]!, p.cabin[2]!]] as const) {
        const dz = high[0] - low[0], dy = high[1] - low[1];
        for (const x of [-1, 1]) painted.push(new BoxGeometry(0.07, Math.hypot(dz, dy) + 0.06, 0.09).rotateX(Math.atan2(dz, dy)).translate(x * (halfW - p.inset - 0.035), (low[1] + high[1]) / 2, (low[0] + high[0]) / 2));
      }
    }
    add(mergeGeometries(painted.map((g) => (g.index ? g.toNonIndexed() : g))), paint);
    add(extrude(p.cabin, s.width - p.inset * 2, 0.02, undefined, coarse), glass, false);

    const dark = 0x1d2023, parts = [
      block(s.width * 0.86, 0.16, s.length * 0.92, 0, 0.36, 0, dark),
      block(s.width * 0.96, 0.2, 0.16, 0, 0.42, halfL - 0.03, dark), block(s.width * 0.96, 0.2, 0.16, 0, 0.44, -halfL + 0.03, dark),
      block(s.width * 0.5, 0.12, 0.05, 0, p.hood - 0.08, halfL + (kind === 'van' ? -0.02 : -0.06), 0x101214),
      block(0.52, 0.12, 0.02, 0, 0.45, halfL + 0.06, 0xe8e4da), block(0.52, 0.12, 0.02, 0, 0.5, -halfL - 0.06, 0xe8c95a),
      // Wheel wells hide the hollow inside of the body.
      block(s.width * 0.8, archR, archR * 2, 0, 0.34 + archR / 2, z, 0x0c0d0e), block(s.width * 0.8, archR, archR * 2, 0, 0.34 + archR / 2, -z, 0x0c0d0e),
    ];
    if (!coarse) for (const x of [-1, 1]) {
      // Mirrors, door handles and shut lines.
      parts.push(block(0.2, 0.13, 0.1, x * (halfW + 0.06), p.belt + 0.08, kind === 'van' ? 1.5 : 0.55, dark));
      parts.push(block(0.015, 0.03, 0.16, x * (halfW + 0.004), p.belt - 0.14, kind === 'van' ? 0.95 : -0.3, 0x2a2d30));
      for (const d of kind === 'van' ? [0.75, 1.62] : [-0.52, 0.62]) parts.push(block(0.006, p.belt - 0.5, 0.012, x * (halfW + 0.001), (p.belt + 0.42) / 2, d, 0x111315));
    }
    if (kind === 'van') parts.push(block(0.012, 1.55, 0.012, 0, 1.2, -halfL - 0.004, 0x111315), block(s.width + 0.006, 0.1, 3.2, 0, 1.12, -0.85, 0x2f6b62));
    if (kind === 'coupe') parts.push(block(s.width * 0.84, 0.04, 0.26, 0, 1.06, -halfL + 0.2, dark), block(0.05, 0.16, 0.12, 0.6, 0.98, -halfL + 0.2, dark), block(0.05, 0.16, 0.12, -0.6, 0.98, -halfL + 0.2, dark));
    if (kind !== 'van' && !coarse) {
      for (const x of [-0.36, 0.36]) parts.push(block(0.46, 0.12, 0.5, x, 0.36 + s.seat.y * 0.5, -0.12, 0x2b2724), block(0.44, 0.58, 0.12, x, 0.68 + s.seat.y * 0.5, -0.45, 0x2b2724));
    }
    add(mergeGeometries(parts), trim);

    const lamps = (m: Material, y: number, at: number, w: number, h: number): void => add(mergeGeometries([-1, 1].map((x) => new BoxGeometry(w, h, 0.07).translate(x * (halfW - w / 2 - 0.08), y, at))), m, false);
    lamps(this.headlamp, p.hood - 0.09, halfL - (kind === 'van' ? 0.02 : 0.05), 0.34, 0.13);
    lamps(this.tailLamp, p.tail - 0.1, -halfL + 0.0, kind === 'van' ? 0.14 : 0.36, kind === 'van' ? 0.42 : 0.11);
    this.root.add(chassis);

    if (coarse) {
      const r = s.wheelRadius, wheel = new CylinderGeometry(r, r, 0.2, 9).rotateZ(Math.PI / 2), hub = new CylinderGeometry(r * 0.6, r * 0.6, 0.22, 7).rotateZ(Math.PI / 2);
      for (const w of physics.wheels) for (const [g, m] of [[wheel, rubber], [hub, alloy]] as const) {
        const mesh = new Mesh(g, m);
        mesh.position.set(w.x, w.y, w.z);
        this.root.add(mesh);
      }
      return;
    }
    const r = s.wheelRadius, tyre = mergeGeometries([new CylinderGeometry(r * 0.97, r * 0.97, 0.2, 22, 1, true).rotateZ(Math.PI / 2), new TorusGeometry(r * 0.83, r * 0.17, 8, 22).rotateY(Math.PI / 2).scale(1.35, 1, 1)]);
    const rim: BufferGeometry[] = [new CylinderGeometry(r * 0.66, r * 0.66, 0.15, 18).rotateZ(Math.PI / 2)];
    for (let i = 0; i < 5; i++) rim.push(new BoxGeometry(0.21, r * 0.6, r * 0.17).translate(0, r * 0.32, 0).rotateX((i / 5) * Math.PI * 2));
    const rimGeometry = mergeGeometries(rim);
    for (const w of physics.wheels) {
      const g = new Group();
      g.rotation.order = 'YXZ';
      g.position.set(w.x, w.y, w.z);
      for (const [geometry, material] of [[tyre, rubber], [rimGeometry, alloy]] as const) {
        const m = new Mesh(geometry, material);
        // The rim sits inside the tyre, so its shadow would never be seen.
        m.castShadow = material === rubber;
        g.add(m);
      }
      this.wheels.push(g);
      this.root.add(g);
    }
  }

  /** Moves the whole car to where physics has it. */
  place(alpha: number): void {
    const p = this.physics;
    this.root.position.lerpVectors(p.previousPosition, p.position, alpha).add(p.offset);
    this.root.quaternion.slerpQuaternions(p.previousRotation, p.rotation, alpha);
  }

  /** Wheels and lamps, for cars seen up close. */
  detail(lights: number): void {
    const p = this.physics;
    this.wheels.forEach((g, i) => {
      const w = p.wheels[i]!;
      g.position.y = w.y;
      g.rotation.set(w.spin, w.front ? p.steer : 0, 0);
    });
    this.headlamp.emissiveIntensity = lights * 4;
    this.tailLamp.emissiveIntensity = p.braking ? 4 : lights * 1.1;
  }
}
