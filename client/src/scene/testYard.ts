import { BoxGeometry, BufferAttribute, BufferGeometry, Color, ConeGeometry, CylinderGeometry, Euler, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, Quaternion, Vector3, type Material, type Scene } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Physics } from '../physics/physics.ts';
import { surfaceSize, type SurfaceName, type Surfaces } from '../render/surfaces.ts';

export const YARD_SPAWN = { position: { x: 0, y: 0.05, z: 14 }, yaw: 0 };

interface Moving { mesh: Mesh; body: ReturnType<Physics['addDynamicBox']>; from: Vector3; to: Vector3; rotFrom: Quaternion; rotTo: Quaternion }

/** A box whose texture is measured in metres, so the pattern is the same size on every object. */
function boxGeometry(size: Vector3, repeat: number): BufferGeometry {
  const g = new BoxGeometry(size.x, size.y, size.z);
  const uv = g.getAttribute('uv') as BufferAttribute;
  const faces = [[size.z, size.y], [size.z, size.y], [size.x, size.z], [size.x, size.z], [size.x, size.y], [size.x, size.y]] as const;
  faces.forEach(([w, h], f) => {
    for (let i = f * 4; i < f * 4 + 4; i++) uv.setXY(i, (uv.getX(i) * w) / repeat, ((1 - uv.getY(i)) * h) / repeat);
  });
  return g;
}

/** M1 test area: slopes, stairs, ledges, a building to walk into, containers and loose crates. */
export class TestYard {
  private readonly parts = new Map<SurfaceName, BufferGeometry[]>();
  private readonly moving: Moving[] = [];

  constructor(private readonly scene: Scene, private readonly physics: Physics, surfaces: Surfaces) {
    this.box('asphalt', [0, -0.5, 0], [120, 1, 120]);
    this.perimeter();
    this.slopes();
    this.stairs();
    this.ledges();
    this.building();
    this.containers();
    for (const [name, list] of this.parts) this.addMesh(mergeGeometries(list), surfaces[name]);
    this.crates();
    this.instancedProps();
  }

  /** Records where loose objects were and are, for interpolation. Call after each physics step. */
  tick(): void {
    for (const m of this.moving) {
      m.from.copy(m.to);
      m.rotFrom.copy(m.rotTo);
      m.to.copy(m.body.translation() as Vector3);
      m.rotTo.copy(m.body.rotation() as Quaternion);
    }
  }

  render(alpha: number): void {
    for (const m of this.moving) {
      m.mesh.position.lerpVectors(m.from, m.to, alpha);
      m.mesh.quaternion.slerpQuaternions(m.rotFrom, m.rotTo, alpha);
    }
  }

  private box(surface: SurfaceName, center: [number, number, number], size: [number, number, number], euler?: Euler): void {
    const s = new Vector3(...size);
    const c = new Vector3(...center);
    const q = new Quaternion();
    if (euler) q.setFromEuler(euler);
    const g = boxGeometry(s, surfaceSize(surface));
    g.applyMatrix4(new Matrix4().compose(c, q, new Vector3(1, 1, 1)));
    const list = this.parts.get(surface) ?? [];
    list.push(g);
    this.parts.set(surface, list);
    this.physics.addStaticBox(c, s.multiplyScalar(0.5), q);
  }

  private addMesh(geometry: BufferGeometry, material: Material): Mesh {
    const mesh = new Mesh(geometry, material);
    mesh.castShadow = mesh.receiveShadow = true;
    this.scene.add(mesh);
    return mesh;
  }

  private perimeter(): void {
    for (const s of [-1, 1]) {
      this.box('iron', [s * 59.8, 1.5, 0], [0.4, 3, 120]);
      this.box('iron', [0, 1.5, s * 59.8], [119.2, 3, 0.4]);
    }
  }

  /** 15, 30 and 45 degree ramps can be climbed. The 60 degree one cannot. */
  private slopes(): void {
    [15, 30, 45, 60].forEach((deg, i) => {
      const a = (deg * Math.PI) / 180;
      const length = 3 / Math.sin(a);
      const x = -30 + i * 6;
      const run = Math.cos(a) * length;
      const thick = 0.4;
      this.box('concrete', [x, 1.5 - (Math.cos(a) * thick) / 2, -10 - run / 2 - (Math.sin(a) * thick) / 2], [4, thick, length], new Euler(a, 0, 0));
      this.box('concrete', [x, 1.5, -10 - run - 2], [4, 3, 4]);
    });
  }

  private stairs(): void {
    const rise = 0.18, tread = 0.32, count = 15;
    for (let i = 0; i < count; i++) {
      const h = rise * (i + 1);
      this.box('concrete', [0, h / 2, -8 - tread * (i + 0.5)], [5, h, tread]);
    }
    this.box('concrete', [0, (rise * count) / 2, -8 - tread * count - 3], [5, rise * count, 6]);
  }

  /** Heights around the edge of what a one metre jump can reach. */
  private ledges(): void {
    [0.3, 0.6, 0.9, 1.4].forEach((h, i) => this.box('concrete', [10 + i * 3.2, h / 2, -10], [2.4, h, 2.4]));
  }

  private building(): void {
    const x = 26, z = 10, w = 14, d = 10, h = 4.2, t = 0.35, door = 2.4, doorH = 2.6;
    const front = (w - door) / 2;
    this.box('brick', [x - (door + front) / 2, h / 2, z - d / 2], [front, h, t]);
    this.box('brick', [x + (door + front) / 2, h / 2, z - d / 2], [front, h, t]);
    this.box('brick', [x, (h + doorH) / 2, z - d / 2], [door, h - doorH, t]);
    this.box('brick', [x, h / 2, z + d / 2], [w, h, t]);
    for (const s of [-1, 1]) this.box('brick', [x + (s * (w - t)) / 2, h / 2, z], [t, h, d - t]);
    this.box('concrete', [x, h + 0.15, z], [w + 0.6, 0.3, d + 0.6]);
    this.box('concrete', [x, 0.05, z], [w - t * 2, 0.1, d - t]);
  }

  private containers(): void {
    const c: [number, number, number, number][] = [[-22, 0, 18, 0], [-22, 1, 18, 0], [-22, 0, 24, 0.12], [-34, 0, 20, Math.PI / 2], [-34, 1, 20, Math.PI / 2 - 0.08]];
    for (const [x, level, z, yaw] of c) this.box('container', [x, 1.3 + level * 2.6, z], [6.1, 2.6, 2.44], new Euler(0, yaw, 0));
  }

  private crates(): void {
    const material = new MeshStandardMaterial({ color: 0xa9814f, roughness: 0.85 });
    const geometry = new BoxGeometry(0.8, 0.8, 0.8);
    for (let i = 0; i < 9; i++) {
      const row = i % 3;
      const at = new Vector3(10 + row * 0.95, 0.41 + Math.floor(i / 3) * 0.82, 2);
      const mesh = this.addMesh(geometry, material);
      this.moving.push({ mesh, body: this.physics.addDynamicBox(at, { x: 0.4, y: 0.4, z: 0.4 }, 45), from: at.clone(), to: at.clone(), rotFrom: new Quaternion(), rotTo: new Quaternion() });
    }
  }

  private instancedProps(): void {
    const place = (geometry: BufferGeometry, material: Material, spots: Vector3[], colors?: Color[]): void => {
      const mesh = new InstancedMesh(geometry, material, spots.length);
      const m = new Matrix4();
      spots.forEach((p, i) => {
        mesh.setMatrixAt(i, m.makeTranslation(p));
        if (colors) mesh.setColorAt(i, colors[i % colors.length]!);
      });
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.computeBoundingSphere();
      this.scene.add(mesh);
    };
    const bollards = Array.from({ length: 24 }, (_, i) => new Vector3(-11.5 + i, 0.5, 6));
    place(new CylinderGeometry(0.12, 0.14, 1, 12), new MeshStandardMaterial({ roughness: 0.5 }), bollards.filter((_, i) => i % 3 === 0), [new Color(0xf3c33b), new Color(0x2b2f33)]);
    bollards.filter((_, i) => i % 3 === 0).forEach((p) => this.physics.addStaticBox(p, { x: 0.12, y: 0.5, z: 0.12 }));

    const cones = Array.from({ length: 40 }, (_, i) => new Vector3(-45 + (i % 20) * 4.5, 0.3, 36 + Math.floor(i / 20) * 6));
    place(new ConeGeometry(0.2, 0.6, 14), new MeshStandardMaterial({ color: 0xff6a24, roughness: 0.6 }), cones);

    const posts = Array.from({ length: 12 }, (_, i) => new Vector3(-55 + (i % 6) * 22, 3, i < 6 ? -40 : 48));
    place(new CylinderGeometry(0.07, 0.11, 6, 10), new MeshStandardMaterial({ color: 0x3b4650, roughness: 0.4, metalness: 0.7 }), posts);
    const heads = posts.map((p) => new Vector3(p.x, 6, p.z));
    place(new BoxGeometry(0.9, 0.12, 0.35), new MeshStandardMaterial({ color: 0x3b4650, emissive: 0xffd9a0, emissiveIntensity: 1.6 }), heads);
    posts.forEach((p) => this.physics.addStaticBox(p, { x: 0.1, y: 3, z: 0.1 }));
  }
}
