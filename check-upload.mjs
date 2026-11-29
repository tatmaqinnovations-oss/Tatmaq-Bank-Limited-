/**
 * Checks that every file of the project made it into the repository before anything is built.
 *
 * Uploading through GitHub's website is the usual way people get the code into a repository, and the website accepts at most 100 files
 * per upload and stops there without saying so. This project has more than that, so a repository that looks complete can be missing a
 * whole folder, and the build then fails far from the cause with an error about a file that "could not be resolved".
 *
 *   node scripts/check-upload.mjs            checks the repository against scripts/manifest.txt (the build runs this first)
 *   node scripts/check-upload.mjs --update   rewrites scripts/manifest.txt after files are added or removed (CI checks it is current)
 */
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const manifest = path.join(root, 'scripts', 'manifest.txt');
// Things that exist on a developer's machine but are not part of the repository.
const SKIP_DIRS = new Set(['node_modules', 'data', 'backups', 'dist', 'shots', '.git', '.vercel']);
const SKIP_FILES = new Set(['.env', 'scripts/manifest.txt']);
// The build needs none of these. The automatic tests, browser checks, documents and GitHub automations can arrive later, and a hidden
// folder such as .github is easy to miss, so missing ones are reported but never stop the build.
const OPTIONAL = /^(\.github\/|server\/tests\/|e2e\/|docs\/)/;

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(root, full).split(path.sep).join('/');
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(full, out);
    } else if (!SKIP_FILES.has(rel) && !rel.endsWith('.log')) out.push(rel);
  }
  return out;
}

if (process.argv.includes('--update')) {
  const files = walk(root).sort();
  fs.writeFileSync(manifest, `${files.join('\n')}\n`);
  console.log(`scripts/manifest.txt now lists ${files.length} files`);
  process.exit(0);
}

if (!fs.existsSync(manifest)) {
  console.error('scripts/manifest.txt is missing from the repository, so the upload cannot be checked. It is part of the project: add it from the original zip.');
  process.exit(1);
}

const wanted = fs.readFileSync(manifest, 'utf8').split('\n').filter(Boolean);
const absent = wanted.filter((f) => !fs.existsSync(path.join(root, f)));
const missing = absent.filter((f) => !OPTIONAL.test(f));
const optional = absent.filter((f) => OPTIONAL.test(f));
if (!absent.length) {
  console.log(`[check] all ${wanted.length} files of the project are present`);
  process.exit(0);
}
if (!missing.length) {
  console.log(`[check] everything the build needs is present. Note: ${optional.length} optional files are missing (${[...new Set(optional.map((f) => f.split('/')[0]))].join(', ')}). They hold the automatic tests, the browser checks, the documents and the nightly backup workflow; the website works without them, so add them when you can.`);
  process.exit(0);
}

const folders = new Map();
for (const f of missing) {
  const folder = f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '(top level)';
  folders.set(folder, (folders.get(folder) ?? 0) + 1);
}
console.error(`\n[check] FAILED: ${missing.length} files the build needs are not in this repository, so it cannot be built (the project has ${wanted.length} files).\n`);
console.error('Missing, by folder:');
for (const [folder, n] of [...folders].sort((a, b) => b[1] - a[1]).slice(0, 12)) console.error(`  ${String(n).padStart(3)}  ${folder}`);
console.error(`\nFirst few: ${missing.slice(0, 5).join(', ')}`);
console.error(`
Why this happens: GitHub's website accepts at most 100 files in one upload and silently stops there, but this project has ${wanted.length}.
How to fix it, either way:
  1. Upload what is missing in batches of fewer than 100 files (drag the missing folders in, commit, repeat), or
  2. Use GitHub Desktop or git, which have no limit: add the whole folder and push.
DEPLOY.md, Step 1, explains both. When every file is there, this check passes and the build continues.
`);
process.exit(1);
