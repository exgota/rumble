// Lets Node import the worker and the shared v4 TypeScript directly. Node's own type stripping
// cannot load `export const enum` (src/shared/v4_protocol.ts), so .ts files go through esbuild,
// which Vite already installs. Extension-less relative imports from .ts files resolve to .ts.
import { createRequire, registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const esbuild = createRequire(path.join(root, 'package.json'))('esbuild');

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && !path.extname(specifier) && context.parentURL?.endsWith('.ts')) return nextResolve(`${specifier}.ts`, context);
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (!url.startsWith('file:') || !url.endsWith('.ts')) return nextLoad(url, context);
    const file = fileURLToPath(url);
    const { code } = esbuild.transformSync(readFileSync(file, 'utf8'), { loader: 'ts', format: 'esm', sourcefile: file, target: 'es2022' });
    return { format: 'module', source: code, shortCircuit: true };
  },
});
