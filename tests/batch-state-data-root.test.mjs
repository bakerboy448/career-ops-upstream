import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { ROOT, getBash, rmSync } from './helpers.mjs';

// With the runner's work files under a separate data root, the state file it
// writes is <data root>/batch/batch-state.tsv. reserve-report-num.mjs and
// merge-tracker.mjs read the file CAREER_OPS_BATCH_STATE names, and the runner
// named the checkout's copy, which does not exist there: a failed row's report
// number was handed out again to a completed offer.
test('the allocator reads the batch-state.tsv the runner writes, under the data root', () => {
  const root = mkdtempSync(join(tmpdir(), 'batch-state-code-'));
  const dataDir = mkdtempSync(join(tmpdir(), 'batch-state-data-'));
  try {
    const batch = join(root, 'batch');
    mkdirSync(batch);
    mkdirSync(join(dataDir, 'batch'));
    copyFileSync(join(ROOT, 'batch/batch-runner.sh'), join(batch, 'batch-runner.sh'));
    copyFileSync(join(ROOT, 'path-resolver.mjs'), join(root, 'path-resolver.mjs'));
    writeFileSync(join(batch, 'batch-prompt.md'), 'Test prompt');
    writeFileSync(join(dataDir, 'batch', 'batch-input.tsv'), 'id\turl\tsource\tnotes\n1\thttp://localhost/jobs/1\ttest\tfirst\n');
    const envDump = join(root, 'reserve-env');
    writeFileSync(join(root, 'reserve-report-num.mjs'),
      `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(envDump)}, process.env.CAREER_OPS_BATCH_STATE ?? '');\n`
      + 'process.exitCode = 1;\n');
    for (const name of ['merge-tracker.mjs', 'reconcile-pipeline.mjs', 'verify-pipeline.mjs']) {
      writeFileSync(join(root, name), '// stub: the merge steps are not under test\n');
    }
    // The runner exits before the allocator when no claude CLI is on PATH, as on CI hosts.
    const bin = join(root, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'claude'), '#!/usr/bin/env bash\nexit 1\n', { mode: 0o755 });
    const env = { ...process.env, PATH: bin + delimiter + process.env.PATH, CAREER_OPS_ROOT: dataDir, CAREER_OPS_DATA_DIR: dataDir };
    spawnSync(getBash(), [join(batch, 'batch-runner.sh'), '--model', 'test-model'], { encoding: 'utf8', timeout: 60000, env });
    assert.ok(existsSync(envDump), 'the allocator was never reached');
    assert.equal(readFileSync(envDump, 'utf8'), join(dataDir, 'batch', 'batch-state.tsv'));
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  }
});
