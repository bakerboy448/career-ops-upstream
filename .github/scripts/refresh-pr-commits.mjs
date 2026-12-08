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
// A PR whose diff does not apply on the new base is handed to `resolvePr` once:
// with --resolver, rebase-pr-branch.mjs rebases that PR's branch on the base
// (bakerboy448's PRs on the pubfork only), tests it, and pushes it, and the diff
// is then read again. When that fails the run fails as before.
//
// Any failure restores HEAD and exits 1 naming the PR (or commit) at fault.
//
// Usage: node .github/scripts/refresh-pr-commits.mjs <upstream-base-sha> [FORK.md] [--resolver <cmd>]
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isMainModule } from '../../lib/is-main-module.mjs';
import { gitIo, parseForkTable, prLinks } from './fork-commit-gate.mjs';
import { rebasePrBranch } from './rebase-pr-branch.mjs';

const git = (args, input) => execFileSync('git', args, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 });
const VERDICT_RE = /^UPSTREAM #(\d+)(?: after #(\d+))?$/;

/**
 * @param {{base:string, forkPath?:string, io?:object, log?:Function, resolvePr?:(n:number)=>{ok:boolean, reason?:string}}} opts
 * @returns {{changed:boolean, replaced:number[], dropped:string[]}}
 */
export function refreshPrCommits({ base, forkPath = 'FORK.md', io = gitIo(base), log = console.log, resolvePr }) {
  const rows = new Map(parseForkTable(readFileSync(forkPath, 'utf8')).map((r) => [r.subject, r]));
  const orig = git(['rev-parse', 'HEAD']).trim();
  const commits = git(['rev-list', '--no-merges', '--reverse', `${base}..HEAD`]).split('\n').filter(Boolean).map((sha) => {
    const subject = git(['log', '-1', '--format=%s', sha]).trim();
    const verdict = String(rows.get(subject)?.verdict || '');
    const m = VERDICT_RE.exec(verdict);
    // A TEMP row that links exactly one PR follows that PR too, but only when
    // the commit and the PR change the same lines (context drift): a TEMP
    // commit may carry fork lines the PR lacks, and those must survive.
    const links = /^TEMP-/.test(verdict) ? prLinks(rows.get(subject)?.upstream) : [];
    const temp = !m && links.length === 1;
    return { sha, subject, dropped: verdict.startsWith('dropped:'), n: m ? Number(m[1]) : temp ? links[0] : null, after: m?.[2] ? Number(m[2]) : null, temp };
  });

  const stale = new Set();
  for (const c of commits) {
    if (c.n === null || io.prMerged(c.n)) continue;
    const exclude = c.after ? io.prFiles(c.after) : [];
    if (c.temp) {
      if (io.commitPatchId(c.sha, exclude) !== io.prPatchId(c.n, exclude) && io.commitPatchId(c.sha, exclude, 0) === io.prPatchId(c.n, exclude, 0)) stale.add(c.n);
      continue;
    }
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
  const tried = new Set();
  for (const c of commits) {
    if (c.dropped) { log(`dropped: ${c.subject}`); continue; }
    if (c.n !== null && stale.has(c.n)) {
      const attempt = () => {
        git(['apply', '-3', '--index', '--whitespace=nowarn'], io.prDiff(c.n, []));
        git(['commit', '-q', '--no-verify', '-C', c.sha]);
      };
      const conflicts = (e) => git(['diff', '--name-only', '--diff-filter=U']).split('\n').filter(Boolean).join(' ') || String(e.stderr || e.message).split('\n')[0];
      const applyFailed = (files, why = '') => fail(`PR #${c.n}: its current diff does not apply at "${c.subject}"${c.after ? ` on top of refreshed #${c.after}` : ''}${why}; conflicts in: ${files}`);
      try {
        attempt();
      } catch (first) {
        const files = conflicts(first);
        if (!resolvePr || tried.has(c.n)) applyFailed(files);
        tried.add(c.n);
        git(['reset', '--hard', '-q']);
        log(`PR #${c.n}: its diff does not apply; rebasing its branch on the upstream base`);
        const r = resolvePr(c.n);
        if (!r.ok) applyFailed(files, ` and its branch could not be rebased: ${r.reason}`);
        io.forget?.(c.n);
        try { attempt(); } catch (second) { applyFailed(conflicts(second), ' even after its branch was rebased'); }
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
    console.log('usage: refresh-pr-commits.mjs <upstream-base-sha> [FORK.md] [--resolver <cmd>]');
    process.exit(0);
  }
  const at = args.indexOf('--resolver');
  const resolver = at >= 0 ? args.splice(at, 2)[1] : '';
  const [base, forkPath] = args;
  if (!base) { console.error('usage: refresh-pr-commits.mjs <upstream-base-sha> [FORK.md] [--resolver <cmd>]'); process.exit(2); }
  try {
    const resolvePr = resolver ? (n) => rebasePrBranch({ n, upstream: base, resolver }) : undefined;
    refreshPrCommits({ base, forkPath, resolvePr });
  } catch (e) {
    console.log(`::error::${e.message}`);
    process.exit(1);
  }
}

if (isMainModule(import.meta.url)) main();
