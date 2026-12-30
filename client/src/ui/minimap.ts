import { CITY, generateCity, MISSIONS, jobPlaces, type Flat } from '@calder/shared';
import { JOB_COLOURS } from '../render/markers.ts';

const css = (hex: number): string => `#${hex.toString(16).padStart(6, '0')}`;
/** Metres from the middle of the map to its edge, on foot and at speed. */
const REACH = [75, 150] as const;
const ZONES = { park: '#4f7a5a', docks: '#5b676b', housing: '#38535a', market: '#3d5159', downtown: '#33474f' } as const;

export interface MapState {
  me: Flat & { yaw: number };
  /** Way the camera looks. The map turns so that this is up. */
  look: number;
  speed: number;
  friends: (Flat & { colour: string })[];
  rivals: Flat[];
  cars: Flat[];
  racers: Flat[];
  goal: Flat | null;
  route: Flat[];
  /** Whether to show where jobs start. */
  jobs: boolean;
}

/** The small map in the corner. The city is painted once, then turned and moved under the player. */
export class Minimap {
  private readonly pen: CanvasRenderingContext2D;
  private readonly city: HTMLCanvasElement;
  private reach: number = REACH[0];

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.pen = canvas.getContext('2d')!;
    this.city = this.paint();
  }

  private paint(): HTMLCanvasElement {
    const sheet = document.createElement('canvas'), size = CITY.half * 2, { roads, blocks, buildings } = generateCity();
    sheet.width = sheet.height = size;
    const g = sheet.getContext('2d')!;
    g.translate(CITY.half, CITY.half);
    g.fillStyle = '#1d4a5c';
    g.fillRect(-CITY.half, -CITY.half, size, size);
    for (const b of blocks) {
      g.fillStyle = ZONES[b.zone as keyof typeof ZONES] ?? ZONES.housing;
      g.fillRect(b.x0, b.z0, b.x1 - b.x0, b.z1 - b.z0);
    }
    g.fillStyle = '#ffffff1a';
    for (const b of buildings) g.fillRect(b.x0, b.z0, b.x1 - b.x0, b.z1 - b.z0);
    g.fillStyle = '#b9c4c2';
    for (const r of roads) {
      if (r.along === 'x') g.fillRect(r.from, r.at - r.width / 2, r.to - r.from, r.width);
      else g.fillRect(r.at - r.width / 2, r.from, r.width, r.to - r.from);
    }
    return sheet;
  }

  draw(s: MapState, dt: number): void {
    const { pen: g, canvas } = this, wanted = Math.round(canvas.clientWidth * Math.min(2, devicePixelRatio));
    if (!wanted) return;
    if (canvas.width !== wanted) canvas.width = canvas.height = wanted;
    const half = wanted / 2, target = REACH[0] + (REACH[1] - REACH[0]) * Math.min(1, Math.abs(s.speed) / 22);
    this.reach += (target - this.reach) * (1 - Math.exp(-2 * dt));
    const k = half / this.reach, dot = wanted / 46;
    const sin = Math.sin(s.look), cos = Math.cos(s.look);
    /** From the world to the map, with the camera's direction upwards. */
    const put = (p: Flat): [number, number] => { const x = (p.x - s.me.x) * k, z = (p.z - s.me.z) * k; return [half + x * cos - z * sin, half + x * sin + z * cos]; };
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = '#1d4a5c';
    g.fillRect(0, 0, wanted, wanted);
    g.save();
    g.translate(half, half);
    g.rotate(s.look);
    g.scale(k, k);
    g.drawImage(this.city, -s.me.x - CITY.half, -s.me.z - CITY.half);
    g.restore();

    if (s.route.length > 1) {
      g.beginPath();
      s.route.forEach((p, i) => (i ? g.lineTo(...put(p)) : g.moveTo(...put(p))));
      g.lineJoin = g.lineCap = 'round';
      g.strokeStyle = '#10232a';
      g.lineWidth = dot * 2.1;
      g.stroke();
      g.strokeStyle = css(JOB_COLOURS.target);
      g.lineWidth = dot * 1.3;
      g.stroke();
    }
    const mark = ([x, y]: [number, number], r: number, fill: string, shape: 'dot' | 'diamond' | 'triangle'): void => {
      g.beginPath();
      if (shape === 'dot') g.arc(x, y, r, 0, 7);
      else for (let i = 0, n = shape === 'diamond' ? 4 : 3; i < n; i++) g.lineTo(x + Math.sin((i / n) * Math.PI * 2) * r * 1.3, y - Math.cos((i / n) * Math.PI * 2) * r * 1.3);
      g.closePath();
      g.fillStyle = fill;
      g.strokeStyle = '#10232a';
      g.lineWidth = dot * 0.5;
      g.stroke();
      g.fill();
    };
    /** Keeps what matters on the edge of the map when it is further away. */
    const edge = ([x, y]: [number, number]): [number, number] => {
      const m = half - dot * 2, over = Math.max(Math.abs(x - half), Math.abs(y - half)) / m;
      return over > 1 ? [half + (x - half) / over, half + (y - half) / over] : [x, y];
    };
    for (const c of s.cars) mark(put(c), dot * 0.75, '#5a6b70', 'dot');
    if (s.jobs) jobPlaces().forEach((p, i) => mark(put(p.start), dot * 1.5, css(JOB_COLOURS[MISSIONS[i]!.kind]), 'diamond'));
    for (const r of s.racers) mark(edge(put(r)), dot * 1.2, css(JOB_COLOURS.race), 'triangle');
    for (const r of s.rivals) mark(edge(put(r)), dot * 1.3, '#ff5a3c', 'triangle');
    for (const f of s.friends) mark(edge(put(f)), dot * 1.3, f.colour, 'dot');
    if (s.goal) mark(edge(put(s.goal)), dot * 1.9, css(JOB_COLOURS.target), 'diamond');
    g.save();
    g.translate(half, half);
    // Facing 0 is south on the map.
    g.rotate(Math.PI - s.me.yaw + s.look);
    g.beginPath();
    for (const [x, y] of [[0, -2.3], [1.6, 1.7], [0, 0.9], [-1.6, 1.7]] as const) g.lineTo(x * dot, y * dot);
    g.closePath();
    g.fillStyle = '#fff';
    g.strokeStyle = '#10232a';
    g.lineWidth = dot * 0.6;
    g.stroke();
    g.fill();
    g.restore();
  }
}
