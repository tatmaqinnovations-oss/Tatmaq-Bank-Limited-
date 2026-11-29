/**
 * Bundles the whole API (server code, every dependency, and the SQL migrations) into one file, api/[...path].mjs, which Vercel runs as a
 * serverless function. The catch-all name makes every /api/... request reach it with the browser's own path, with no rewrite rule involved. One file means no module-resolution surprises on the host, nothing to trace or copy, and a cold start that reads
 * a single file. Run it with: npm run build:api
 */
import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';

const root = path.resolve(import.meta.dirname, '..');
const migrations = path.join(root, 'server', 'src', 'db', 'migrations');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

/** Replaces db/embedded.ts (an empty stub when running from source) with a module that carries every migration as text. */
const embedMigrations = {
  name: 'embed-migrations',
  setup(b) {
    b.onLoad({ filter: /server[\\/]src[\\/]db[\\/]embedded\.ts$/ }, () => {
      const files = fs.readdirSync(migrations).filter((f) => f.endsWith('.sql')).sort();
      const sql = Object.fromEntries(files.map((f) => [f, fs.readFileSync(path.join(migrations, f), 'utf8')]));
      return { contents: `export const embeddedMigrations = ${JSON.stringify(sql)};`, loader: 'ts', watchDirs: [migrations] };
    });
  },
};

/**
 * unicode-properties (used by the PDF library for text layout) reads its data file from beside its own source. Inside a single-file
 * bundle that file does not exist. The package ships a variant that carries the same data as base64 text for browsers; use it.
 */
const inlineUnicodeData = {
  name: 'inline-unicode-data',
  setup(b) {
    b.onResolve({ filter: /^#binary-trie$/ }, (args) => ({ path: path.resolve(args.resolveDir, 'binaryTrie.browser.js') }));
  },
};

const out = path.join(root, 'api', '[...path].mjs');
const result = await build({
  entryPoints: [path.join(root, 'server', 'src', 'vercel.ts')],
  outfile: out,
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  // CommonJS dependencies call require() for Node's own modules; this gives them one inside an ES module.
  banner: { js: "import { createRequire as __tmCreateRequire } from 'node:module';\nconst require = __tmCreateRequire(import.meta.url);" },
  define: { 'process.env.TATMAQ_BUNDLED': '"1"', 'process.env.TATMAQ_VERSION': JSON.stringify(pkg.version) },
  // Optional native or edge-runtime drivers that pg and nodemailer mention but never need here.
  external: ['pg-native', 'cloudflare:sockets'],
  plugins: [embedMigrations, inlineUnicodeData],
  legalComments: 'none',
  logLevel: 'warning',
  metafile: true,
});

const kb = Math.round(fs.statSync(out).size / 1024);
const inputs = Object.keys(result.metafile.inputs).filter((f) => f.includes('server/src/db/embedded')).length;
console.log(`api/[...path].mjs written: ${kb} kB, ${fs.readdirSync(migrations).filter((f) => f.endsWith('.sql')).length} migrations embedded${inputs ? '' : ' (WARNING: embedded module not found)'}`);
