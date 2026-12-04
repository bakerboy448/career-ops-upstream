import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { refreshPrCommits } = await import(new URL('../.github/scripts/refresh-pr-commits.mjs', import.meta.url).href);
const { gitIo, checkCommit, parseForkTable } = await import(new URL('../.github/scripts/fork-commit-gate.mjs', import.meta.url).href);

const root = mkdtempSync(join(tmpdir(), 'refresh-pr-'));
const home = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
const run = (cwd, ...args) => execFileSync('git', args, { cwd, env: home, encoding: 'utf8' }).trim();
const put = (cwd, file, text) => writeFileSync(join(cwd, file), text);

function repo(name) {
  const dir = join(root, name);
  execFileSync('git', ['init', '-q', '-b', 'main', dir], { env: home });
  run(dir, 'config', 'user.name', 'Test');
  run(dir, 'config', 'user.email', 'nobody');
  return dir;
}
function commit(dir, subject, files) {
  for (const [f, t] of Object.entries(files)) put(dir, f, t);
  run(dir, 'add', '-A');
  run(dir, 'commit', '-q', '-m', subject);
  return run(dir, 'rev-parse', 'HEAD');
}

const table = (rows) => ['| SHA | Subject | Verdict | Expires | Reason | Upstream |', '| --- | --- | --- | --- | --- | --- |',
  ...rows.map(([s, v, up = 'none']) => `| x | ${s} | ${v} |  | r | ${up} |`)].join('\n') + '\n';
const pr = (n) => `[#${n}](https://github.com/o/r/pull/${n}) open`;

// Upstream: a base commit, plus PR heads that carry review fixes the fork has not seen.
const up = repo('upstream');
const base = commit(up, 'base', { 'a.txt': 'one\ntwo\nthree\n', 'b.txt': 'b1\nb2\n', 'e.txt': 'e1\ne2\n', 'g.txt': 'g\n' });
const pull = (n, files) => {
  run(up, 'checkout', '-q', '-b', `pr${n}`, base);
  const sha = commit(up, `pr ${n}`, files);
  run(up, 'update-ref', `refs/pull/${n}/head`, sha);
  run(up, 'checkout', '-q', 'main');
};
pull(7, { 'a.txt': 'ONE\ntwo\nthree\n' });
pull(8, { 'a.txt': 'ONE\ntwo\nthree\n', 'b.txt': 'b1\nB2\n' });
pull(9, { 'e.txt': 'E1\ne2\n' });
pull(10, { 'a.txt': 'ONE\ntwo\nthree\n' });
pull(11, { 'a.txt': 'ONE\ntwo\nTHREE\n' });
pull(12, { 'a.txt': 'uno\ntwo\nthree\n' });

function forkRepo(name, build) {
  const dir = repo(name);
  run(dir, 'fetch', '-q', up, 'main');
  run(dir, 'reset', '-q', '--hard', 'FETCH_HEAD');
  build(dir);
  return dir;
}

const io = () => gitIo(base, { remote: up, merged: () => false });

test('a stale PR commit is replaced, a dropped one removed, and the gate then passes', () => {
  const dir = forkRepo('fork', (d) => {
    commit(d, 'fork: layer', { 'f.txt': 'layer\n' });
    commit(d, 'feat: a', { 'a.txt': 'one\nTWO\nthree\n' });
    commit(d, 'feat: b', { 'b.txt': 'b1\nB2\n' });
    commit(d, 'fix: gone', { 'g.txt': 'gone\n' });
    commit(d, 'docs: rows', {
      'FORK.md': table([
        ['fork: layer', 'FORK-ONLY'],
        ['feat: a', 'UPSTREAM #7', pr(7)],
        ['feat: b', 'UPSTREAM #8 after #7', pr(8)],
        ['fix: gone', 'dropped: superseded upstream'],
      ]),
    });
  });
  const cwd = process.cwd();
  process.chdir(dir);
  try {
    const rows = new Map(parseForkTable(readFileSync(join(dir, 'FORK.md'), 'utf8')).map((r) => [r.subject, r]));
    const gate = () => run(dir, 'rev-list', '--no-merges', '--reverse', `${base}..HEAD`).split('\n').flatMap((sha) => {
      const subject = run(dir, 'log', '-1', '--format=%s', sha);
      if (subject === 'docs: rows') return [];
      return checkCommit({ sha, subject }, rows.get(subject), io());
    });
    assert.match(gate().join('\n'), /feat: a: patch-id .* differs from #7/);

    const result = refreshPrCommits({ base, forkPath: 'FORK.md', io: io(), log: () => {} });
    assert.deepEqual(result.replaced.sort(), [7, 8]);
    assert.deepEqual(result.dropped, ['fix: gone']);

    assert.deepEqual(gate(), []);
    const subjects = run(dir, 'log', '--format=%s', `${base}..HEAD`).split('\n');
    assert.deepEqual(subjects, ['docs: rows', 'feat: b', 'feat: a', 'fork: layer']);
    assert.equal(run(dir, 'show', 'HEAD:a.txt'), 'ONE\ntwo\nthree');

    const again = refreshPrCommits({ base, forkPath: 'FORK.md', io: io(), log: () => {} });
    assert.equal(again.changed, false);
  } finally {
    process.chdir(cwd);
  }
});

test('a PR diff that does not apply fails with the PR number and leaves HEAD alone', () => {
  const dir = forkRepo('fork-conflict', (d) => {
    commit(d, 'fork: edits e.txt', { 'e.txt': 'local\ne2\n' });
    commit(d, 'feat: e', { 'e.txt': 'E1\ne2\n' });
    commit(d, 'docs: rows', { 'FORK.md': table([['fork: edits e.txt', 'FORK-ONLY'], ['feat: e', 'UPSTREAM #9', pr(9)]]) });
  });
  const head = run(dir, 'rev-parse', 'HEAD');
  const cwd = process.cwd();
  process.chdir(dir);
  try {
    assert.throws(() => refreshPrCommits({ base, forkPath: 'FORK.md', io: io(), log: () => {} }), /PR #9/);
    assert.equal(run(dir, 'rev-parse', 'HEAD'), head);
    assert.equal(run(dir, 'status', '--porcelain'), '');
  } finally {
    process.chdir(cwd);
  }
});

test('a stacked PR keeps its own changes to a file it shares with the PR it is after', () => {
  const dir = forkRepo('fork-shared', (d) => {
    commit(d, 'feat: m', { 'a.txt': 'one\nTWO\nthree\n' });
    commit(d, 'feat: n', { 'a.txt': 'one\nTWO\nTHREE\n' });
    commit(d, 'docs: rows', { 'FORK.md': table([['feat: m', 'UPSTREAM #10', pr(10)], ['feat: n', 'UPSTREAM #11 after #10', pr(11)]]) });
  });
  const cwd = process.cwd();
  process.chdir(dir);
  try {
    const result = refreshPrCommits({ base, forkPath: 'FORK.md', io: io(), log: () => {} });
    assert.deepEqual(result.replaced.sort(), [10, 11]);
    assert.equal(run(dir, 'show', 'HEAD~1:a.txt'), 'ONE\ntwo\nTHREE');
    assert.equal(run(dir, 'show', 'HEAD~2:a.txt'), 'ONE\ntwo\nthree');
  } finally {
    process.chdir(cwd);
  }
});

test('a stacked PR whose diff conflicts with the refreshed PR fails naming the file', () => {
  const dir = forkRepo('fork-shared-conflict', (d) => {
    commit(d, 'feat: m', { 'a.txt': 'one\nTWO\nthree\n' });
    commit(d, 'feat: n', { 'a.txt': 'uno\ntwo\nthree\n' });
    commit(d, 'docs: rows', { 'FORK.md': table([['feat: m', 'UPSTREAM #10', pr(10)], ['feat: n', 'UPSTREAM #12 after #10', pr(12)]]) });
  });
  const head = run(dir, 'rev-parse', 'HEAD');
  const cwd = process.cwd();
  process.chdir(dir);
  try {
    assert.throws(() => refreshPrCommits({ base, forkPath: 'FORK.md', io: io(), log: () => {} }), /PR #12.*a\.txt/);
    assert.equal(run(dir, 'rev-parse', 'HEAD'), head);
  } finally {
    process.chdir(cwd);
  }
});

test.after(() => rmSync(root, { recursive: true, force: true }));
