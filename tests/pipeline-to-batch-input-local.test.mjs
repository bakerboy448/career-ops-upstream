// tests/pipeline-to-batch-input-local.test.mjs — Pending `local:jds/` rows
// (Apify results carrying their own JD) are seeded into batch-input.tsv.
//
// Run:  node tests/pipeline-to-batch-input-local.test.mjs

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fail, pass, rmSync, ROOT } from './helpers.mjs';

console.log('\npipeline-to-batch-input seeds local: JD rows');

const dir = mkdtempSync(join(tmpdir(), 'p2b-'));
try {
  mkdirSync(join(dir, 'data'));
  mkdirSync(join(dir, 'batch'));
  writeFileSync(join(dir, 'data', 'pipeline.md'), [
    '## Pending',
    '',
    '- [ ] https://example.com/job/1 | Acme | Analyst | Chicago, IL',
    '- [ ] local:jds/acme-aml-manager-abc123.md | Acme | AML Manager | Chicago, IL | trust: 50 invalid_url',
    '- [ ] ftp://bad.example/x | Bad | Row | Nowhere',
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
  assert.match(tsv, /\thttps:\/\/example\.com\/job\/1\t/);
  assert.match(tsv, /\tlocal:jds\/acme-aml-manager-abc123\.md\t/);
  assert.doesNotMatch(tsv, /ftp:/);
  pass('http and local:jds rows seeded, other schemes ignored');
} catch (error) {
  fail(error.message);
  process.exitCode = 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
