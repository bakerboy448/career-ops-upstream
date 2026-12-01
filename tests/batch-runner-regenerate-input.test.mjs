import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { tmpdir } from 'node:os';
import { ROOT, getBash, rmSync } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

function fixture({ pipeline }) {
  const root = mkdtempSync(join(tmpdir(), 'batch-regen-'));
  const batch = join(root, 'batch');
  const bin = join(root, 'bin');
  mkdirSync(batch); mkdirSync(bin); mkdirSync(join(root, 'lib')); mkdirSync(join(root, 'data'));
  copyFileSync(join(ROOT, 'batch/batch-runner.sh'), join(batch, 'batch-runner.sh'));
  copyFileSync(join(ROOT, 'batch/pipeline-to-batch-input.mjs'), join(batch, 'pipeline-to-batch-input.mjs'));
  copyFileSync(join(ROOT, 'lib/is-main-module.mjs'), join(root, 'lib/is-main-module.mjs'));
  copyFileSync(join(ROOT, 'url-key.mjs'), join(root, 'url-key.mjs'));
  copyFileSync(join(ROOT, 'himalayas-posting.mjs'), join(root, 'himalayas-posting.mjs'));
  copyFileSync(join(ROOT, 'lib/linkedin-url.mjs'), join(root, 'lib/linkedin-url.mjs'));
  copyFileSync(join(ROOT, 'lib/himalayas-url.mjs'), join(root, 'lib/himalayas-url.mjs'));
  copyFileSync(join(ROOT, 'lib/jd-parse.mjs'), join(root, 'lib/jd-parse.mjs'));
  writeFileSync(join(batch, 'batch-prompt.md'), 'Test prompt');
  writeFileSync(join(batch, 'batch-input.tsv'), 'id\turl\tsource\tnotes\n1\thttps://example.com/stale\tscan-auto\t\n2\thttps://example.com/keep\tscan-auto\t\n');
  if (pipeline) writeFileSync(join(root, 'data', 'pipeline.md'), pipeline);
  // A model call must never happen; a stub that fails loudly proves it.
  writeFileSync(join(bin, 'claude'), '#!/usr/bin/env bash\necho unexpected-worker >&2\nexit 99\n', { mode: 0o755 });
  return { root, run: args => spawnSync(getBash(), [join(batch, 'batch-runner.sh'), ...args], {
    encoding: 'utf8', timeout: 20000, cwd: root,
    env: { ...process.env, CAREER_OPS_DATA_DIR: root, PATH: bin + delimiter + process.env.PATH },
  }) };
}

test('dry run previews batch-input.tsv rebuilt from pipeline.md Pending without writing the file', () => {
  const f = fixture({ pipeline: '## Pending\n\n- [ ] https://example.com/keep | Acme | Role\n- [ ] https://example.com/new | Beta | Role\n\n## Processed\n' });
  try {
    const before = readFileSync(join(f.root, 'batch/batch-input.tsv'), 'utf8');
    const r = f.run(['--dry-run', '--model', 'test-model']);
    assert.equal(r.status, 0, describeSpawn(r));
    assert.match(r.stdout, /Would process 2 offers/);
    assert.match(r.stdout, /#2: https:\/\/example.com\/keep/);
    assert.match(r.stdout, /#3: https:\/\/example.com\/new/);
    assert.doesNotMatch(r.stdout, /example.com\/stale/);
    assert.match(readFileSync(join(f.root, 'batch/batch-input.tsv'), 'utf8'), /stale/);
    assert.equal(readFileSync(join(f.root, 'batch/batch-input.tsv'), 'utf8'), before);
    assert.doesNotMatch(r.stdout + r.stderr, /unexpected-worker/);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('runner fails closed when the regenerate step errors', () => {
  const f = fixture({ pipeline: null });
  try {
    const r = f.run(['--dry-run', '--model', 'test-model']);
    assert.equal(r.status, 1, describeSpawn(r));
    assert.match(r.stderr, /could not regenerate/);
    assert.doesNotMatch(r.stdout, /Would process/);
    assert.match(readFileSync(join(f.root, 'batch/batch-input.tsv'), 'utf8'), /stale/);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});


test('new batch ids exceed completed state ids in the data root', () => {
  const f = fixture({ pipeline: '## Pending\n\n- [ ] https://example.com/new | Acme | Role\n' });
  try {
    writeFileSync(join(f.root, 'batch/batch-state.tsv'), 'id\turl\tstatus\n596\thttps://example.com/previous\tcompleted\n548\thttps://example.com/older\tcompleted\n');
    const r = f.run(['--dry-run', '--model', 'test-model']);
    assert.equal(r.status, 0, describeSpawn(r));
    assert.doesNotMatch(readFileSync(join(f.root, 'batch/batch-input.tsv'), 'utf8'), /597/);
    assert.match(r.stdout, /#597: https:\/\/example.com\/new/);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('the preview file is removed after a dry run', () => {
  const f = fixture({ pipeline: '## Pending\n\n- [ ] https://example.com/new | Acme | Role\n' });
  try {
    const tmp = join(f.root, 'tmp'); mkdirSync(tmp);
    const r = spawnSync(getBash(), [join(f.root, 'batch/batch-runner.sh'), '--dry-run', '--model', 'test-model'], {
      encoding: 'utf8', timeout: 20000, cwd: f.root,
      env: { ...process.env, CAREER_OPS_DATA_DIR: f.root, TMPDIR: tmp, PATH: join(f.root, 'bin') + delimiter + process.env.PATH },
    });
    assert.equal(r.status, 0, describeSpawn(r));
    assert.deepEqual(readdirSync(tmp), []);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});
