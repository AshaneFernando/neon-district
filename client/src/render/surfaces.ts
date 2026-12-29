import { FrontSide, MeshStandardMaterial, RepeatWrapping, SRGBColorSpace, Vector2, type CompressedTexture, type WebGLRenderer } from 'three';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { assetUrl } from '../core/platform.ts';

/** Metres covered by one repeat of each texture. */
const SURFACES = {
  asphalt: { file: 'asphalt_02', size: 3, metal: 0 },
  concrete: { file: 'concrete_floor_worn_001', size: 3, metal: 0 },
  brick: { file: 'brick_wall_10', size: 2.5, metal: 0 },
  iron: { file: 'corrugated_iron_02', size: 2, metal: 1 },
  container: { file: 'container_side', size: 2.6, metal: 1 },
} as const;

export type SurfaceName = keyof typeof SURFACES;
export type Surfaces = Record<SurfaceName, MeshStandardMaterial>;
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
      const { file, metal } = SURFACES[name];
      const [map, normalMap, arm] = await Promise.all([load(file, 'diff'), load(file, 'nor'), load(file, 'arm')]);
      map.colorSpace = SRGBColorSpace;
      const material = new MeshStandardMaterial({
        name, map, normalMap,
        // One texture holds occlusion (red), roughness (green) and metalness (blue).
        aoMap: arm, roughnessMap: arm, metalnessMap: arm, roughness: 1, metalness: metal,
        // The default draws far sides into the shadow map, which leaks light where a roof meets a wall.
        shadowSide: FrontSide,
        // KTX2 images are stored top row first, which flips the bitangent.
        normalScale: new Vector2(1, -1),
      });
      return [name, material] as const;
    }));
    return Object.fromEntries(entries) as Surfaces;
  } finally {
    loader.dispose();
  }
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
