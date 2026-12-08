import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, chmodSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Runs the real rebase step from upstream-rebase.yml against scratch repos,
// with `gh` stubbed and the upstream URL redirected to a local repo.
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const yml = readFileSync(join(ROOT, '.github/workflows/upstream-rebase.yml'), 'utf8').replace(/\r\n/g, '\n');
const step = /- name: Rebase the fork stack onto upstream\n[\s\S]*?\n {8}run: \|\n((?: {10}.*\n|\n)+)/.exec(yml)[1].replace(/^ {10}/gm, '');
const skip = process.platform === 'win32' && 'the step runs on Linux runners only';
const UPSTREAM_URL = 'https://github.com/career-ops-hq/career-ops.git';
const TITLE = 'feat: a';

const root = mkdtempSync(join(tmpdir(), 'skip-merged-'));
test.after(() => rmSync(root, { recursive: true, force: true }));

let seq = 0;
/** Runs one scenario and returns the step's result and the fork repo. */
function scenario({ prState = 'merged', forkText = 'ONE\n', row = 'UPSTREAM #7', mainMerge = false, reviewFix = false }) {
  const dir = join(root, `s${seq++}`);
  const bin = join(dir, 'bin');
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(dir, 'tmp'));
  const merged = prState === 'merged';
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\n${prState === 'error' ? 'exit 1' : `case "$*" in *pulls/7*.merged*) echo ${merged};; *) exit 1;; esac`}\n`);
  chmodSync(join(bin, 'gh'), 0o755);
  const up = join(dir, 'up');
  const fork = join(dir, 'fork');
  const env = {
    ...process.env,
    PATH: `${bin}${delimiter}${process.env.PATH}`,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `url.${up}.insteadOf`,
    GIT_CONFIG_VALUE_0: UPSTREAM_URL,
  };
  const g = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim();
  const init = (d) => {
    execFileSync('git', ['init', '-q', '-b', 'main', d], { env });
    g(d, 'config', 'user.name', 'Test');
    g(d, 'config', 'user.email', 'nobody');
  };
  const commit = (d, subject, files) => {
    for (const [f, t] of Object.entries(files)) writeFileSync(join(d, f), t);
    g(d, 'add', '-A');
    g(d, 'commit', '-q', '-m', subject);
    return g(d, 'rev-parse', 'HEAD');
  };

  init(up);
  const base = commit(up, 'base', { 'a.txt': 'one\n', 'c.txt': 'c\n' });
  g(up, 'checkout', '-q', '-b', 'pr7');
  commit(up, 'pr 7', { 'a.txt': 'ONE\n' });
  if (reviewFix) commit(up, 'review fix', { 'a.txt': 'ONE fixed\n' });
  g(up, 'checkout', '-q', 'main');
  commit(up, 'other', { 'c.txt': 'C\n' });
  if (mainMerge) {
    g(up, 'checkout', '-q', 'pr7');
    g(up, 'merge', '-q', '--no-edit', 'main');
    g(up, 'checkout', '-q', 'main');
  }
  g(up, 'update-ref', 'refs/pull/7/head', 'pr7');
  commit(up, `${TITLE} (#7)`, { 'a.txt': 'ONE and later work\n' });
  const upstream = g(up, 'rev-parse', 'HEAD');

  init(fork);
  g(fork, 'fetch', '-q', up, 'main');
  g(fork, 'reset', '-q', '--hard', base);
  mkdirSync(join(fork, 'lib'));
  cpSync(join(ROOT, '.github/scripts'), join(fork, '.github/scripts'), { recursive: true });
  cpSync(join(ROOT, 'lib/is-main-module.mjs'), join(fork, 'lib/is-main-module.mjs'));
  commit(fork, 'chore(fork): layer', {
    'FORK.md': '| SHA | Subject | Verdict | Expires | Reason | Upstream | Why |\n| --- | --- | --- | --- | --- | --- | --- |\n'
      + '| - | chore(fork): layer | FORK-ONLY |  | r | none | Defect: fixture |\n'
      + `| - | ${TITLE} | ${row} |  | r | [#7](https://github.com/o/r/pull/7) open | Defect: fixture |\n`,
  });
  commit(fork, TITLE, { 'a.txt': forkText });
  const old = g(fork, 'rev-parse', 'HEAD');
  g(fork, 'fetch', '-q', up, 'main');
  const r = spawnSync('bash', ['-e', '-c', step], {
    cwd: fork, encoding: 'utf8', env: { ...env, UPSTREAM: upstream, OLD: old, RUNNER_TEMP: join(dir, 'tmp') },
  });
  return {
    status: r.status,
    out: r.stdout + r.stderr,
    old,
    head: () => g(fork, 'rev-parse', 'HEAD'),
    subjects: () => g(fork, 'log', '--format=%s', `${upstream}..HEAD`).split('\n'),
    gate: () => spawnSync(process.execPath, ['.github/scripts/fork-commit-gate.mjs', upstream], { cwd: fork, encoding: 'utf8', env }),
  };
}

function stops(s) {
  assert.equal(s.status, 1, s.out);
  assert.match(s.out, /::error::rebase onto upstream .* stopped at .* "feat: a" in: a\.txt: no resolver configured/);
  assert.equal(s.head(), s.old);
}

test('a conflicting commit that equals its merged PR is skipped, and the gate accepts its leftover row', { skip }, () => {
  const s = scenario({});
  assert.equal(s.status, 0, s.out);
  assert.match(s.out, /skipping commit merged upstream as #7: feat: a/);
  assert.deepEqual(s.subjects(), ['chore(fork): layer']);
  const gate = s.gate();
  assert.equal(gate.status, 0, gate.stdout + gate.stderr);
  assert.match(gate.stdout, /commits=1 rows=2/);
});

test('a merged PR whose branch took a merge of main still matches', { skip }, () => {
  const s = scenario({ mainMerge: true });
  assert.equal(s.status, 0, s.out);
  assert.deepEqual(s.subjects(), ['chore(fork): layer']);
});

test('a closed, unmerged PR stops the job', { skip }, () => stops(scenario({ prState: 'closed' })));
test('a failed PR state read stops the job', { skip }, () => stops(scenario({ prState: 'error' })));
test('a commit that differs from the merged PR stops the job', { skip }, () => stops(scenario({ forkText: 'ONE plus fork work\n' })));
test('a merged PR with a review fix the commit lacks stops the job', { skip }, () => stops(scenario({ reviewFix: true })));
test('a review fix under a merge of main stops the job', { skip }, () => stops(scenario({ reviewFix: true, mainMerge: true })));
test('a commit whose row is not UPSTREAM #N stops the job', { skip }, () => stops(scenario({ row: 'TEMP-PROPOSE' })));

test('a row marked dropped: is still skipped', { skip }, () => {
  const s = scenario({ row: 'dropped: superseded', forkText: 'other\n', prState: 'closed' });
  assert.equal(s.status, 0, s.out);
  assert.match(s.out, /skipping dropped commit: feat: a/);
});

test('the upstream workflows fetch the canonical repo', () => {
  for (const f of ['upstream-rebase.yml', 'upstream-drift.yml']) {
    const text = readFileSync(join(ROOT, '.github/workflows', f), 'utf8');
    assert.ok(text.includes(UPSTREAM_URL), f);
    assert.ok(!text.includes('santifer/career-ops'), f);
  }
});
