import { build } from 'esbuild';

export async function catalogRenderer() {
  const result = await build({ entryPoints: ['src/shared/catalog-pages.ts', 'src/shared/catalog.ts', 'src/shared/csp.ts',
    'src/shared/individual-catalog.ts', 'src/shared/postings.ts', 'src/shared/individual-pages.ts', 'src/shared/pages.ts',
    'src/shared/ui-version.ts', 'src/shared/discovery.ts'], bundle: true, write: false,
    outdir: '.tmp/catalog-renderer', platform: 'node', format: 'esm', target: 'es2022' });
  const modules = await Promise.all(result.outputFiles.map(file => import(`data:text/javascript;base64,${Buffer.from(file.contents).toString('base64')}`)));
  return Object.assign({}, ...modules);
}
