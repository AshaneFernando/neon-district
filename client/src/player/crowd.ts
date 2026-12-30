import { CanvasTexture, Sprite, SpriteMaterial, SRGBColorSpace, Vector3, type Object3D, type Scene } from 'three';
import { isRival } from '@calder/shared';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { RIDE_HEIGHT } from '../physics/vehicleBody.ts';
import type { Player, World } from '../sim/world.ts';
import type { Fleet } from '../vehicles/fleet.ts';
import { Avatar } from './avatar.ts';

export const PLAYER_TINTS = [0x3f6b5c, 0xc8452e, 0x2f6f8f, 0xd8a531, 0x7a4d8a, 0xe8e4da, 0x2b2f33, 0xd9779a];
/** Rivals all wear the same dark red. */
export const tintFor = (id: number): number => isRival(id) ? 0x7a1f1a : PLAYER_TINTS[(id - 1) % PLAYER_TINTS.length]!;
const DRAW_DISTANCE = 180;
const LABEL_DISTANCE = 60;

interface Entry { avatar: Avatar; label: Sprite | null; talking: Sprite | null; name: string; car: number }

function makeLabel(name: string): Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 96;
  const g = canvas.getContext('2d')!;
  g.font = '600 54px "Trebuchet MS", "Segoe UI", sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineWidth = 10;
  g.lineJoin = 'round';
  g.strokeStyle = '#10232acc';
  g.fillStyle = '#f4ead0';
  g.strokeText(name, 256, 48, 500);
  g.fillText(name, 256, 48, 500);
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace;
  const sprite = new Sprite(new SpriteMaterial({ map, transparent: true, depthWrite: false }));
  sprite.scale.set(1.9, 0.356, 1);
  return sprite;
}

let waves: SpriteMaterial | null = null;
/** Shown above the name of someone who is talking. */
function makeTalking(): Sprite {
  if (!waves) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 96;
    const g = canvas.getContext('2d')!;
    g.lineCap = 'round';
    for (const [colour, width] of [['#10232acc', 20], ['#8fc3bd', 10]] as const) {
      g.strokeStyle = colour;
      g.lineWidth = width;
      [[18, 14], [38, 32], [58, 22], [78, 10]].forEach(([x, h]) => {
        g.beginPath();
        g.moveTo(x!, 48 - h!);
        g.lineTo(x!, 48 + h!);
        g.stroke();
      });
    }
    const map = new CanvasTexture(canvas);
    map.colorSpace = SRGBColorSpace;
    waves = new SpriteMaterial({ map, transparent: true, depthWrite: false });
  }
  const sprite = new Sprite(waves);
  // The name it sits above is stretched, so undo that.
  sprite.scale.set(0.38 / 1.9, 0.38 / 0.356, 1);
  sprite.position.y = 1;
  sprite.visible = false;
  return sprite;
}

/** Draws every player, on foot or in a car, with names above the others. */
export class Crowd {
  private readonly entries = new Map<number, Entry>();
  /** Players to mark as talking. */
  speaking: ReadonlySet<number> = new Set();

  constructor(private readonly scene: Scene, private readonly gltf: GLTF, private readonly world: World, private readonly fleet: Fleet, private readonly prepare: (o: Object3D) => void) {}

  /** @param dt Zero while the picture is frozen. */
  render(alpha: number, dt: number, me: Player, names: Map<number, string>, camera: Vector3): void {
    for (const id of [...this.entries.keys()]) if (!this.world.players.has(id)) this.drop(id);
    for (const p of this.world.players.values()) {
      const e = this.entry(p, p === me ? '' : names.get(p.id) ?? '');
      const { avatar, label } = e;
      if (e.talking) e.talking.visible = this.speaking.has(p.id);
      if (e.car !== p.car) this.move(e, p);
      if (p.car >= 0) {
        avatar.drive(dt);
        if (label) label.visible = this.world.cars[p.car]!.position.distanceTo(camera) < LABEL_DISTANCE;
        continue;
      }
      const { previous: a, position: b, offset: o, state } = p.body;
      avatar.root.position.set(a.x + (b.x - a.x) * alpha + o.x, a.y + (b.y - a.y) * alpha + o.y, a.z + (b.z - a.z) * alpha + o.z);
      avatar.root.rotation.y = state.facing;
      const distance = avatar.root.position.distanceTo(camera);
      avatar.root.visible = distance < DRAW_DISTANCE;
      if (label) label.visible = distance < LABEL_DISTANCE;
      const c = p.combat;
      if (avatar.root.visible) avatar.update({ state, jumped: p.body.jumped, weapon: c.weapon, aiming: p.aiming, pitch: p.pitch, reloading: c.reload > 0, down: c.down > 0, out: c.knockedOut > 0, ghost: c.protection > 0 }, dt);
    }
  }

  avatarOf(p: Player): Avatar {
    return this.entry(p, '').avatar;
  }

  private entry(p: Player, name: string): Entry {
    let e = this.entries.get(p.id);
    if (!e) {
      e = { avatar: new Avatar(this.gltf, tintFor(p.id)), label: null, talking: null, name: '', car: -1 };
      this.scene.add(e.avatar.root);
      this.prepare(e.avatar.root);
      this.entries.set(p.id, e);
    }
    if (name && e.name !== name) {
      this.dropLabel(e);
      e.name = name;
      e.label = makeLabel(name);
      e.label.position.y = 2.15;
      e.label.add((e.talking = makeTalking()));
      e.avatar.root.add(e.label);
    }
    return e;
  }

  /** Puts the courier in a seat or back on the street. */
  private move(e: Entry, p: Player): void {
    const car = this.fleet.vehicles[p.car], { root } = e.avatar;
    e.car = p.car;
    if (car) {
      const { seat, height } = car.body.spec;
      car.model.root.add(root);
      root.position.set(seat.x, seat.y - RIDE_HEIGHT, seat.z);
      root.rotation.set(0, 0, 0);
      root.visible = true;
      if (e.label) e.label.position.y = height - seat.y + 0.45;
    } else {
      this.scene.add(root);
      if (e.label) e.label.position.y = 2.15;
    }
  }

  private dropLabel(e: Entry): void {
    if (!e.label) return;
    e.label.removeFromParent();
    e.label.material.map?.dispose();
    e.label.material.dispose();
    e.label = e.talking = null;
  }

  private drop(id: number): void {
    const e = this.entries.get(id)!;
    this.dropLabel(e);
    e.avatar.dispose();
    this.entries.delete(id);
  }
}
