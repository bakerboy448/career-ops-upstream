#!/usr/bin/env node
// Rebuilds the fork stack after a rebase so each open "UPSTREAM #N" commit
// carries PR #N's current squashed diff, and removes commits whose FORK.md
// verdict starts with "dropped:". A PR that got review fixes makes its fork
// commit stale (the fork commit gate compares patch-ids); this replaces it.
//
// A commit is replaced when its patch-id differs from the PR squashed, or when
// its row reads "UPSTREAM #N after #M" and #M's commit was replaced. The
// replacement keeps the original subject, author, and date. It is #N's full
// diff applied with a 3-way merge on top of the refreshed #M, so #N's own
// changes to files it shares with #M survive; a conflict fails naming files.
//
// Any failure restores HEAD and exits 1 naming the PR (or commit) at fault.
//
// Usage: node .github/scripts/refresh-pr-commits.mjs <upstream-base-sha> [FORK.md]
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isMainModule } from '../../lib/is-main-module.mjs';
import { gitIo, parseForkTable } from './fork-commit-gate.mjs';

const git = (args, input) => execFileSync('git', args, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 });
const VERDICT_RE = /^UPSTREAM #(\d+)(?: after #(\d+))?$/;

/**
 * @param {{base:string, forkPath?:string, io?:object, log?:Function}} opts
 * @returns {{changed:boolean, replaced:number[], dropped:string[]}}
 */
export function refreshPrCommits({ base, forkPath = 'FORK.md', io = gitIo(base), log = console.log }) {
  const rows = new Map(parseForkTable(readFileSync(forkPath, 'utf8')).map((r) => [r.subject, r]));
  const orig = git(['rev-parse', 'HEAD']).trim();
  const commits = git(['rev-list', '--no-merges', '--reverse', `${base}..HEAD`]).split('\n').filter(Boolean).map((sha) => {
    const subject = git(['log', '-1', '--format=%s', sha]).trim();
    const verdict = String(rows.get(subject)?.verdict || '');
    const m = VERDICT_RE.exec(verdict);
    return { sha, subject, dropped: verdict.startsWith('dropped:'), n: m ? Number(m[1]) : null, after: m?.[2] ? Number(m[2]) : null };
  });

  const stale = new Set();
  for (const c of commits) {
    if (c.n === null || io.prMerged(c.n)) continue;
    const exclude = c.after ? io.prFiles(c.after) : [];
    if (stale.has(c.after) || io.commitPatchId(c.sha, exclude) !== io.prPatchId(c.n, exclude)) stale.add(c.n);
  }
  const dropped = commits.filter((c) => c.dropped);
  if (!stale.size && !dropped.length) {
    log('refresh-pr-commits: nothing to replace or drop');
    return { changed: false, replaced: [], dropped: [] };
  }

  const fail = (msg) => {
    try { git(['cherry-pick', '--abort']); } catch { /* none in progress */ }
    git(['reset', '--hard', '-q']);
    git(['checkout', '-q', '--detach', orig]);
    throw new Error(msg);
  };
  git(['checkout', '-q', '--detach', base]);
  for (const c of commits) {
    if (c.dropped) { log(`dropped: ${c.subject}`); continue; }
    if (c.n !== null && stale.has(c.n)) {
      const diff = io.prDiff(c.n, []);
      try {
        git(['apply', '-3', '--index', '--whitespace=nowarn'], diff);
        git(['commit', '-q', '--no-verify', '-C', c.sha]);
      } catch (e) {
        const files = git(['diff', '--name-only', '--diff-filter=U']).split('\n').filter(Boolean).join(' ');
        fail(`PR #${c.n}: its current diff does not apply at "${c.subject}"${c.after ? ` on top of refreshed #${c.after}` : ''}; conflicts in: ${files || String(e.stderr || e.message).split('\n')[0]}`);
      }
      log(`replaced with #${c.n} current diff: ${c.subject}`);
      continue;
    }
    try {
      git(['cherry-pick', '--allow-empty', '--keep-redundant-commits', c.sha]);
    } catch (e) {
      const files = git(['diff', '--name-only', '--diff-filter=U']).split('\n').filter(Boolean).join(' ');
      fail(`conflict re-applying "${c.subject}" after refreshing ${[...stale].map((n) => `#${n}`).join(', ') || 'none'} (a commit built on a refreshed PR); conflicts in: ${files || String(e.stderr || e.message).split('\n')[0]}`);
    }
  }
  return { changed: true, replaced: [...stale], dropped: dropped.map((c) => c.subject) };
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log('usage: refresh-pr-commits.mjs <upstream-base-sha> [FORK.md]');
    process.exit(0);
  }
  const [base, forkPath] = args;
  if (!base) { console.error('usage: refresh-pr-commits.mjs <upstream-base-sha> [FORK.md]'); process.exit(2); }
  try {
    refreshPrCommits({ base, forkPath });
  } catch (e) {
    console.log(`::error::${e.message}`);
    process.exit(1);
  }
}

if (isMainModule(import.meta.url)) main();
