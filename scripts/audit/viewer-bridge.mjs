import { execFileSync } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const TRANSPORT_MODULES = {
  'offline-throw': `
    export const fetchDatasetResource = () => { throw new Error("Unexpected network read in offline audit"); };
    export const fetchDatasetRequest = fetchDatasetResource;
  `,
  'anonymous-fetch': `
    export const fetchDatasetResource = (url, timeout, options = {}) => {
      const source = new URL(url);
      if (source.protocol !== 'https:' || source.username || source.password || source.hash) {
        throw new Error('Operator sources require public credential-free HTTPS.');
      }
      return fetch(source, { ...options, signal: AbortSignal.any([...(options.signal ? [options.signal] : []), AbortSignal.timeout(timeout)]) });
    };
    export const fetchDatasetRequest = fetchDatasetResource;
  `,
  'raw-fetch': `
    export const fetchDatasetResource = (url, timeout, init) => fetch(url, init);
    export const fetchDatasetRequest = fetchDatasetResource;
  `,
};

function virtualStubPlugin() {
  return {
    name: 'viewer-bridge-virtual-stubs',
    setup(pluginBuild) {
      pluginBuild.onResolve({ filter: /^(?:virtual:video-decoder-wasm|@ffmpeg\/ffmpeg\/worker\?worker&url|@ffmpeg\/core\?url)$/ },
        args => ({ path: args.path, namespace: 'viewer-virtual' }));
      pluginBuild.onLoad({ filter: /.*/, namespace: 'viewer-virtual' }, () => ({
        contents: 'export default "";',
        loader: 'js',
      }));
    },
  };
}

function transportPlugin(mode) {
  const contents = TRANSPORT_MODULES[mode];
  const plugins = [virtualStubPlugin()];
  if (!contents) return plugins;
  plugins.push({
    name: `viewer-bridge-${mode}`,
    setup(pluginBuild) {
      pluginBuild.onResolve({ filter: /fetchDatasetResource$/ }, () => ({ path: 'transport', namespace: 'audit' }));
      pluginBuild.onLoad({ filter: /.*/, namespace: 'audit' }, () => ({ contents, loader: 'js' }));
    },
  });
  return plugins;
}

export async function readViewerRevision(viewerRoot, { requireClean = true } = {}) {
  const viewer = resolve(viewerRoot);
  const viewerCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: viewer, encoding: 'utf8' }).trim();
  if (!/^[a-f0-9]{40}$/.test(viewerCommit)) throw new Error('Invalid viewer commit revision');
  if (requireClean && execFileSync('git', ['status', '--porcelain', '--', 'src'], { cwd: viewer, encoding: 'utf8' }).trim()) {
    throw new Error('Audit requires committed viewer dependencies');
  }
  const viewerVersion = JSON.parse(await readFile(resolve(viewer, 'package.json'), 'utf8')).version;
  return { viewerCommit, viewerVersion };
}

/** Bundle selected TypeScript exports from a colmap-webview checkout for operator audit scripts. */
export async function loadViewerExports({
  viewerRoot,
  exports: exportMap,
  extraContents = '',
  outfile,
  transport = 'none',
  define,
  cacheBust = false,
}) {
  const viewer = resolve(viewerRoot);
  const lines = Object.entries(exportMap).map(([file, names]) =>
    `export {${names.join(', ')}} from ${JSON.stringify(resolve(viewer, file))};`);
  if (extraContents) lines.push(extraContents);
  const buildOptions = {
    stdin: { contents: lines.join('\n'), resolveDir: viewer, loader: 'ts' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    ...(define ? { define } : {}),
    plugins: transportPlugin(transport),
  };
  if (outfile) {
    const target = resolve(outfile);
    await mkdir(dirname(target), { recursive: true });
    await build({ ...buildOptions, outfile: target });
    const url = pathToFileURL(target).href + (cacheBust ? `?${Date.now()}` : '');
    return import(url);
  }
  const result = await build({ ...buildOptions, write: false });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString('base64')}`);
}
