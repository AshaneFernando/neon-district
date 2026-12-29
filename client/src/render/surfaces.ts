import { Color, FrontSide, MeshStandardMaterial, RepeatWrapping, SRGBColorSpace, Vector2, type CompressedTexture, type WebGLRenderer } from 'three';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { assetUrl } from '../core/platform.ts';

/** `size` is the metres covered by one repeat. `shade` evens out brightness between photos. */
const SURFACES = {
  asphalt: { file: 'asphalt_02', size: 3, metal: 0, shade: 0.42 },
  concrete: { file: 'concrete_floor_worn_001', size: 3, metal: 0, shade: 2.6 },
  brick: { file: 'brick_wall_10', size: 2.5, metal: 0, shade: 1 },
  iron: { file: 'corrugated_iron_02', size: 2, metal: 1, shade: 1 },
  grass: { file: 'leafy_grass', size: 4, metal: 0, shade: 1.1 },
  container: { file: 'container_side', size: 2.6, metal: 1, shade: 1 },
} as const;

const FACADES = ['plaster', 'office', 'glass', 'house', 'shop'] as const;

export type SurfaceName = keyof typeof SURFACES;
export type FacadeName = (typeof FACADES)[number];
/** `painted` takes its colour from the mesh and has no texture. */
export type MaterialName = SurfaceName | FacadeName | 'painted' | 'marking';
export type Surfaces = Record<MaterialName, MeshStandardMaterial>;
export const surfaceSize = (name: SurfaceName): number => SURFACES[name].size;

export async function loadSurfaces(renderer: WebGLRenderer): Promise<Surfaces> {
  const loader = new KTX2Loader().detectSupport(renderer);
  const load = async (file: string, map: string): Promise<CompressedTexture> => {
    const t = await loader.loadAsync(assetUrl(`textures/${file}_${map}.ktx2`));
    t.wrapS = t.wrapT = RepeatWrapping;
    return t;
  };
  try {
    const entries = await Promise.all((Object.keys(SURFACES) as SurfaceName[]).map(async (name) => {
      const { file, metal, shade } = SURFACES[name];
      const [map, normalMap, arm] = await Promise.all([load(file, 'diff'), load(file, 'nor'), load(file, 'arm')]);
      map.colorSpace = SRGBColorSpace;
      const material = new MeshStandardMaterial({
        name, map, normalMap, vertexColors: true, color: new Color().setScalar(shade),
        // One texture holds occlusion (red), roughness (green) and metalness (blue).
        aoMap: arm, roughnessMap: arm, metalnessMap: arm, roughness: 1, metalness: metal,
        // The default draws far sides into the shadow map, which leaks light where a roof meets a wall.
        shadowSide: FrontSide,
        // KTX2 images are stored top row first, which flips the bitangent.
        normalScale: new Vector2(1, -1),
      });
      return [name, material] as const;
    }));
    const facades = await Promise.all(FACADES.map(async (name) => {
      const [map, arm, glow] = await Promise.all([load(`facade_${name}`, 'diff'), load(`facade_${name}`, 'arm'), load(`facade_${name}`, 'glow')]);
      map.colorSpace = glow.colorSpace = SRGBColorSpace;
      return [name, new MeshStandardMaterial({
        name, map, roughnessMap: arm, metalnessMap: arm, roughness: 1, metalness: 1, vertexColors: true, shadowSide: FrontSide,
        emissive: 0xffffff, emissiveMap: glow, emissiveIntensity: 0,
      })] as const;
    }));
    const painted = new MeshStandardMaterial({ name: 'painted', vertexColors: true, roughness: 0.75, shadowSide: FrontSide });
    // Pulled toward the camera so road paint does not flicker against the road.
    const marking = new MeshStandardMaterial({ name: 'marking', vertexColors: true, roughness: 0.7, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    return { ...Object.fromEntries([...entries, ...facades]), painted, marking } as Surfaces;
  } finally {
    loader.dispose();
  }
}

/** Lights windows and shop signs. 0 is day and 1 is night. */
export function setWindowLight(surfaces: Surfaces, amount: number): void {
  for (const name of FACADES) surfaces[name].emissiveIntensity = amount * (name === 'shop' ? 1.5 : 0.9);
}

export function setAnisotropy(surfaces: Surfaces, value: number): void {
  for (const m of Object.values(surfaces)) {
    for (const t of [m.map, m.normalMap, m.aoMap]) {
      if (t && t.anisotropy !== value) {
        t.anisotropy = value;
        t.needsUpdate = true;
      }
    }
  }
}
