#!/usr/bin/env node
// Decides whether a fork commit that conflicts in the upstream rebase may be
// skipped: its FORK.md row reads "UPSTREAM #N", PR #N is merged (a closed PR
// never counts), and its patch-id equals #N squashed on the old base. Merges of
// main at the tip of the PR branch are stepped over, because they bring in
// upstream commits newer than the old base.
//
// Prints N and exits 0 to skip; exits 1 to stop the rebase.
//
// Usage: node .github/scripts/skip-merged-commit.mjs <old-tip> <upstream-sha> <commit>
import { execFileSync } from 'node:child_process';
import { isMainModule } from '../../lib/is-main-module.mjs';
import { gitIo, parseForkTable } from './fork-commit-gate.mjs';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }).trim();

export function mergedPrOf(oldTip, upstream, commit) {
  const subject = git('log', '-1', '--format=%s', commit);
  const rows = parseForkTable(git('show', `${oldTip}:FORK.md`)).filter((r) => r.subject === subject);
  const m = rows.length === 1 && /^UPSTREAM #(\d+)(?: after #\d+)?$/.exec(rows[0].verdict);
  if (!m) return null;
  const n = Number(m[1]);
  const io = gitIo(git('merge-base', oldTip, upstream));
  if (!io.prMerged(n)) return null;
  const ours = io.commitPatchId(commit, []);
  return ours !== '(empty)' && io.prPatchIds(n).includes(ours) ? n : null;
}

if (isMainModule(import.meta.url)) {
  const args = process.argv.slice(2);
  const help = args.includes('--help') || args.includes('-h');
  if (help || args.length !== 3) {
    console.log('usage: skip-merged-commit.mjs <old-tip> <upstream-sha> <commit>');
    process.exit(help ? 0 : 2);
  }
  const n = mergedPrOf(...args);
  if (n === null) process.exit(1);
  console.log(n);
}
