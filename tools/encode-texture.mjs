// Encodes one image to KTX2. Runs as a child process so several can go at once.
import { readFile, writeFile } from 'node:fs/promises';
import sharp from 'sharp';
import { encodeToKTX2 } from 'ktx2-encoder';

const [input, output, kind] = process.argv.slice(2);
const imageDecoder = async (buffer) => {
  const { data, info } = await sharp(buffer).resize(1024, 1024).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8Array(data), width: info.width, height: info.height };
};
const normal = kind === 'nor';
const color = kind === 'diff' || kind === 'glow';
// Normal maps need the higher quality format; colour and packed maps do not.
const out = await encodeToKTX2(new Uint8Array(await readFile(input)), {
  isUASTC: normal,
  needSupercompression: normal,
  enableRDO: normal,
  rdoQualityLevel: 2,
  qualityLevel: 160,
  compressionLevel: 2,
  generateMipmap: true,
  isNormalMap: normal,
  isPerceptual: color,
  isSetKTX2SRGBTransferFunc: color,
  imageDecoder,
});
await writeFile(output, out);
