// Runs the browser checks in order against a running server. Each script prints PASS/FAIL lines and exits non-zero on any failure.
//   npm run seed:demo -- --reset && npm start   (in another terminal)
//   npm run e2e
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
// Read-only checks first, then the ones that change demo data.
const scripts = ['tour.mjs', 'blueprint.mjs', 'money-flows.mjs', 'qrcard.mjs', 'staff-workflow.mjs', 'self-service.mjs'];
let failed = 0;
for (const s of scripts) {
  console.log(`\n=== ${s}`);
  const r = spawnSync('node', [path.join(dir, s)], { stdio: 'inherit' });
  if (r.status !== 0) failed++;
}
console.log(failed ? `\n${failed} script(s) failed` : '\nAll browser checks passed');
process.exit(failed ? 1 : 0);
