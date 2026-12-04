#!/usr/bin/env node
// Fork commit gate: every commit this fork carries over upstream needs a
// FORK.md row, and the row must still be true.
//
//   UPSTREAM #N            names exactly one PR; the commit's patch-id equals
//                          upstream refs/pull/N/head squashed against its merge
//                          base; the PR is not merged yet (merged = drop it).
//   UPSTREAM #N after #M   the same, leaving out files PR #M also changes (the
//                          second commit of a conflicting pair is resolved on
//                          top of the first, so those files cannot match).
//   TEMP-PROPOSE, TEMP-UPSTREAM  carry an Expires date (YYYY-MM-DD) that has
//                          not passed.
//   FORK-ONLY              needs a reason.
//   Every row except FORK-ONLY links a /pull/ URL (a draft PR counts), or quotes
//   a maintainer hold comment URL (a github.com ...#issuecomment-N link on a row
//   that says "hold"). An issue link alone fails.
//
// Rows match commits by subject, so no two commits may share one. A row with no
// commit is fine: the upstream rebase drops a merged commit and leaves its row.
//
// Usage: node .github/scripts/fork-commit-gate.mjs <upstream-base-sha> [FORK.md]
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isMainModule } from '../../lib/is-main-module.mjs';

export const UPSTREAM_REPO = 'career-ops-hq/career-ops';
const VERDICT_RE = /^(UPSTREAM|TEMP-PROPOSE|TEMP-UPSTREAM|FORK-ONLY)\b/;

/** FORK.md table rows as objects keyed by lower-cased header. */
export function parseForkTable(text) {
  const lines = text.split('\n').filter((l) => l.startsWith('|'));
  if (lines.length < 2) return [];
  const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  const head = cells(lines[0]).map((h) => h.toLowerCase());
  return lines.slice(2).map((l) => Object.fromEntries(cells(l).map((c, i) => [head[i], c])));
}

/** True when the cell cites a maintainer hold comment: an issue or PR comment URL plus the word hold. */
export function holdLink(cell) {
  const text = String(cell || '');
  return /github\.com\/[^\s)]+#(?:issuecomment|discussion_r|pullrequestreview)-?\d+/.test(text) && /\bhold\b/i.test(text);
}

/** The PR numbers an Upstream cell links to. */
export function prLinks(cell) {
  return [...String(cell || '').matchAll(/\/pull\/(\d+)/g)].map((m) => Number(m[1]));
}

/**
 * Problems for one commit and its row. `io` supplies the git and GitHub reads,
 * so tests can run without a network.
 * @param {{sha:string, subject:string}} commit
 * @param {object|undefined} row
 * @param {{today:string, commitPatchId:Function, prPatchId:Function, prFiles:Function, prMerged:Function, interdiff?:Function}} io
 */
export function checkCommit(commit, row, io) {
  if (!row) return [`no FORK.md row for: ${commit.subject}`];
  const verdict = String(row.verdict || '');
  const kind = VERDICT_RE.exec(verdict)?.[1];
  const errors = [];
  if (!kind) return [`${commit.subject}: unknown verdict "${verdict}"`];
  if (kind !== 'FORK-ONLY' && !prLinks(row.upstream).length && !holdLink(`${row.upstream} ${row.reason}`)) {
    errors.push(`${commit.subject}: ${kind} row has no /pull/ link and no maintainer hold comment URL; open a draft PR linked to its issue`);
  }
  if (kind === 'UPSTREAM') {
    const m = /^UPSTREAM #(\d+)(?: after #(\d+))?$/.exec(verdict);
    if (!m) return [`${commit.subject}: verdict must read "UPSTREAM #N" or "UPSTREAM #N after #M"`];
    const n = Number(m[1]);
    const after = m[2] ? Number(m[2]) : null;
    const links = prLinks(row.upstream);
    if (links.length !== 1 || links[0] !== n) {
      errors.push(`${commit.subject}: an UPSTREAM #${n} row must link exactly one PR, #${n} (links: ${links.join(', ') || 'none'})`);
    }
    if (io.prMerged(n)) errors.push(`${commit.subject}: #${n} is merged upstream; drop this commit`);
    const exclude = after ? io.prFiles(after) : [];
    const ours = io.commitPatchId(commit.sha, exclude);
    const theirs = io.prPatchId(n, exclude);
    if (ours !== theirs) {
      errors.push(`${commit.subject}: patch-id ${ours} differs from #${n} squashed (${theirs})`);
      if (io.interdiff) errors.push(io.interdiff(commit.sha, n, exclude));
    }
  } else if (kind === 'TEMP-PROPOSE' || kind === 'TEMP-UPSTREAM') {
    const expires = String(row.expires || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(expires)) errors.push(`${commit.subject}: ${kind} needs an Expires date (YYYY-MM-DD)`);
    else if (expires < io.today) errors.push(`${commit.subject}: ${kind} row expired ${expires}; re-review it`);
  } else if (!String(row.reason || '').trim()) {
    errors.push(`${commit.subject}: FORK-ONLY needs a reason`);
  }
  return errors;
}

/** One problem per subject that more than one commit carries. */
export function duplicateSubjects(commits) {
  const shas = new Map();
  for (const { sha, subject } of commits) shas.set(subject, [...(shas.get(subject) || []), sha]);
  return [...shas].filter(([, s]) => s.length > 1)
    .map(([subject, s]) => `duplicate commit subject (${s.map((x) => x.slice(0, 8)).join(', ')}): ${subject}`);
}

function sh(cmd, args, input) {
  return execFileSync(cmd, args, { encoding: 'utf8', input, maxBuffer: 256 * 1024 * 1024 });
}

const patchId = (diff) => (sh('git', ['patch-id', '--stable'], diff).split(' ')[0] || '(empty)');
const pathspec = (exclude) => ['--', '.', ...exclude.map((f) => `:(exclude,literal)${f}`)];

export function gitIo(base, { remote = `https://github.com/${UPSTREAM_REPO}.git`, merged } = {}) {
  const fetched = new Set();
  const prRef = (n) => {
    const ref = `refs/fork-gate/pr/${n}`;
    if (!fetched.has(n)) {
      sh('git', ['fetch', '--no-tags', '--quiet', remote, `+refs/pull/${n}/head:${ref}`]);
      fetched.add(n);
    }
    return ref;
  };
  const squashed = (rev, exclude) => {
    const mb = sh('git', ['merge-base', rev, base]).trim();
    return sh('git', ['diff', mb, rev, ...pathspec(exclude)]);
  };
  const prDiff = (n, exclude) => squashed(prRef(n), exclude);
  const commitDiff = (sha, exclude) => sh('git', ['diff', `${sha}^`, sha, ...pathspec(exclude)]);
  return {
    today: new Date().toISOString().slice(0, 10),
    commitPatchId: (sha, exclude) => patchId(commitDiff(sha, exclude)),
    prPatchId: (n, exclude) => patchId(prDiff(n, exclude)),
    // The PR head, then each earlier head below a merge commit at its tip.
    prPatchIds: (n) => {
      const ids = [];
      for (let rev = prRef(n); ;) {
        ids.push(patchId(squashed(rev, [])));
        const [, first, second] = sh('git', ['rev-list', '--parents', '-1', rev]).trim().split(' ');
        if (!second) return ids;
        rev = first;
      }
    },
    prFiles: (n) => {
      const ref = prRef(n);
      const mb = sh('git', ['merge-base', ref, base]).trim();
      return sh('git', ['diff', '--name-only', mb, ref]).split('\n').filter(Boolean);
    },
    prDiff,
    prMerged: merged || ((n) => sh('gh', ['api', `repos/${UPSTREAM_REPO}/pulls/${n}`, '--jq', '.merged']).trim() === 'true'),
    interdiff: (sha, n, exclude) => {
      const a = commitDiff(sha, exclude).split('\n');
      const b = prDiff(n, exclude).split('\n');
      const onlyOurs = a.filter((l) => /^[+-][^+-]/.test(l) && !b.includes(l));
      const onlyTheirs = b.filter((l) => /^[+-][^+-]/.test(l) && !a.includes(l));
      return [`  lines only in the commit (${onlyOurs.length}):`, ...onlyOurs.slice(0, 40).map((l) => `    ${l}`),
        `  lines only in #${n} (${onlyTheirs.length}):`, ...onlyTheirs.slice(0, 40).map((l) => `    ${l}`)].join('\n');
    },
  };
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log('usage: fork-commit-gate.mjs <upstream-base-sha> [FORK.md]');
    process.exit(0);
  }
  const [base, forkPath = 'FORK.md'] = args;
  if (!base) { console.error('usage: fork-commit-gate.mjs <upstream-base-sha> [FORK.md]'); process.exit(2); }
  const rows = parseForkTable(readFileSync(forkPath, 'utf8'));
  const bySubject = new Map(rows.map((r) => [r.subject, r]));
  const io = gitIo(base);
  const shas = sh('git', ['rev-list', '--no-merges', '--reverse', `${base}..HEAD`]).split('\n').filter(Boolean);
  const commits = shas.map((sha) => ({ sha, subject: sh('git', ['log', '-1', '--format=%s', sha]).trim() }));
  let fail = 0;
  for (const e of duplicateSubjects(commits)) {
    console.log(`::error::${e}`);
    fail = 1;
  }
  for (const { sha, subject } of commits) {
    const files = sh('git', ['diff-tree', '--no-commit-id', '--name-only', '-r', sha]).trim();
    if (files === 'FORK.md') continue;
    for (const e of checkCommit({ sha, subject }, bySubject.get(subject), io)) {
      console.log(`::error::${e.split('\n')[0]}`);
      if (e.includes('\n')) console.log(e);
      fail = 1;
    }
  }
  console.log(`commits=${shas.length} rows=${rows.length}`);
  process.exit(fail);
}

if (isMainModule(import.meta.url)) main();
