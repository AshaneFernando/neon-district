import { BufferAttribute, type BufferGeometry, Matrix4, Mesh, MeshStandardMaterial, type InstancedMesh, type Material, type Object3D } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/** How far from the camera shadows can be seen, in metres. Set by the graphics preset. */
export const shadows = { reach: 200 };

/**
 * One shape made from everything inside an object, with the colours of its materials stored in the shape.
 * @param piece Number kept with each part, for materials that must still be told apart.
 */
export function mergeShapes(root: Object3D, piece?: (m: Material) => number): BufferGeometry {
  const parts: BufferGeometry[] = [];
  root.updateMatrixWorld(true);
  const inverse = root.matrixWorld.clone().invert();
  root.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    const material = mesh.material as MeshStandardMaterial, source = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
    const g = source.applyMatrix4(new Matrix4().multiplyMatrices(inverse, mesh.matrixWorld)), n = g.getAttribute('position').count;
    const own = g.getAttribute('color'), color = new Float32Array(n * 3), { r, g: green, b } = material.color;
    for (let i = 0; i < n; i++) color.set([r * (own?.getX(i) ?? 1), green * (own?.getY(i) ?? 1), b * (own?.getZ(i) ?? 1)], i * 3);
    for (const name of Object.keys(g.attributes)) if (name !== 'position' && name !== 'normal') g.deleteAttribute(name);
    g.setAttribute('color', new BufferAttribute(color, 3));
    if (piece) g.setAttribute('piece', new BufferAttribute(new Float32Array(n).fill(piece(material)), 1));
    parts.push(g);
  });
  return mergeGeometries(parts);
}

const plain = new MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.15 });
/** Draws a small object made of many parts in one go. */
export function merged(root: Object3D): Mesh {
  const mesh = new Mesh(mergeShapes(root), plain);
  mesh.castShadow = true;
  return mesh;
}

/** Draws only the first few of many copies into the shadow map. The nearest must come first. */
export function limitShadows(mesh: InstancedMesh, count: () => number): void {
  let all = 0;
  mesh.onBeforeShadow = () => {
    all = mesh.count;
    mesh.count = Math.min(all, count());
  };
  mesh.onAfterShadow = () => { mesh.count = all; };
}
