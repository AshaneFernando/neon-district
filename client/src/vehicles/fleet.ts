import { DynamicDrawUsage, InstancedBufferAttribute, InstancedMesh, Matrix4, MeshStandardMaterial, Vector3, type Color, type Object3D, type Scene } from 'three';
import { SPARE_CARS, type City, type VehicleKind } from '@calder/shared';
import type { VehicleBody } from '../physics/vehicleBody.ts';
import { extend } from '../render/extend.ts';
import { limitShadows, mergeShapes, shadows } from '../render/merge.ts';
import { VehicleModel } from './model.ts';

export interface Vehicle { body: VehicleBody; model: VehicleModel }

/** Everything of one kind that is too far away for detail, drawn in one go. */
class FarCars {
  readonly mesh: InstancedMesh;
  private readonly tint: InstancedBufferAttribute;
  private readonly lamps: InstancedBufferAttribute;
  private readonly list: { far: number; body: Object3D; tint: Color; head: number; tail: number }[] = [];
  private shadowed = 0;

  constructor(scene: Scene, model: VehicleModel, most: number) {
    // Paint and lamps differ from car to car, so those parts are marked.
    const paint = model.paint.color.clone();
    model.paint.color.set(0xffffff);
    const geometry = mergeShapes(model.root, (m) => (m === model.paint ? 1 : m === model.headlamp ? 2 : m === model.tailLamp ? 3 : 0));
    model.paint.color.copy(paint);
    const attribute = (size: number): InstancedBufferAttribute => new InstancedBufferAttribute(new Float32Array(most * size), size).setUsage(DynamicDrawUsage) as InstancedBufferAttribute;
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
    limitShadows(this.mesh, () => this.shadowed);
    scene.add(this.mesh);
  }

  begin(): void {
    this.list.length = 0;
  }
  add(far: number, body: Object3D, tint: Color, head: number, tail: number): void {
    this.list.push({ far, body, tint, head, tail });
  }
  end(): void {
    const { list, mesh } = this, m = new Matrix4(), one = new Vector3(1, 1, 1);
    list.sort((a, b) => a.far - b.far);
    list.forEach(({ body, tint, head, tail }, i) => {
      mesh.setMatrixAt(i, m.compose(body.position, body.quaternion, one));
      this.tint.setXYZ(i, tint.r, tint.g, tint.b);
      this.lamps.setXY(i, head, tail);
    });
    this.shadowed = list.filter((c) => c.far < shadows.reach).length;
    mesh.count = list.length;
    mesh.visible = list.length > 0;
    if (list.length) for (const a of [mesh.instanceMatrix, this.tint, this.lamps]) a.needsUpdate = true;
  }
}

/** Draws every car. The world decides where they are. */
export class Fleet {
  readonly vehicles: Vehicle[];
  private readonly far = new Map<VehicleKind, FarCars>();

  constructor(scene: Scene, cars: VehicleBody[], city: City) {
    this.vehicles = cars.map((body, i) => {
      const model = new VehicleModel(body, (city.parking[i] ?? SPARE_CARS[i - city.parking.length]!).tint);
      if (!this.far.has(body.kind)) this.far.set(body.kind, new FarCars(scene, new VehicleModel(body, 0xffffff, true), cars.filter((c) => c.kind === body.kind).length));
      scene.add(model.root);
      return { body, model };
    });
  }

  /** @param driven Cars with someone in them, which have their lights on at night. @param near Closer than this a car is drawn in full, with turning wheels. */
  render(alpha: number, driven: Set<number>, mine: number, lamps: number, camera: Vector3, distance: number, near: number): void {
    for (const f of this.far.values()) f.begin();
    this.vehicles.forEach(({ body, model }, i) => {
      const { root } = model, d = body.position.distanceTo(camera), used = driven.has(i);
      // Hidden cars need no matrices, and there are dozens of them.
      root.visible = root.matrixWorldAutoUpdate = false;
      if (body.gone || (d > distance && i !== mine)) return;
      const on = used || body.npc ? lamps : 0;
      model.place(alpha);
      // Someone sitting inside needs the full car around them.
      root.visible = root.matrixWorldAutoUpdate = i === mine || used || d < near;
      if (root.visible) return model.detail(on);
      this.far.get(body.kind)!.add(d, root, model.paint.color, on * 4, body.braking ? 4 : on * 1.1);
    });
    for (const f of this.far.values()) f.end();
  }
}
