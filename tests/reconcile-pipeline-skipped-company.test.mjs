import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const SCRIPT = join(dirname(dirname(fileURLToPath(import.meta.url))), 'reconcile-pipeline.mjs');
const EXPIRED = 'https://ghr.wd1.myworkdayjobs.com/en-US/Careers/job/McLean-VA/AML-Analyst_R1';
const THIN = 'https://jobs.example.test/thin';
const KEPT = 'https://jobs.example.test/kept';

function run(t, { portals } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-reconcile-skip-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['data', 'batch', 'reports']) mkdirSync(join(root, dir));
  const pipeline = join(root, 'data', 'pipeline.md');
  writeFileSync(pipeline, `# Pipeline\n\n## Pending\n\n- [ ] ${EXPIRED} | ghr | AML Analyst\n- [ ] ${THIN} | Thin Co | Engineer\n- [ ] ${KEPT} | Kept Co | Analyst\n\n## Processed\n\n`);
  const state = join(root, 'batch', 'batch-state.tsv');
  writeFileSync(state, [
    'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries',
    `1\t${EXPIRED}\tskipped\t2026-11-16\t2026-11-16\t-\t-\texpired posting (liveness pre-check, zero-token): 404\t0`,
    `2\t${THIN}\tskipped\t2026-11-16\t2026-11-16\t-\t-\tthin page\t0`,
    '',
  ].join('\n'));
  if (portals) writeFileSync(join(root, 'portals.yml'), portals);
  const result = spawnSync(process.execPath, [SCRIPT, '--pipeline', pipeline, '--state', state], {
    cwd: root,
    env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: root, CAREER_OPS_TRACKER: '' },
    encoding: 'utf8',
    timeout: 15_000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, describeSpawn(result, '\n'));
  return readFileSync(pipeline, 'utf8');
}

test('skipped rows with no report are checked off; unprocessed rows stay pending', (t) => {
  const out = run(t);
  assert.match(out, new RegExp(`- \\[x\\] SKIP \\| ${EXPIRED.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\|`));
  assert.match(out, /- \[x\] SKIP \| https:\/\/jobs\.example\.test\/thin \|/);
  assert.match(out, /- \[ \] https:\/\/jobs\.example\.test\/kept \| Kept Co \| Analyst/);
  assert.doesNotMatch(out, /- \[ \] .*ghr\.wd1/);
});

test('a Workday tenant slug is replaced by the portals.yml company name', (t) => {
  const out = run(t, {
    portals: 'tracked_companies:\n  - name: Capital One\n    careers_url: https://ghr.wd1.myworkdayjobs.com/en-US/Careers\n',
  });
  assert.match(out, /\| Capital One \| AML Analyst \|/);
  assert.doesNotMatch(out, /\| ghr \|/);
});

test('without a portals.yml match the pipeline company is kept', (t) => {
  assert.match(run(t), /\| ghr \| AML Analyst \|/);
});
