// Runs the browser checks in order against a running server. Each script prints PASS/FAIL lines and exits non-zero on any failure.
//   npm run seed:demo -- --reset && npm start   (in another terminal)
//   npm run e2e
// At the end it prints how many checks each script made, so a script that quietly stopped checking things shows up.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
// Read-only checks first, then the ones that change demo data.
const scripts = ['landing.mjs', 'tour.mjs', 'blueprint.mjs', 'money-flows.mjs', 'qrcard.mjs', 'complaints.mjs', 'pricing.mjs', 'loan-apply.mjs', 'staff-workflow.mjs', 'self-service.mjs'];

/** Runs one script, shows its output as it arrives, and counts the PASS and FAIL lines. */
function run(script) {
  return new Promise((resolve) => {
    const counts = { pass: 0, fail: 0 };
    let tail = '';
    const child = spawn('node', [path.join(dir, script)], { stdio: ['inherit', 'pipe', 'inherit'] });
    child.stdout.on('data', (chunk) => {
      process.stdout.write(chunk);
      const lines = (tail + chunk.toString()).split('\n');
      tail = lines.pop() ?? '';
      for (const line of lines) {
        if (line.startsWith('PASS ')) counts.pass++;
        else if (line.startsWith('FAIL ')) counts.fail++;
      }
    });
    child.on('close', (code) => resolve({ script, code, ...counts }));
  });
}

const results = [];
for (const s of scripts) {
  console.log(`\n=== ${s}`);
  results.push(await run(s));
}

console.log('\n=== Summary');
for (const r of results) console.log(`${r.code === 0 && r.fail === 0 ? 'ok  ' : 'FAIL'}  ${r.script.padEnd(20)} ${String(r.pass).padStart(4)} passed${r.fail ? `, ${r.fail} failed` : ''}${r.code !== 0 && r.fail === 0 ? '  (the script stopped with an error)' : ''}`);
const total = results.reduce((n, r) => n + r.pass, 0);
const failed = results.filter((r) => r.code !== 0 || r.fail > 0).length;
console.log(`${failed ? `\n${failed} script(s) failed` : `\nAll browser checks passed (${total} checks)`}`);
process.exit(failed ? 1 : 0);
