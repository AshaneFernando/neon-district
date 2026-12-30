import {
  AdditiveBlending, BoxGeometry, BufferAttribute, BufferGeometry, Color, CylinderGeometry, DynamicDrawUsage, Group, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial,
  MeshStandardMaterial, NormalBlending, Points, Quaternion, RingGeometry, ShaderMaterial, Vector3, type Object3D, type Scene,
} from 'three';
import { combatPlaces, SAFE_RADIUS, TARGET, type CashDrop, type City, type PickupKind } from '@calder/shared';
import { weaponModel } from '../player/weapons.ts';
import { merged } from './merge.ts';
import { LIMPING, type VehicleBody } from '../physics/vehicleBody.ts';

const PARTICLES = 320;
const TRACERS = 24;
const TRACER_SPEED = 260;
const SHOW = 110;

interface Particle { at: Vector3; v: Vector3; age: number; life: number; size: number; grow: number; color: Color; alpha: number; rise: number }
interface Tracer { from: Vector3; d: Vector3; length: number; gone: number }

const flat = (color: number, roughness = 0.6): MeshStandardMaterial => new MeshStandardMaterial({ color, roughness });

function pickupModel(kind: PickupKind): Group {
  if (kind === 'bat' || kind === 'pistol' || kind === 'rifle') {
    const g = new Group(), m = weaponModel(kind)!;
    if (kind === 'bat') m.position.y = -0.3;
    else m.position.z = kind === 'rifle' ? -0.15 : -0.05;
    m.scale.setScalar(kind === 'pistol' ? 1.7 : 1.15);
    return g.add(m);
  }
  const g = new Group();
  const part = (w: number, h: number, d: number, m: MeshStandardMaterial, x = 0, y = 0, z = 0): void => {
    const mesh = new Mesh(new BoxGeometry(w, h, d), m);
    mesh.position.set(x, y, z);
    g.add(mesh);
  };
  if (kind === 'armor') {
    const cloth = flat(0x2f6f8f, 0.9), plate = flat(0x23424a, 0.7);
    part(0.42, 0.42, 0.2, cloth);
    part(0.3, 0.26, 0.24, plate, 0, -0.02);
    for (const x of [-0.14, 0.14]) part(0.09, 0.16, 0.2, cloth, x, 0.27);
  } else {
    const box = flat(0xf4ead0), plus = flat(0x2f8f6a);
    part(0.42, 0.3, 0.18, box);
    part(0.2, 0.065, 0.2, plus);
    part(0.065, 0.2, 0.2, plus);
    part(0.16, 0.05, 0.06, plus, 0, 0.17);
  }
  return new Group().add(merged(g));
}

/** Everything seen in a fight that is not a person: things to pick up, targets, bullets, sparks, smoke and safe-zone edges. */
export class FightView {
  private readonly particles: Particle[] = [];
  private readonly tracers: Tracer[] = [];
  private readonly points: Points<BufferGeometry, ShaderMaterial>;
  private readonly lines: InstancedMesh;
  private readonly pickups: { root: Group; spin: Group }[];
  private readonly targets: Group[];
  private readonly cash = new Map<number, Group>();
  private readonly rings: Mesh[];
  private readonly smokeAt = new Map<VehicleBody, number>();
  private time = 0;

  constructor(private readonly scene: Scene, city: City) {
    const { pickups, targets } = combatPlaces();
    const glow = new MeshBasicMaterial({ color: 0xf2b84b, transparent: true, opacity: 0.55, depthWrite: false });
    const ring = new RingGeometry(0.42, 0.52, 32).rotateX(-Math.PI / 2);
    const models = new Map<PickupKind, Group>();
    this.pickups = pickups.map((p) => {
      if (!models.has(p.kind)) models.set(p.kind, pickupModel(p.kind));
      const root = new Group(), spin = models.get(p.kind)!.clone(), base = new Mesh(ring, glow);
      base.position.y = 0.03;
      spin.position.y = 0.75;
      root.position.set(p.x, p.y, p.z);
      root.add(spin, base);
      scene.add(root);
      return { root, spin };
    });
    const post = flat(0x5b4a3a, 0.9), white = flat(0xf4ead0), red = flat(0xc8452e);
    const parts = new Group(), pole = new Mesh(new BoxGeometry(0.07, TARGET.y, 0.07), post);
    pole.position.y = TARGET.y / 2;
    parts.add(pole);
    [[TARGET.radius, white], [0.3, red], [0.18, white], [0.08, red]].forEach(([r, m], i) => {
      const disc = new Mesh(new CylinderGeometry(r as number, r as number, 0.04, 28).rotateX(Math.PI / 2), m as MeshStandardMaterial);
      disc.position.set(0, TARGET.y, 0.02 + i * 0.006);
      parts.add(disc);
    });
    const target = merged(parts);
    this.targets = targets.map((t) => {
      const g = new Group().add(target.clone());
      g.position.set(t.x, t.y, t.z);
      g.rotation.y = t.yaw;
      scene.add(g);
      return g;
    });
    // A dashed circle on the ground shows where nobody can be hurt.
    const edge = new MeshBasicMaterial({ color: 0x8fc3bd, transparent: true, opacity: 0.5, depthWrite: false });
    this.rings = city.spawns.map((s) => {
      const parts = new BufferGeometry(), positions: number[] = [];
      for (let i = 0; i < 48; i++) {
        const a = (i / 48) * Math.PI * 2, b = a + Math.PI / 48, r = SAFE_RADIUS, w = 0.14;
        const c = (angle: number, at: number): [number, number, number] => [Math.cos(angle) * at, 0, Math.sin(angle) * at];
        positions.push(...c(a, r), ...c(b, r), ...c(b, r + w), ...c(a, r), ...c(b, r + w), ...c(a, r + w));
      }
      parts.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
      const m = new Mesh(parts, edge);
      edge.side = 2;
      m.position.set(s.x, s.y + 0.06, s.z);
      scene.add(m);
      return m;
    });

    this.lines = new InstancedMesh(new BoxGeometry(0.022, 0.022, 1), new MeshBasicMaterial({ color: new Color(4, 2.8, 1.3), transparent: true, opacity: 0.8, blending: AdditiveBlending, depthWrite: false }), TRACERS);
    this.lines.frustumCulled = false;
    this.lines.count = 0;
    scene.add(this.lines);

    const g = new BufferGeometry();
    for (const [name, size] of [['position', 3], ['color', 4], ['size', 1]] as const) g.setAttribute(name, new BufferAttribute(new Float32Array(PARTICLES * size), size).setUsage(DynamicDrawUsage));
    this.points = new Points(g, new ShaderMaterial({
      transparent: true, depthWrite: false, blending: NormalBlending, uniforms: { height: { value: 1 } },
      vertexShader: `attribute float size; attribute vec4 color; varying vec4 tint; uniform float height;
void main() { tint = color; vec4 p = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * p; gl_PointSize = min(256.0, size * height * projectionMatrix[1][1] / max(0.1, -p.z)); }`,
      fragmentShader: `varying vec4 tint; void main() { float r = length(gl_PointCoord - 0.5) * 2.0; float a = tint.a * (1.0 - smoothstep(0.25, 1.0, r)); if (a < 0.01) discard; gl_FragColor = vec4(tint.rgb, a); }`,
    }));
    this.points.frustumCulled = false;
    scene.add(this.points);
  }

  private puff(at: Vector3, v: Vector3, life: number, size: number, grow: number, color: Color, alpha: number, rise = 0): void {
    if (this.particles.length >= PARTICLES) this.particles.shift();
    this.particles.push({ at: at.clone(), v, age: 0, life, size, grow, color, alpha, rise });
  }

  /** @param muzzle End of the barrel, so the streak starts at the gun although the shot is judged from the camera. */
  shot(muzzle: Vector3, end: Vector3, solid: boolean): void {
    const d = end.clone().sub(muzzle), length = d.length();
    if (length > 0.5) {
      if (this.tracers.length >= TRACERS) this.tracers.shift();
      this.tracers.push({ from: muzzle.clone(), d: d.divideScalar(length), length, gone: 0 });
    }
    const flash = new Color(5, 3.2, 1.2);
    this.puff(muzzle, new Vector3(), 0.05, 0.42, -3, flash, 0.95);
    this.puff(muzzle.clone().addScaledVector(d, 0.12), new Vector3(), 0.04, 0.26, -3, flash, 0.9);
    if (!solid) return;
    for (let i = 0; i < 5; i++) this.puff(end.clone().addScaledVector(d, -0.05), new Vector3(Math.random() - 0.5, Math.random() * 1.2, Math.random() - 0.5).multiplyScalar(1.6), 0.45, 0.08, 0.5, new Color(0.45, 0.42, 0.38), 0.6, -2);
    for (let i = 0; i < 4; i++) this.puff(end, new Vector3(Math.random() - 0.5, Math.random(), Math.random() - 0.5).multiplyScalar(5), 0.16, 0.04, -0.1, new Color(4, 2.4, 0.9), 1, -9);
  }

  /** A pale burst where a hit lands. There is never any blood. */
  hit(at: Vector3, strong: boolean): void {
    for (let i = 0; i < (strong ? 9 : 5); i++) this.puff(at, new Vector3(Math.random() - 0.5, Math.random() - 0.3, Math.random() - 0.5).multiplyScalar(strong ? 3 : 2), 0.28, 0.1, 0.6, new Color(0.95, 0.88, 0.72), 0.7);
  }

  sparkle(at: Vector3): void {
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      this.puff(at.clone().add(new Vector3(Math.cos(a) * 0.4, 0.2, Math.sin(a) * 0.4)), new Vector3(Math.cos(a) * 0.5, 1.6, Math.sin(a) * 0.5), 0.5, 0.09, -0.05, new Color(2.4, 1.6, 0.5), 0.9);
    }
  }

  update(dt: number, camera: Vector3, pixels: number, state: { pickups: number; targets: number; drops: CashDrop[] }, cars: VehicleBody[]): void {
    this.time += dt;
    this.pickups.forEach(({ root, spin }, i) => {
      root.visible = ((state.pickups >>> i) & 1) === 1 && root.position.distanceTo(camera) < SHOW;
      if (!root.visible) return;
      spin.rotation.y = this.time * 1.4 + i;
      spin.position.y = 0.75 + Math.sin(this.time * 2 + i) * 0.06;
    });
    this.targets.forEach((t, i) => {
      const down = ((state.targets >>> i) & 1) === 0;
      t.visible = t.position.distanceTo(camera) < SHOW;
      t.rotation.x += ((down ? -Math.PI / 2 + 0.05 : 0) - t.rotation.x) * (1 - Math.exp(-14 * dt));
    });
    for (const r of this.rings) r.visible = r.position.distanceTo(camera) < SHOW;
    this.showCash(state.drops);
    for (const c of cars) this.smoke(c, camera, dt);
    this.moveTracers(dt);
    this.moveParticles(dt, pixels);
  }

  private showCash(drops: CashDrop[]): void {
    for (const [id, g] of this.cash) if (!drops.some((d) => d.id === id)) {
      g.removeFromParent();
      this.cash.delete(id);
    }
    for (const d of drops) {
      let g = this.cash.get(d.id);
      if (!g) {
        g = new Group();
        for (let i = 0; i < 4; i++) {
          const note = new Mesh(NOTE, i % 2 ? CASH_LIGHT : CASH);
          note.position.set(Math.sin(i * 2.4) * 0.09, 0.05 + i * 0.045, Math.cos(i * 2.4) * 0.07);
          note.rotation.y = i * 0.8;
          note.castShadow = true;
          g.add(note);
        }
        this.scene.add(g);
        this.cash.set(d.id, g);
      }
      g.position.set(d.x, d.y + 0.1 + Math.abs(Math.sin(this.time * 2)) * 0.08, d.z);
      g.rotation.y = this.time;
    }
  }

  private smoke(car: VehicleBody, camera: Vector3, dt: number): void {
    if (car.health >= LIMPING || dt === 0 || car.position.distanceTo(camera) > SHOW) return;
    const due = this.smokeAt.get(car) ?? 0, dead = car.health <= 0;
    if (this.time < due) return;
    this.smokeAt.set(car, this.time + (dead ? 0.07 : 0.14));
    const nose = car.toWorld((Math.random() - 0.5) * 0.5, car.spec.height * 0.62, car.spec.length * 0.36), shade = dead ? 0.06 : 0.75;
    this.puff(nose, new Vector3((Math.random() - 0.5) * 0.4, 1.1, (Math.random() - 0.5) * 0.4), 1.8, 0.4, 0.9, new Color(shade, shade, shade), dead ? 0.6 : 0.45);
  }

  private moveTracers(dt: number): void {
    const m = new Matrix4(), q = new Quaternion(), forward = new Vector3(0, 0, 1);
    let n = 0;
    for (let i = this.tracers.length - 1; i >= 0; i--) {
      const t = this.tracers[i]!;
      if (t.gone > t.length) {
        this.tracers.splice(i, 1);
        continue;
      }
      const long = Math.min(5, t.length - t.gone);
      m.compose(t.from.clone().addScaledVector(t.d, t.gone + long / 2), q.setFromUnitVectors(forward, t.d), new Vector3(1, 1, long));
      this.lines.setMatrixAt(n++, m);
      t.gone += TRACER_SPEED * dt;
    }
    this.lines.count = n;
    this.lines.visible = n > 0;
    this.lines.instanceMatrix.needsUpdate = true;
  }

  private moveParticles(dt: number, pixels: number): void {
    const g = this.points.geometry, position = g.getAttribute('position'), color = g.getAttribute('color'), size = g.getAttribute('size');
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i]!;
      p.age += dt;
      if (p.age >= p.life) {
        this.particles.splice(i, 1);
        continue;
      }
      p.v.y += p.rise * dt;
      p.at.addScaledVector(p.v, dt);
    }
    this.particles.forEach((p, i) => {
      position.setXYZ(i, p.at.x, p.at.y, p.at.z);
      color.setXYZW(i, p.color.r, p.color.g, p.color.b, p.alpha * (1 - p.age / p.life));
      size.setX(i, Math.max(0.01, p.size + p.grow * p.age));
    });
    g.setDrawRange(0, this.particles.length);
    this.points.visible = this.particles.length > 0;
    for (const a of [position, color, size]) a.needsUpdate = true;
    this.points.material.uniforms.height!.value = pixels / 2;
  }

  /** For tests. */
  get counts(): { particles: number; tracers: number; pickups: number; cash: number } {
    return { particles: this.particles.length, tracers: this.tracers.length, pickups: this.pickups.filter((p) => p.root.visible).length, cash: this.cash.size };
  }
  /** Draws one of everything once, so no shader is compiled in the middle of a fight. */
  warm(at: Vector3): Object3D[] {
    this.shot(at, at.clone().setX(at.x + 3), true);
    return [this.points, this.lines];
  }
}
const NOTE = new BoxGeometry(0.3, 0.035, 0.15);
const CASH = flat(0x4d8a5c, 0.8), CASH_LIGHT = flat(0x8fbf93, 0.8);
