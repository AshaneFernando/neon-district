import { DataTexture, DataUtils, EquirectangularReflectionMapping, HalfFloatType, Vector3 } from 'three';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';

export interface Sky {
  texture: DataTexture;
  /** Points from the ground to the sun. */
  sunDirection: Vector3;
}

/** Loads an HDR sky, finds its sun so shadows line up with it, and caps the sun so it is not lit twice. */
export async function loadSky(url: string): Promise<Sky> {
  const texture = await new HDRLoader().setDataType(HalfFloatType).loadAsync(url);
  const { width, height } = texture.image;
  const data = texture.image.data as unknown as Uint16Array;

  let best = -1;
  let bestIndex = 0;
  const cap = DataUtils.toHalfFloat(12);
  for (let i = 0; i < data.length; i += 4) {
    // Positive half floats sort in the same order as their raw bits.
    const lum = data[i]! + data[i + 1]! + data[i + 2]!;
    if (lum > best) {
      best = lum;
      bestIndex = i / 4;
    }
    for (let c = i; c < i + 3; c++) if (data[c]! > cap) data[c] = cap;
  }
  const azimuth = (((bestIndex % width) + 0.5) / width - 0.5) * Math.PI * 2;
  const elevation = (0.5 - (Math.floor(bestIndex / width) + 0.5) / height) * Math.PI;
  const flat = Math.cos(elevation);

  texture.mapping = EquirectangularReflectionMapping;
  texture.needsUpdate = true;
  return {
    texture,
    sunDirection: new Vector3(Math.cos(azimuth) * flat, Math.sin(elevation), Math.sin(azimuth) * flat).normalize(),
  };
}
