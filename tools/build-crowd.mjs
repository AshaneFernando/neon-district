// Makes a light version of the courier for people seen in numbers. It has no clips, as it borrows the courier's.
import { NodeIO } from '@gltf-transform/core';
import { EXTMeshoptCompression, KHRMeshQuantization } from '@gltf-transform/extensions';
import { dedup, dequantize, joinPrimitives, meshopt, prune, simplify, weld } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';

const TRIANGLES = 1300;

export async function buildCrowd(input, output) {
  await Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready, MeshoptSimplifier.ready]);
  const io = new NodeIO()
    .registerExtensions([EXTMeshoptCompression, KHRMeshQuantization])
    .registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder });
  const doc = await io.read(input), root = doc.getRoot();
  for (const a of root.listAnimations()) {
    for (const s of a.listSamplers()) s.dispose();
    for (const c of a.listChannels()) c.dispose();
    a.dispose();
  }
  await doc.transform(dequantize());
  const mesh = root.listMeshes()[0], prims = mesh.listPrimitives();
  const material = prims[0].getMaterial();
  for (const p of prims) p.setMaterial(material);
  const joined = joinPrimitives(prims);
  for (const p of prims) {
    mesh.removePrimitive(p);
    p.dispose();
  }
  mesh.addPrimitive(joined);
  const count = () => joined.getIndices().getCount() / 3;
  await doc.transform(weld());
  await doc.transform(simplify({ simplifier: MeshoptSimplifier, ratio: TRIANGLES / count(), error: 0.05 }), dedup(), prune(), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  await io.write(output, doc);
  return mesh.listPrimitives()[0].getIndices().getCount() / 3;
}
