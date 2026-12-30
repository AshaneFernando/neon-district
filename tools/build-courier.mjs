// Turns the CC0 mannequin into our courier: keeps the clips we use and paints an original outfit.
import { NodeIO } from '@gltf-transform/core';
import { EXTMeshoptCompression, KHRMeshQuantization } from '@gltf-transform/extensions';
import { dedup, meshopt, prune, resample } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';

// Clips for later milestones are added here when they are needed.
const CLIPS = ['Idle_Loop', 'Walk_Loop', 'Jog_Fwd_Loop', 'Sprint_Loop', 'Jump_Start', 'Jump_Loop', 'Jump_Land', 'Driving_Loop',
  'Punch_Jab', 'Punch_Cross', 'Sword_Attack', 'Pistol_Aim_Neutral', 'Pistol_Reload', 'Hit_Chest', 'Death01'];

const srgb = (hex) => [16, 8, 0].map((s) => {
  const c = ((hex >> s) & 255) / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});
const SKIN = srgb(0xb98363), HAIR = srgb(0x2a1d18), JACKET = srgb(0xe0632b), SLEEVE = srgb(0x23424a);
const TROUSERS = srgb(0x2c3442), SHOE = srgb(0xe8e4da), STRIPE = srgb(0xf3e3b0), GLOVE = srgb(0x1c1f24);

function paint(bone, [x, y, z]) {
  if (/head/.test(bone)) return y > 1.71 || (z < -0.015 && y > 1.58) ? HAIR : SKIN;
  if (/neck/.test(bone)) return SKIN;
  if (/hand|index|middle|ring|pinky|thumb/.test(bone)) return GLOVE;
  if (/forearm/.test(bone)) return SLEEVE;
  if (/upper_arm|shoulder/.test(bone)) return Math.abs(x) > 0.36 ? SLEEVE : JACKET;
  if (/spine/.test(bone)) return y > 1.2 && y < 1.26 ? STRIPE : JACKET;
  if (/foot|toe/.test(bone)) return SHOE;
  return TROUSERS;
}

export async function buildCourier(input, output) {
  await MeshoptEncoder.ready;
  const io = new NodeIO()
    .registerExtensions([EXTMeshoptCompression, KHRMeshQuantization])
    .registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder });
  const doc = await io.read(input);
  const root = doc.getRoot();

  for (const a of root.listAnimations()) {
    if (CLIPS.includes(a.getName())) continue;
    // Samplers and channels outlive their clip unless they are disposed too.
    for (const s of a.listSamplers()) s.dispose();
    for (const c of a.listChannels()) c.dispose();
    a.dispose();
  }
  const kept = root.listAnimations().map((a) => a.getName());
  const missing = CLIPS.filter((c) => !kept.includes(c));
  if (missing.length) throw new Error(`Missing clips: ${missing}`);

  const joints = root.listSkins()[0].listJoints().map((j) => j.getName());
  const buffer = root.listBuffers()[0];
  for (const prim of root.listMeshes()[0].listPrimitives()) {
    const pos = prim.getAttribute('POSITION'), jo = prim.getAttribute('JOINTS_0'), we = prim.getAttribute('WEIGHTS_0');
    const colors = new Float32Array(pos.getCount() * 3);
    for (let i = 0; i < pos.getCount(); i++) {
      const w = we.getElement(i, []);
      const bone = joints[jo.getElement(i, [])[w.indexOf(Math.max(...w))]];
      colors.set(paint(bone, pos.getElement(i, [])), i * 3);
    }
    prim.setAttribute('COLOR_0', doc.createAccessor().setType('VEC3').setArray(colors).setBuffer(buffer));
    prim.setAttribute('TEXCOORD_0', null).setAttribute('TEXCOORD_1', null);
    prim.getMaterial().setBaseColorFactor([1, 1, 1, 1]).setRoughnessFactor(0.75).setDoubleSided(false);
  }
  await doc.transform(resample(), dedup(), prune(), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  await io.write(output, doc);
}
