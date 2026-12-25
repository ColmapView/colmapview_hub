import { isBuiltin } from 'node:module';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const projectPath = file => relative(import.meta.dirname, file).split(sep).join('/');
const buildScripts = 'scripts/{build,catalog,lib}/**/*.{js,mjs}';
// Operator commands that open D1 are neither build entry points nor offline helpers.
const databaseTools = ['scripts/catalog/assign-share-names.mjs', 'scripts/lib/catalog-store.mjs', 'scripts/lib/hub-database.mjs'];
const offlineMessage = 'Keep builds offline. Run network audits, D1 operations and deployment separately.';

const runtimeImports = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    const [root, layer] = projectPath(context.filename).split('/', 2);
    const offline = root === 'scripts';
    const directory = dirname(context.filename);

    function allowed(name) {
      if (name.startsWith('.') || isAbsolute(name)) {
        const target = projectPath(resolve(directory, name.split(/[?#]/, 1)[0]));
        if (offline) return !databaseTools.includes(target) && /^(scripts\/(build|catalog|lib)|src\/shared)\//.test(target);
        return target.startsWith(`src/${layer}/`) || target.startsWith('src/shared/');
      }
      if (offline) return name === 'esbuild' || (isBuiltin(name) && !/^(node:)?(https?|http2|net|tls|dns|dgram)(\/|$)/.test(name));
      return layer === 'worker' || (!isBuiltin(name) && !/^(node|cloudflare):/.test(name));
    }

    function check({ source }) {
      if (!source) return; // Local export, not a re-export.
      // The offline renderer and license classifier import in-memory esbuild output.
      if (offline && source.type === 'TemplateLiteral' && source.quasis[0].value.cooked === 'data:text/javascript;base64,') return;
      const name = source.type === 'TemplateLiteral' && source.expressions.length === 0
        ? source.quasis[0].value.cooked : source.value;
      if (typeof name !== 'string') {
        context.report({ node: source, message: 'Use a literal import path so the Hub runtime boundary can be checked.' });
      } else if (!allowed(name)) {
        context.report({ node: source, message: offline ? offlineMessage : `src/${layer} cannot import ${name}. Put cross-runtime code in src/shared.` });
      }
    }

    const visitors = { ImportDeclaration: check, ImportExpression: check, TSImportType: check,
      ExportNamedDeclaration: check, ExportAllDeclaration: check };
    if (offline) visitors['CallExpression[callee.name="runPython"]'] = node => {
      const [mode, module] = node.arguments[0]?.elements ?? [];
      if (mode?.value !== '-m' || !/^scripts\.catalog\./.test(module?.value)) {
        context.report({ node, message: 'Run offline Python modules with runPython(["-m", "scripts.catalog.…"]).' });
      }
    };
    return visitors;
  },
};

export default tseslint.config(
  { ignores: ['node_modules/**', '.tmp/**', '.wrangler/**', 'public/hub/assets/**', 'worker-configuration.d.ts', 'playwright-report/**', 'test-results/**'] },
  { files: ['**/*.ts'], extends: [js.configs.recommended, ...tseslint.configs.recommended] },
  { files: ['**/*.mjs', 'eslint.config.js'], extends: [js.configs.recommended], languageOptions: { globals: globals.node } },
  { files: ['scripts/audit/audit-browser-transport.mjs', 'scripts/audit/audit-viewer-sample.mjs', 'scripts/audit/audit-native-transport.mjs'], languageOptions: { globals: globals.browser } },
  { files: ['src/{client,worker,shared}/**/*.{ts,js,mjs}', buildScripts], ignores: databaseTools,
    plugins: { hub: { rules: { 'runtime-imports': runtimeImports } } },
    rules: { 'hub/runtime-imports': 'error' } },
  { files: [buildScripts], ignores: databaseTools,
    rules: { 'no-restricted-globals': ['error', { checkGlobalObject: true, globalObjects: ['global'],
      globals: ['fetch', 'WebSocket', 'EventSource', 'require'].map(name => ({ name, message: offlineMessage })) }] } },
);
