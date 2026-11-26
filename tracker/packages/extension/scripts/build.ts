import { cpSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dir, '..');
const dist = join(root, 'dist');
mkdirSync(dist, { recursive: true });

// Service worker and popup are loaded as ES modules.
const esmResult = await Bun.build({
  entrypoints: [join(root, 'src/background.ts'), join(root, 'src/popup.ts')],
  outdir: dist,
  target: 'browser',
  format: 'esm',
  minify: false,
});

if (!esmResult.success) {
  console.error(esmResult.logs);
  process.exit(1);
}

// Content script is declared as a classic script in manifest.json: bundle as IIFE with no `export`.
const contentResult = await Bun.build({
  entrypoints: [join(root, 'src/content.ts')],
  outdir: dist,
  target: 'browser',
  format: 'iife',
  minify: false,
});

if (!contentResult.success) {
  console.error(contentResult.logs);
  process.exit(1);
}

cpSync(join(root, 'manifest.json'), join(dist, 'manifest.json'));
cpSync(join(root, 'src/popup.html'), join(dist, 'popup.html'));
console.log(`Built MV3 extension to ${dist}`);
