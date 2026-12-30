// Writes sw.js after a build, listing every file with a fingerprint of its contents.
import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

export function serviceWorker() {
  let out = '';
  return {
    name: 'calder-service-worker',
    apply: 'build',
    configResolved(config) {
      out = join(config.root, config.build.outDir);
    },
    async closeBundle() {
      const files = {};
      for (const f of await readdir(out, { recursive: true, withFileTypes: true })) {
        if (!f.isFile() || f.name === 'sw.js') continue;
        const path = join(f.parentPath, f.name);
        files[relative(out, path).replaceAll('\\', '/')] = createHash('sha256').update(await readFile(path)).digest('hex').slice(0, 12);
      }
      const source = await readFile(new URL('./sw-template.js', import.meta.url), 'utf8');
      await writeFile(join(out, 'sw.js'), source.replace('__FILES__', JSON.stringify(files)));
    },
  };
}
