/**
 * Bundles the whole API (server code, every dependency, and the SQL migrations) into one file, api/index.mjs, which Vercel runs as a
 * serverless function. One file means no module-resolution surprises on the host, nothing to trace or copy, and a cold start that reads
 * a single file. Run it with: npm run build:api
 *
 * The function is a plain file on purpose. A catch-all file name such as api/[...path].mjs only receives one-segment paths on Vercel
 * (/api/health), so /api/auth/login would be answered with a 404. vercel.json rewrites every /api/... path to this function instead and
 * the function still sees the browser's own path, which is what the router inside it matches on.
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

/** Stops a build whose vercel.json would leave most of the API unreachable (see the note at the top of this file). */
function assertApiIsRouted() {
  const { rewrites = [] } = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8'));
  for (const sample of ['/api/health', '/api/auth/login', '/api/admin/customers/12/documents', '/api/cron/daily']) {
    const rule = rewrites.find((r) => new RegExp(`^${r.source}$`).test(sample));
    if (!rule || rule.destination !== '/api/index') {
      throw new Error(`vercel.json must rewrite ${sample} to /api/index (it ${rule ? `goes to ${rule.destination}` : 'matches no rewrite'}). Without that rule Vercel answers 404 for API paths with more than one segment.`);
    }
  }
}
assertApiIsRouted();

// An earlier version of this project named the function api/[...path].mjs. Never ship a second copy of the server beside the real one.
fs.rmSync(path.join(root, 'api', '[...path].mjs'), { force: true });

const out = path.join(root, 'api', 'index.mjs');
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
console.log(`api/index.mjs written: ${kb} kB, ${fs.readdirSync(migrations).filter((f) => f.endsWith('.sql')).length} migrations embedded${inputs ? '' : ' (WARNING: embedded module not found)'}`);
