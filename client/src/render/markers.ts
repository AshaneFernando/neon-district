import { AdditiveBlending, BufferAttribute, Color, CylinderGeometry, DoubleSide, Group, Mesh, MeshBasicMaterial, RingGeometry, type BufferGeometry, type Scene, type Vector3 } from 'three';
import { JOB, jobPlaces, MISSIONS, type Job, type Point } from '@calder/shared';

const SHOW = 170;
export const JOB_COLOURS = { delivery: 0xf2b84b, race: 0x5fc3d8, target: 0xe0632b } as const;

/** A column of light that fades with height. */
function column(radius: number, height: number): BufferGeometry {
  const g = new CylinderGeometry(radius, radius, height, 40, 1, true).translate(0, height / 2, 0), y = g.getAttribute('position'), c = new Float32Array(y.count * 3);
  for (let i = 0; i < y.count; i++) c.fill((1 - y.getY(i) / height) ** 2, i * 3, i * 3 + 3);
  return g.setAttribute('color', new BufferAttribute(c, 3));
}

class Marker {
  readonly root = new Group();
  private readonly glow: MeshBasicMaterial;
  private readonly edge: MeshBasicMaterial;
  constructor(scene: Scene, shapes: { ring: BufferGeometry; beam: BufferGeometry }) {
    this.glow = new MeshBasicMaterial({ vertexColors: true, transparent: true, blending: AdditiveBlending, depthWrite: false, side: DoubleSide, fog: false });
    this.edge = new MeshBasicMaterial({ transparent: true, opacity: 0.8, depthWrite: false });
    this.root.add(new Mesh(shapes.beam, this.glow), new Mesh(shapes.ring, this.edge));
    this.root.visible = false;
    scene.add(this.root);
  }
  show(at: Point, radius: number, height: number, colour: number, strength: number): void {
    this.root.visible = true;
    this.root.position.set(at.x, at.y + 0.07, at.z);
    this.root.scale.set(radius, height, radius);
    this.glow.color.copy(new Color(colour)).multiplyScalar(strength);
    this.edge.color.set(colour);
  }
  hide(): void {
    this.root.visible = false;
  }
}

/** Rings where jobs begin, and columns of light where they lead. */
export class Markers {
  private readonly starts: Marker[];
  private readonly goals: [Marker, Marker];
  private time = 0;

  constructor(scene: Scene) {
    const shapes = { ring: new RingGeometry(0.93, 1, 48).rotateX(-Math.PI / 2), beam: column(0.96, 1) };
    this.starts = MISSIONS.map(() => new Marker(scene, shapes));
    this.goals = [new Marker(scene, shapes), new Marker(scene, shapes)];
  }

  /** Glow for a marker, dimmer up close so that standing in one does not wash out the view. */
  private glow(at: Point, camera: Vector3, strength: number): number {
    return strength * Math.max(0.12, Math.min(1, (Math.hypot(at.x - camera.x, at.z - camera.z) - 6) / 22));
  }

  /** @param mine The player's own job, if they have one. @param next Checkpoints they have passed. */
  update(dt: number, camera: Vector3, mine: Job | undefined, next: number, waypoint: Point | null): void {
    this.time += dt;
    const pulse = 0.42 + Math.sin(this.time * 3) * 0.1, places = jobPlaces();
    this.starts.forEach((m, i) => {
      const p = places[i]!.start;
      if (mine || Math.hypot(p.x - camera.x, p.z - camera.z) > SHOW) m.hide();
      else m.show(p, 2.6, 2.6, JOB_COLOURS[MISSIONS[i]!.kind], this.glow(p, camera, pulse));
    });
    const [goal, after] = this.goals;
    goal.hide();
    after.hide();
    if (!mine) {
      if (waypoint) goal.show(waypoint, 1.6, 60, JOB_COLOURS.target, this.glow(waypoint, camera, 0.3));
      return;
    }
    const place = places[mine.n]!, race = MISSIONS[mine.n]!.kind === 'race', list = race ? place.checkpoints : place.stops, at = race ? next : mine.stage;
    if (list[at]) goal.show(list[at], race ? JOB.checkpointRadius * 0.7 : JOB.stopRadius * 0.75, race ? 9 : 40, JOB_COLOURS[race ? 'race' : 'target'], this.glow(list[at], camera, pulse));
    if (race && list[at + 1]) after.show(list[at + 1]!, JOB.checkpointRadius * 0.7, 6, JOB_COLOURS.race, 0.12);
  }
}
