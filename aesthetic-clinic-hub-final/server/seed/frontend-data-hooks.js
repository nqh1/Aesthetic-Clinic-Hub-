/**
 * Node module hooks that let the seed script import the frontend's seed data
 * modules (src/data/*.js) unchanged, so the mock database and MongoDB are
 * seeded from one source of truth:
 *
 * - `@/…` resolves to the frontend `src/` folder (the Vite alias);
 * - extensionless relative imports resolve to `.js` / `index.js` (Vite style);
 * - image imports become their public media URL (`/media/<path under assets/images>`),
 *   which the API serves from MEDIA_DIR.
 */
import { existsSync, statSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const FRONTEND_SRC = fileURLToPath(new URL('../../src/', import.meta.url));
const IMAGES_DIR = path.join(FRONTEND_SRC, 'assets', 'images');
const ASSET_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.svg', '.avif']);

function resolveFile(base) {
  if (existsSync(base) && statSync(base).isFile()) return base;
  for (const candidate of [`${base}.js`, `${base}.jsx`, path.join(base, 'index.js')]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export async function resolve(specifier, context, nextResolve) {
  let target = null;
  if (specifier.startsWith('@/')) target = path.join(FRONTEND_SRC, specifier.slice(2));
  else if ((specifier.startsWith('./') || specifier.startsWith('../')) && context.parentURL?.startsWith('file:')) {
    const parentPath = fileURLToPath(context.parentURL);
    if (parentPath.startsWith(FRONTEND_SRC)) target = path.resolve(path.dirname(parentPath), specifier);
  }
  if (target) {
    const file = ASSET_EXTENSIONS.has(path.extname(target).toLowerCase()) ? target : resolveFile(target);
    if (file) return { url: pathToFileURL(file).href, shortCircuit: true, format: ASSET_EXTENSIONS.has(path.extname(file).toLowerCase()) ? 'module' : undefined };
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url.startsWith('file:')) {
    const file = fileURLToPath(url);
    if (ASSET_EXTENSIONS.has(path.extname(file).toLowerCase())) {
      const mediaPath = `/media/${path.relative(IMAGES_DIR, file).split(path.sep).join('/')}`;
      return { format: 'module', source: `export default ${JSON.stringify(mediaPath)};`, shortCircuit: true };
    }
    // Frontend source files are ES modules even though the frontend package.json has no "type" field.
    if (file.startsWith(FRONTEND_SRC) && file.endsWith('.js')) return nextLoad(url, { ...context, format: 'module' });
  }
  return nextLoad(url, context);
}
