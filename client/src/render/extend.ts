import type { Material, WebGLProgramParametersWithUniforms } from 'three';

type Extension = (shader: WebGLProgramParametersWithUniforms) => void;
const extensions = new WeakMap<Material, Extension>();

/** Adds our own steps to a built-in material. They are kept when cascaded shadows add theirs. */
export function extend<T extends Material>(m: T, key: string, change: Extension): T {
  extensions.set(m, change);
  m.onBeforeCompile = change;
  m.customProgramCacheKey = () => key;
  return m;
}
export const extensionOf = (m: Material): Extension | null => extensions.get(m) ?? null;
