import test from 'node:test';
import assert from 'node:assert/strict';

const { checkCommit, duplicateSubjects, holdLink, parseForkTable, prLinks } = await import(new URL('../.github/scripts/fork-commit-gate.mjs', import.meta.url).href);

// Real patch-ids, taken 2026-12-01 with `git patch-id --stable`:
// #8135 squashed against its merge base, the rebuilt commit carrying exactly
// that diff, and abb5a33c, the old fork commit that bundled #8135 with company
// canon and location normalization under an "UPSTREAM #8135" row.
const PR_8135 = 'c6756b122a32896285e4cc65067ed929ffa08273';
const REBUILT_8135 = 'c6756b122a32896285e4cc65067ed929ffa08273';
const ABB5A33C = '9bbe5a1a31dbd9e914e8ca8e674138f47322b175';

const row = {
  subject: 'feat(scan): add --search-queries to run portals.yml search_queries headlessly',
  verdict: 'UPSTREAM #8135',
  upstream: '[#8135](https://github.com/career-ops-hq/career-ops/pull/8135) open',
  reason: 'Pipeline units run scan.mjs --search-queries.',
};

function io(ids, { merged = false } = {}) {
  return {
    today: '2026-12-01',
    commitPatchId: (sha) => ids[sha],
    prPatchId: (n) => ({ 8135: PR_8135 })[n],
    prFiles: () => [],
    prMerged: () => merged,
  };
}

test('pass: the rebuilt #8135 commit matches the PR squashed', () => {
  const errors = checkCommit({ sha: 'rebuilt', subject: row.subject }, row, io({ rebuilt: REBUILT_8135 }));
  assert.deepEqual(errors, []);
});

test('fail: abb5a33c carries more than #8135, so its patch-id differs', () => {
  const errors = checkCommit({ sha: 'abb5a33c', subject: row.subject }, row, io({ abb5a33c: ABB5A33C }));
  assert.equal(errors.length, 1);
  assert.match(errors[0], /patch-id 9bbe5a1a.* differs from #8135 squashed/);
});

test('fail: a merged PR means the commit must be dropped', () => {
  const errors = checkCommit({ sha: 'rebuilt', subject: row.subject }, row, io({ rebuilt: REBUILT_8135 }, { merged: true }));
  assert.match(errors.join('\n'), /#8135 is merged upstream; drop this commit/);
});

test('fail: an UPSTREAM row must link exactly one PR', () => {
  const two = { ...row, upstream: '[#8135](https://github.com/x/y/pull/8135), [#8136](https://github.com/x/y/pull/8136)' };
  const errors = checkCommit({ sha: 'rebuilt', subject: row.subject }, two, io({ rebuilt: REBUILT_8135 }));
  assert.match(errors.join('\n'), /must link exactly one PR/);
  assert.deepEqual(prLinks(two.upstream), [8135, 8136]);
});

test('TEMP rows carry an expiry that has not passed', () => {
  const temp = { subject: 's', verdict: 'TEMP-PROPOSE', upstream: '[#8217](https://github.com/x/y/pull/8217) draft', reason: 'r' };
  const run = (expires) => checkCommit({ sha: 'x', subject: 's' }, { ...temp, expires }, io({}));
  assert.deepEqual(run('2026-12-31'), []);
  assert.match(run('2026-11-30').join(''), /expired 2026-11-30/);
  assert.match(run('').join(''), /needs an Expires date/);
});

test('a commit with no row fails, and the table parses by header', () => {
  assert.match(checkCommit({ sha: 'x', subject: 'nope' }, undefined, io({})).join(''), /no FORK.md row/);
  const rows = parseForkTable('| SHA | Subject | Verdict | Expires | Reason | Upstream |\n| --- | --- | --- | --- | --- | --- |\n| abc1234 | s | FORK-ONLY | | r | none |\n');
  assert.equal(rows[0].verdict, 'FORK-ONLY');
  assert.equal(rows[0].reason, 'r');
});

test('two commits with one subject are rejected, once per subject', () => {
  const c = (sha, subject) => ({ sha, subject });
  assert.deepEqual(duplicateSubjects([c('a1', 'one'), c('b2', 'two')]), []);
  const errors = duplicateSubjects([c('a1', 'one'), c('b2', 'two'), c('c3', 'one'), c('d4', 'one')]);
  assert.deepEqual(errors, ['duplicate commit subject (a1, c3, d4): one']);
});

test('a non-FORK-ONLY row with no /pull/ link fails unless it quotes a maintainer hold comment', () => {
  const temp = { subject: 's', verdict: 'TEMP-PROPOSE', expires: '2026-12-31', reason: 'r' };
  const run = (r) => checkCommit({ sha: 'x', subject: 's' }, { ...temp, ...r }, io({}));
  assert.match(run({ upstream: '[#7739](https://github.com/x/y/issues/7739) open' }).join(''), /no \/pull\/ link and no maintainer hold comment URL/);
  assert.match(run({ upstream: 'none' }).join(''), /no \/pull\/ link/);
  assert.deepEqual(run({ upstream: '[#8217](https://github.com/x/y/pull/8217) draft' }), []);
  assert.deepEqual(run({ upstream: '[#7914](https://github.com/x/y/issues/7914) open; maintainer hold: [comment](https://github.com/x/y/issues/7914#issuecomment-123)' }), []);
  assert.match(run({ upstream: '[#7914](https://github.com/x/y/issues/7914#issuecomment-123) open' }).join(''), /no \/pull\/ link/);
  const fo = { subject: 's', verdict: 'FORK-ONLY', upstream: 'none', reason: 'private' };
  assert.deepEqual(checkCommit({ sha: 'x', subject: 's' }, fo, io({})), []);
  assert.equal(holdLink('hold https://github.com/x/y/issues/1#issuecomment-9'), true);
});
