// tests/aggregator-dedupe-score-fallback.test.mjs — pre-scoring aggregator dedupe and the
// report-score fallback used when a worker ends without a JSON result block.
//
// Run:  node tests/aggregator-dedupe-score-fallback.test.mjs

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fail, pass, ROOT } from './helpers.mjs';

console.log('\npipeline-to-batch-input drops aggregator duplicates');
const dir = mkdtempSync(join(tmpdir(), 'agg-dedupe-'));
try {
  mkdirSync(join(dir, 'data'));
  mkdirSync(join(dir, 'batch'));
  writeFileSync(join(dir, 'data', 'pipeline.md'), [
    '## Pending',
    '',
    '- [ ] https://www.builtinchicago.org/job/acme-aml-lead/1 | Acme | AML Lead | Chicago, IL',
    '- [ ] https://acme.wd1.myworkdayjobs.com/en-US/careers/job/AML-Lead_R1 | Acme | AML  Lead | Chicago, IL',
    '- [ ] https://resuminder.com/job/9 | Solo Co | Fraud Analyst | Remote',
    '- [ ] https://www.simplyhired.ie/job/abc | Solo Co | Fraud Analyst | Remote',
    '- [ ] https://www.linkedin.com/jobs/view/1 | Other | Analyst',
    '- [ ] https://example.com/job/2 | Other | Analyst | Remote',
    '',
    '## Processed',
    '',
  ].join('\n'));
  const r = spawnSync(process.execPath, [join(ROOT, 'batch', 'pipeline-to-batch-input.mjs')], {
    env: { ...process.env, CAREER_OPS_DATA_DIR: dir },
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  const tsv = readFileSync(join(dir, 'batch', 'batch-input.tsv'), 'utf8');
  assert.doesNotMatch(tsv, /builtinchicago/);
  assert.match(tsv, /myworkdayjobs\.com/);
  assert.match(tsv, /resuminder\.com/);
  assert.doesNotMatch(tsv, /simplyhired\.ie/);
  assert.doesNotMatch(tsv, /linkedin\.com/);
  assert.match(tsv, /example\.com\/job\/2/);
  pass('aggregator dropped when an employer URL exists; one kept when only aggregators remain');
} catch (error) {
  fail(error.message);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log('\nbatch-runner report_score fallback');
const rdir = mkdtempSync(join(tmpdir(), 'agg-score-'));
try {
  writeFileSync(join(rdir, '2150-acme-2026-09-25.md'), '# Evaluation\n\n**Score:** 2.5/5\n');
  writeFileSync(join(rdir, '2151-acme-2026-09-25.md'), '# Evaluation\n\nno score line\n');
  writeFileSync(join(rdir, '2152-RESERVED.md'), '**Score:** 4.0/5\n');
  const run = (n) => spawnSync('bash', ['-c',
    'eval "$(sed -n \'/^report_score() {/,/^}/p\' "$1")"; REPORTS_DIR="$2"; report_score "$3"',
    'bash', join(ROOT, 'batch', 'batch-runner.sh'), rdir, n], { encoding: 'utf8' }).stdout.trim();
  assert.equal(run('2150'), '2.5');
  assert.equal(run('2151'), '-');
  assert.equal(run('2152'), '-');
  assert.equal(run('9999'), '-');
  pass('score read from the report header; "-" when absent or only a reservation');
} catch (error) {
  fail(error.message);
} finally {
  rmSync(rdir, { recursive: true, force: true });
}
