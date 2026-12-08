import test from 'node:test';
import assert from 'node:assert/strict';

const { checkCommit, duplicateSubjects, layerErrors, parseForkTable, prLinks, whyErrors } = await import(new URL('../.github/scripts/fork-commit-gate.mjs', import.meta.url).href);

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
  const temp = { subject: 's', verdict: 'TEMP-PROPOSE', upstream: '#8113', reason: 'r' };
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

const LAYER = 'chore(fork): fork layer: FORK.md, fork CI, rebase tooling, runner budgets, and fork-only fixes';

test('layerErrors: a feature commit then a fork-only commit with its row is clean', () => {
  const errors = layerErrors([
    { sha: 'a', subject: 'feat: x', files: ['x.mjs'] },
    { sha: 'b', subject: 'ci(fork): fork CI', files: ['FORK.md', '.github/workflows/fork-ci.yml'] },
    { sha: 'c', subject: 'fix(fork): y', files: ['y.mjs', 'FORK.md'] },
  ]);
  assert.deepEqual(errors, []);
});

test('layerErrors: a FORK.md-only commit is rejected', () => {
  const errors = layerErrors([
    { sha: 'a', subject: 'feat: x', files: ['x.mjs'] },
    { sha: 'b', subject: 'chore(fork): FORK.md rows', files: ['FORK.md'] },
  ]);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /FORK\.md-only commit; put the row in the commit it describes/);
});

test('layerErrors: the old single fork-layer subject is rejected wherever it sits', () => {
  for (const order of [[LAYER, 'feat: y'], ['feat: y', LAYER]]) {
    const errors = layerErrors(order.map((subject, i) => ({ sha: String(i), subject, files: ['a.mjs', 'b.mjs'] })));
    assert.equal(errors.length, 1);
    assert.match(errors[0], /single fork layer is retired/);
  }
});

const WHY_TABLE = (why) => `| SHA | Subject | Verdict | Expires | Reason | Upstream | Why |
| --- | --- | --- | --- | --- | --- | --- |
| - | feat: a | FORK-ONLY | | r | | Ask: "add a" (2026-12-17, t16 history.jsonl) |
| - | feat: b | FORK-ONLY | | r | | ${why} |
`;

test('whyErrors: a row with no Ask, Defect, or Needs line fails', () => {
  for (const why of ['', 'because it helps', 'asked: "x"']) {
    const errors = whyErrors(parseForkTable(WHY_TABLE(why)));
    assert.equal(errors.length, 1, `why=${JSON.stringify(why)}`);
    assert.match(errors[0], /feat: b: the Why cell needs an Ask:, Defect:, or Needs: line/);
  }
  const noColumn = parseForkTable('| SHA | Subject | Verdict | Expires | Reason | Upstream |\n| --- | --- | --- | --- | --- | --- |\n| - | s | FORK-ONLY | | r | |\n');
  assert.match(whyErrors(noColumn).join(''), /s: the Why cell needs/);
});

test('whyErrors: Ask, Defect, and Needs rows pass; Needs must name a row that has an Ask or Defect', () => {
  assert.deepEqual(whyErrors(parseForkTable(WHY_TABLE('Defect: Fork CI run 49157274676 failed at 4881 ms'))), []);
  assert.deepEqual(whyErrors(parseForkTable(WHY_TABLE('Ask: AJ kept 2026-12-17 (toolu_01K5YLhYdtrGvTiSrkLmMi1S)'))), []);
  assert.deepEqual(whyErrors(parseForkTable(WHY_TABLE('Needs: row 1'))), []);
  assert.match(whyErrors(parseForkTable(WHY_TABLE('Needs: row 9'))).join(''), /feat: b: Needs: row 9 names no row/);
  assert.match(whyErrors(parseForkTable(WHY_TABLE('Needs: row 2'))).join(''), /feat: b: Needs: row 2 names a row with no Ask or Defect/);
});
