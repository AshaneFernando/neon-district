import { BufferAttribute, Color, DynamicDrawUsage, InstancedBufferAttribute, InstancedMesh, Matrix4, MeshStandardMaterial, Vector3, type BufferGeometry, type Mesh, type Scene } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { SPARE_CARS, type City, type VehicleKind } from '@calder/shared';
import type { VehicleBody } from '../physics/vehicleBody.ts';
import { extend } from '../render/extend.ts';
import { VehicleModel } from './model.ts';

export interface Vehicle { body: VehicleBody; model: VehicleModel }

/** Everything of one kind that is too far away for detail, drawn in one go. */
class FarCars {
  readonly mesh: InstancedMesh;
  private readonly tint: InstancedBufferAttribute;
  private readonly lamps: InstancedBufferAttribute;
  private count = 0;

  constructor(scene: Scene, model: VehicleModel, most: number) {
    const parts: BufferGeometry[] = [];
    model.root.updateMatrixWorld(true);
    const inverse = model.root.matrixWorld.clone().invert();
    model.root.traverse((o) => {
      const mesh = o as Mesh;
      if (!mesh.isMesh) return;
      const material = mesh.material as MeshStandardMaterial, source = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
      const g = source.applyMatrix4(new Matrix4().multiplyMatrices(inverse, mesh.matrixWorld)), n = g.getAttribute('position').count, painted = material === model.paint;
      const own = g.getAttribute('color'), color = new Float32Array(n * 3), kind = new Float32Array(n).fill(painted ? 1 : material === model.headlamp ? 2 : material === model.tailLamp ? 3 : 0);
      for (let i = 0; i < n; i++) color.set(painted ? [1, 1, 1] : [material.color.r * (own?.getX(i) ?? 1), material.color.g * (own?.getY(i) ?? 1), material.color.b * (own?.getZ(i) ?? 1)], i * 3);
      for (const name of Object.keys(g.attributes)) if (name !== 'position' && name !== 'normal') g.deleteAttribute(name);
      g.setAttribute('color', new BufferAttribute(color, 3));
      g.setAttribute('piece', new BufferAttribute(kind, 1));
      parts.push(g);
    });
    const geometry = mergeGeometries(parts), attribute = (size: number): InstancedBufferAttribute => new InstancedBufferAttribute(new Float32Array(most * size), size).setUsage(DynamicDrawUsage) as InstancedBufferAttribute;
    geometry.setAttribute('tint', (this.tint = attribute(3)));
    geometry.setAttribute('lamps', (this.lamps = attribute(2)));
    const material = extend(new MeshStandardMaterial({ vertexColors: true, roughness: 0.4, metalness: 0.15 }), 'far-cars', (s) => {
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute float piece; attribute vec3 tint; attribute vec2 lamps; varying vec3 vLamp;')
        .replace('#include <color_vertex>', '#include <color_vertex>\nif (piece > 0.5 && piece < 1.5) vColor.rgb *= tint;\nvLamp = piece > 2.5 ? vec3(1.0, 0.03, 0.01) * lamps.y : piece > 1.5 ? vec3(1.0, 0.88, 0.67) * lamps.x : vec3(0.0);');
      s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vLamp;').replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vLamp;');
    });
    this.mesh = new InstancedMesh(geometry, material, most);
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    scene.add(this.mesh);
  }

  begin(): void {
    this.count = 0;
  }
  add(m: Matrix4, tint: Color, head: number, tail: number): void {
    this.mesh.setMatrixAt(this.count, m);
    this.tint.setXYZ(this.count, tint.r, tint.g, tint.b);
    this.lamps.setXY(this.count++, head, tail);
  }
  end(): void {
    this.mesh.count = this.count;
    this.mesh.visible = this.count > 0;
    if (this.count) for (const a of [this.mesh.instanceMatrix, this.tint, this.lamps]) a.needsUpdate = true;
  }
}

/** Draws every car. The world decides where they are. */
export class Fleet {
  readonly vehicles: Vehicle[];
  private readonly far = new Map<VehicleKind, FarCars>();

  constructor(scene: Scene, cars: VehicleBody[], city: City) {
    this.vehicles = cars.map((body, i) => {
      const model = new VehicleModel(body, (city.parking[i] ?? SPARE_CARS[i - city.parking.length]!).tint);
      if (!this.far.has(body.kind)) this.far.set(body.kind, new FarCars(scene, model, cars.filter((c) => c.kind === body.kind).length));
      scene.add(model.root);
      return { body, model };
    });
  }

  /** @param driven Cars with someone in them, which have their lights on at night. @param near Closer than this a car is drawn in full, with turning wheels. */
  render(alpha: number, driven: Set<number>, mine: number, lamps: number, camera: Vector3, distance: number, near: number): void {
    const m = new Matrix4(), one = new Vector3(1, 1, 1);
    for (const f of this.far.values()) f.begin();
    this.vehicles.forEach(({ body, model }, i) => {
      const { root } = model, d = body.position.distanceTo(camera), used = driven.has(i);
      root.visible = false;
      if (body.gone || (d > distance && i !== mine)) return;
      const on = used || body.npc ? lamps : 0;
      model.place(alpha);
      // Someone sitting inside needs the full car around them.
      root.visible = i === mine || used || d < near;
      if (root.visible) return model.detail(on);
      this.far.get(body.kind)!.add(m.compose(root.position, root.quaternion, one), model.paint.color, on * 4, body.braking ? 4 : on * 1.1);
    });
    for (const f of this.far.values()) f.end();
  }
}
