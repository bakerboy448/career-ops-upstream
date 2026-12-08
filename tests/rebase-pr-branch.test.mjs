import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { eligiblePr, relevantTests, rebasePrBranch, defaultIo } = await import(new URL('../.github/scripts/rebase-pr-branch.mjs', import.meta.url).href);

const root = mkdtempSync(join(tmpdir(), 'rebase-pr-'));
const genv = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
const run = (cwd, ...args) => execFileSync('git', args, { cwd, env: genv, encoding: 'utf8' }).trim();
const commit = (dir, subject, files) => {
  for (const [f, t] of Object.entries(files)) {
    mkdirSync(join(dir, f, '..'), { recursive: true });
    writeFileSync(join(dir, f), t);
  }
  run(dir, 'add', '-A');
  run(dir, 'commit', '-q', '-m', subject);
  return run(dir, 'rev-parse', 'HEAD');
};

const ok = { login: 'bakerboy448', state: 'OPEN', headRepo: 'bakerboy448/career-ops-upstream', headRef: 'feat/x', headSha: 'abc' };

test('only an open PR from bakerboy448 on the pubfork is eligible', () => {
  assert.equal(eligiblePr(ok), null);
  assert.match(eligiblePr({ ...ok, login: 'someone' }), /not authored by bakerboy448/);
  assert.match(eligiblePr({ ...ok, headRepo: 'someone/career-ops' }), /not on bakerboy448\/career-ops-upstream/);
  assert.match(eligiblePr({ ...ok, state: 'CLOSED' }), /not open/);
  assert.match(eligiblePr({ ...ok, headRepo: null }), /not on bakerboy448\/career-ops-upstream/);
});

test('relevant suites are the changed tests and tests that name a changed source file', () => {
  const tests = {
    'tests/a-liveness.test.mjs': 'nothing',
    'tests/b.test.mjs': "import '../check-liveness.mjs'",
    'tests/c.test.mjs': 'unrelated',
    'web/tests/lib/scheduled-pipeline.test.mjs': 'x',
    'web/tests/lib/other.test.mjs': "from '../../src/lib/scheduled-pipeline.mjs'",
  };
  const picked = relevantTests(
    ['check-liveness.mjs', 'tests/c.test.mjs', 'web/src/lib/scheduled-pipeline.mjs', 'README.md'],
    Object.keys(tests), (f) => tests[f],
  );
  assert.deepEqual(picked, ['tests/b.test.mjs', 'tests/c.test.mjs', 'web/tests/lib/other.test.mjs', 'web/tests/lib/scheduled-pipeline.test.mjs']);
});

// A pubfork branch on an old base, and an upstream that moved the same line.
function fixture(name) {
  const dir = join(root, name);
  const pub = join(root, `${name}-pub.git`);
  execFileSync('git', ['init', '-q', '-b', 'main', dir], { env: genv });
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', pub], { env: genv });
  run(dir, 'config', 'user.name', 'Test');
  run(dir, 'config', 'user.email', 'nobody');
  const base = commit(dir, 'base', { 'a.txt': 'one\ntwo\nthree\n', 'b.txt': 'b\n' });
  run(dir, 'checkout', '-q', '-b', 'feat/x');
  const prHead = commit(dir, 'feat: x', { 'a.txt': 'one\ntwo-pr\nthree\n', 'tests/x.test.mjs': 'x\n' });
  run(dir, 'push', '-q', pub, 'feat/x');
  run(dir, 'checkout', '-q', 'main');
  const upstream = commit(dir, 'upstream edits line two', { 'a.txt': 'one\nTWO-UP\nthree\n' });
  run(dir, 'checkout', '-q', '--detach', upstream);
  return { dir, pub, base, prHead, upstream };
}

const goodResolver = `node -e "const fs=require('fs');for(const f of process.env.CONFLICT_FILES.split(' '))fs.writeFileSync(f,'one\\\\nTWO-UP-pr\\\\nthree\\\\n')"`;

function deps(fx, over = {}) {
  const calls = { push: [], tests: [], awaited: [] };
  const io = {
    prInfo: () => ({ ...ok, headSha: fx.prHead }),
    canPush: () => true,
    pubforkUrl: fx.pub,
    runTests: (dir, tests) => { calls.tests.push(tests); return { ok: true }; },
    push: ({ url, ref, old, sha }) => {
      calls.push.push({ ref, old, sha });
      execFileSync('git', ['push', '-q', `--force-with-lease=refs/heads/${ref}:${old}`, url, `${sha}:refs/heads/${ref}`], { cwd: fx.dir, env: genv });
      return { ok: true };
    },
    awaitPrHead: (n, sha) => { calls.awaited.push([n, sha]); return true; },
    ...over,
  };
  return { io, calls };
}

const remoteHead = (fx) => run(fx.dir, 'ls-remote', fx.pub, 'refs/heads/feat/x').split('\t')[0];
const inside = (fx, fn) => {
  const cwd = process.cwd();
  process.chdir(fx.dir);
  try { return fn(); } finally { process.chdir(cwd); }
};

test('a stale PR branch is rebased with the resolver, tested, and pushed with a lease on its old head', () => {
  const fx = fixture('ok');
  inside(fx, () => {
    const { io, calls } = deps(fx);
    const out = rebasePrBranch({ n: 7, upstream: fx.upstream, resolver: goodResolver, io, log: () => {} });
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(process.cwd(), fx.dir);
    assert.equal(calls.push.length, 1);
    assert.equal(calls.push[0].old, fx.prHead);
    assert.equal(remoteHead(fx), out.sha);
    assert.notEqual(out.sha, fx.prHead);
    assert.equal(run(fx.dir, 'merge-base', out.sha, fx.upstream), fx.upstream);
    assert.equal(run(fx.dir, 'show', `${out.sha}:a.txt`), 'one\nTWO-UP-pr\nthree');
    assert.deepEqual(calls.tests, [['tests/x.test.mjs']]);
    assert.deepEqual(calls.awaited, [[7, out.sha]]);
    assert.equal(run(fx.dir, 'worktree', 'list').split('\n').length, 1);
  });
});

for (const [label, over, resolver, reason] of [
  ['the resolver fails', {}, 'exit 3', /resolver exited 3/],
  ['the resolver leaves markers', {}, 'true', /conflict markers left/],
  ['the PR tests fail', { runTests: () => ({ ok: false, error: 'x.test.mjs failed' }) }, goodResolver, /tests failed: x\.test\.mjs failed/],
]) {
  test(`nothing is pushed when ${label}`, () => {
    const fx = fixture(`fail-${label.replaceAll(' ', '-')}`);
    inside(fx, () => {
      const { io, calls } = deps(fx, over);
      const out = rebasePrBranch({ n: 7, upstream: fx.upstream, resolver, io, log: () => {} });
      assert.equal(out.ok, false);
      assert.match(out.reason, reason);
      assert.equal(calls.push.length, 0);
      assert.equal(remoteHead(fx), fx.prHead);
      assert.equal(process.cwd(), fx.dir);
      assert.equal(run(fx.dir, 'worktree', 'list').split('\n').length, 1);
      assert.equal(run(fx.dir, 'status', '--porcelain'), '');
    });
  });
}

for (const [label, over, reason] of [
  ['the author is someone else', { prInfo: () => ({ ...ok, login: 'other' }) }, /not authored by bakerboy448/],
  ['the PR is not open', { prInfo: () => ({ ...ok, state: 'MERGED' }) }, /not open/],
  ['the branch moved since the PR was read', { prInfo: () => ({ ...ok, headSha: 'f'.repeat(40) }) }, /moved/],
  ['no push key is configured', { canPush: () => false }, /no push key/],
]) {
  test(`the resolver is never run when ${label}`, () => {
    const fx = fixture(`skip-${label.replaceAll(' ', '-')}`);
    inside(fx, () => {
      const marker = join(root, `ran-${label.replaceAll(' ', '-')}`);
      const { io, calls } = deps(fx, over);
      const out = rebasePrBranch({ n: 7, upstream: fx.upstream, resolver: `touch ${marker}`, io, log: () => {} });
      assert.equal(out.ok, false);
      assert.match(out.reason, reason);
      assert.equal(existsSync(marker), false);
      assert.equal(calls.push.length, 0);
      assert.equal(remoteHead(fx), fx.prHead);
    });
  });
}

test('a push the remote refuses leaves the PR as it was and is reported', () => {
  const fx = fixture('push-refused');
  inside(fx, () => {
    const { io } = deps(fx, { push: () => ({ ok: false, error: 'stale info' }) });
    const out = rebasePrBranch({ n: 7, upstream: fx.upstream, resolver: goodResolver, io, log: () => {} });
    assert.equal(out.ok, false);
    assert.match(out.reason, /push refused: stale info/);
    assert.equal(remoteHead(fx), fx.prHead);
  });
});

test('the real push needs the key and hosts file, uses a lease, and never leaves the key behind', () => {
  const fx = fixture('real-push');
  const hosts = join(root, 'known-hosts');
  writeFileSync(hosts, '');
  const tmp = mkdtempSync(join(root, 'runner-'));
  const env = { ...genv, RUNNER_TEMP: tmp, PUBFORK_SSH_KEY: 'not-a-real-key', PUBFORK_KNOWN_HOSTS: hosts };
  assert.equal(defaultIo({ ...genv }).canPush(), false);
  assert.equal(defaultIo({ ...genv, PUBFORK_SSH_KEY: 'k' }).canPush(), false);
  const io = defaultIo(env);
  assert.equal(io.canPush(), true);
  inside(fx, () => {
    const sha = run(fx.dir, 'rev-parse', 'HEAD');
    const stale = io.push({ url: fx.pub, ref: 'feat/x', old: fx.base, sha });
    assert.equal(stale.ok, false);
    assert.equal(remoteHead(fx), fx.prHead);
    assert.deepEqual(io.push({ url: fx.pub, ref: 'feat/x', old: fx.prHead, sha }), { ok: true });
    assert.equal(remoteHead(fx), sha);
    assert.deepEqual(readdirSync(tmp), []);
  });
});

test('the workflow keeps the resolver and host-key env out of the test suite', () => {
  const yml = readFileSync(new URL('../.github/workflows/upstream-rebase.yml', import.meta.url), 'utf8');
  const step = yml.split('\n      - ').find((s) => /run: node test-all\.mjs --quick/.test(s));
  assert.ok(step, 'the test-all step exists');
  // GITHUB_ENV exports both to every later step; the suites build their own env from process.env.
  assert.match(step, /^\s+RESOLVER: ''$/m);
  assert.match(step, /^\s+PUBFORK_KNOWN_HOSTS: ''$/m);
});

test.after(() => rmSync(root, { recursive: true, force: true }));
