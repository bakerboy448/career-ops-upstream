import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../.github/scripts/rebase-fork-stack.mjs', import.meta.url));
const { rebaseForkStack, conflictPrompt } = await import(new URL('../.github/scripts/rebase-fork-stack.mjs', import.meta.url).href);

const root = mkdtempSync(join(tmpdir(), 'rebase-stack-'));
const genv = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
const run = (cwd, ...args) => execFileSync('git', args, { cwd, env: genv, encoding: 'utf8' }).trim();
const commit = (dir, subject, files) => {
  for (const [f, t] of Object.entries(files)) writeFileSync(join(dir, f), t);
  run(dir, 'add', '-A');
  run(dir, 'commit', '-q', '-m', subject);
  return run(dir, 'rev-parse', 'HEAD');
};

// A fork whose one feature commit edits line two of a.txt, while upstream moved
// the same line. FORK.md carries the row the resolver prompt quotes.
function fixture(name) {
  const dir = join(root, name);
  const remote = join(root, `${name}.git`);
  execFileSync('git', ['init', '-q', '-b', 'main', dir], { env: genv });
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote], { env: genv });
  run(dir, 'config', 'user.name', 'Test');
  run(dir, 'config', 'user.email', 'nobody');
  const base = commit(dir, 'base', { 'a.txt': 'one\ntwo\nthree\n', 'b.txt': 'b\n' });
  run(dir, 'checkout', '-q', '-b', 'up');
  const upstream = commit(dir, 'upstream edits line two', { 'a.txt': 'one\nTWO-UP\nthree\n' });
  run(dir, 'checkout', '-q', 'main');
  commit(dir, 'feat: fork line two', { 'a.txt': 'one\ntwo-fork\nthree\n' });
  const table = '| SHA | Subject | Verdict | Expires | Reason | Upstream |\n| --- | --- | --- | --- | --- | --- |\n| - | feat: fork line two | FORK-ONLY |  | local wording | none |\n';
  const old = commit(dir, 'docs: rows', { 'FORK.md': table });
  run(dir, 'remote', 'add', 'origin', remote);
  run(dir, 'push', '-q', 'origin', 'main');
  return { dir, remote, base, upstream, old };
}

// Stands in for Claude: keeps upstream's line and re-applies the fork's suffix.
const goodResolver = `node -e "const fs=require('fs');for(const f of process.env.CONFLICT_FILES.split(' '))fs.writeFileSync(f,'one\\\\nTWO-UP-fork\\\\nthree\\\\n')"`;
const markerResolver = 'true';
const failResolver = 'exit 3';

function drive(fx, extra) {
  const summary = join(root, `${fx.dir.split('/').pop()}.summary.md`);
  writeFileSync(summary, '');
  const r = spawnSync(process.execPath, [SCRIPT, '--upstream', fx.upstream, '--old', fx.old, ...extra], {
    cwd: fx.dir, env: { ...genv, GITHUB_STEP_SUMMARY: summary }, encoding: 'utf8',
  });
  return { ...r, summary: readFileSync(summary, 'utf8') };
}

test('a conflicting fork commit is resolved by the resolver, verified, and pushed with a lease', () => {
  const fx = fixture('ok');
  const r = drive(fx, ['--resolver', goodResolver, '--verify', 'grep -q TWO-UP-fork a.txt', '--push', 'origin']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const pushed = run(fx.dir, 'rev-parse', 'refs/remotes/origin/main');
  assert.notEqual(run(fx.remote, 'rev-parse', 'main'), fx.old);
  assert.equal(run(fx.remote, 'show', 'main:a.txt'), 'one\nTWO-UP-fork\nthree');
  assert.equal(run(fx.remote, 'log', '-1', '--format=%s', 'main'), 'docs: rows');
  assert.equal(run(fx.remote, 'merge-base', 'main', fx.upstream), fx.upstream);
  assert.ok(pushed);
});

test('a resolution that fails the verify command is not pushed', () => {
  const fx = fixture('verify-fails');
  const r = drive(fx, ['--resolver', goodResolver, '--verify', 'false', '--push', 'origin']);
  assert.equal(r.status, 1);
  assert.equal(run(fx.remote, 'rev-parse', 'main'), fx.old);
  assert.match(r.summary, /failed `false`; nothing was pushed/);
});

test('a resolver that leaves conflict markers fails naming the commit and file, and nothing is pushed', () => {
  const fx = fixture('markers');
  const r = drive(fx, ['--resolver', markerResolver, '--verify', 'true', '--push', 'origin']);
  assert.equal(r.status, 1);
  assert.equal(run(fx.remote, 'rev-parse', 'main'), fx.old);
  assert.match(r.summary, /feat: fork line two/);
  assert.match(r.summary, /`a\.txt`/);
  assert.match(r.summary, /conflict markers left/);
  assert.equal(run(fx.dir, 'status', '--porcelain'), '');
});

test('a resolver that exits non-zero and a missing resolver both fail without pushing', () => {
  for (const [name, extra] of [['exits', ['--resolver', failResolver]], ['none', []]]) {
    const fx = fixture(`res-${name}`);
    const r = drive(fx, [...extra, '--push', 'origin']);
    assert.equal(r.status, 1, name);
    assert.equal(run(fx.remote, 'rev-parse', 'main'), fx.old);
  }
});

test('a resolver that edits a file outside the conflict fails', () => {
  const fx = fixture('stray');
  const stray = `node -e "const fs=require('fs');fs.writeFileSync('a.txt','one\\\\nX\\\\nthree\\\\n');fs.appendFileSync('b.txt','x');fs.writeFileSync('new.txt','y')"`;
  const r = drive(fx, ['--resolver', stray, '--push', 'origin']);
  assert.equal(r.status, 1);
  assert.match(r.summary, /outside the conflict/);
  assert.equal(run(fx.remote, 'rev-parse', 'main'), fx.old);
});

test('a dropped commit is skipped with no resolver call', () => {
  const fx = fixture('dropped');
  const cwd = process.cwd();
  process.chdir(fx.dir);
  try {
  run(fx.dir, 'checkout', '-q', fx.old);
  const out = rebaseForkStack({ upstream: fx.upstream, old: fx.old, resolver: undefined, merged: () => null, env: {}, log: () => {} });
  assert.equal(out.ok, false);
  run(fx.dir, 'checkout', '-q', 'main');
  const table = readFileSync(join(fx.dir, 'FORK.md'), 'utf8').replace('FORK-ONLY |  | local wording', 'dropped: merged upstream |  | local wording');
  const old = commit(fx.dir, 'docs: dropped row', { 'FORK.md': table });
  run(fx.dir, 'checkout', '-q', old);
  const ok = rebaseForkStack({ upstream: fx.upstream, old, resolver: undefined, merged: () => null, env: {}, log: () => {} });
  assert.equal(ok.ok, true);
  assert.equal(ok.resolved.length, 0);
  } finally { process.chdir(cwd); }
});

test('the resolver prompt names the commit, files, and the keep-upstream rule, and forbids git writes', () => {
  const p = conflictPrompt({ subject: 's', files: ['a.txt', 'b.txt'], reason: 'why' });
  assert.match(p, /a\.txt, b\.txt/);
  assert.match(p, /keep upstream's change/);
  assert.match(p, /Do not run git add, git rebase, git commit, or git push/);
});
