#!/usr/bin/env node
// Rebases one open PR branch of the fork owner's on the upstream base, so a PR
// whose diff no longer applies is current again. The PR head is fetched from the
// pubfork, rebased in a throwaway worktree with the same resolver command as
// rebase-fork-stack.mjs, checked with the PR's own suites, and pushed back with a
// lease on the head it started from. Nothing is pushed unless the rebase, the
// resolver, and the suites all pass; any failure returns a reason and leaves the
// PR as it was.
//
// Only an open PR authored by bakerboy448 whose head is a branch of
// bakerboy448/career-ops-upstream qualifies. The push key (PUBFORK_SSH_KEY) is
// used by the push alone: the resolver and the suites run without it.
//
// Used by refresh-pr-commits.mjs; no CLI of its own.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { rebaseForkStack } from './rebase-fork-stack.mjs';

const UPSTREAM_REPO = 'career-ops-hq/career-ops';
const PUBFORK = 'bakerboy448/career-ops-upstream';
const AUTHOR = 'bakerboy448';
const SECRETS = ['PUBFORK_SSH_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN'];

const git = (args, opts = {}) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], ...opts }).trim();
const firstLine = (e) => String(e.stderr || e.message || e).trim().split('\n').filter(Boolean).pop() || 'failed';
const withoutSecrets = (env, keep = []) => Object.fromEntries(Object.entries(env).filter(([k]) => keep.includes(k) || !SECRETS.includes(k)));

/** Why a PR may not be rebased by this job, or null when it may. */
export function eligiblePr(info) {
  if (info.login !== AUTHOR) return `PR is not authored by ${AUTHOR} (author: ${info.login})`;
  if (info.state !== 'OPEN') return `PR is not open (state: ${info.state})`;
  if (info.headRepo !== PUBFORK) return `PR head is not on ${PUBFORK} (head: ${info.headRepo || 'deleted fork'})`;
  return null;
}

/**
 * The suites a PR's change touches: the test files it changes, plus any test
 * whose path or text names a changed source file.
 * @param {string[]} changed repo paths changed by the PR
 * @param {string[]} tests every tests/ and web/tests/ *.test.mjs path
 * @param {(path:string)=>string} read
 */
export function relevantTests(changed, tests, read) {
  const changedSet = new Set(changed);
  const names = changed.filter((f) => !/\.test\.mjs$/.test(f) && /\.(mjs|js|ts|tsx)$/.test(f))
    .map((f) => basename(f).replace(/\.[^.]+$/, '')).filter((n) => n.length >= 6);
  return tests.filter((t) => changedSet.has(t) || names.some((n) => t.includes(n) || read(t).includes(n))).sort();
}

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export function defaultIo(env) {
  const hosts = env.PUBFORK_KNOWN_HOSTS;
  return {
    pubforkUrl: `https://github.com/${PUBFORK}.git`,
    pushUrl: `git@github.com:${PUBFORK}.git`,
    prInfo: (n) => {
      const pr = JSON.parse(execFileSync('gh', ['api', `repos/${UPSTREAM_REPO}/pulls/${n}`], { encoding: 'utf8', env }));
      return {
        login: pr.user?.login, state: pr.merged ? 'MERGED' : String(pr.state).toUpperCase(),
        headRepo: pr.head?.repo?.full_name || null, headRef: pr.head?.ref, headSha: pr.head?.sha,
      };
    },
    canPush: () => Boolean(env.PUBFORK_SSH_KEY && hosts && existsSync(hosts)),
    runTests: (dir, tests) => {
      const clean = withoutSecrets(env);
      const step = (cmd, args, cwd) => {
        const r = spawnSync(cmd, args, { cwd, env: clean, encoding: 'utf8', timeout: 900_000, maxBuffer: 64 * 1024 * 1024 });
        return r.status === 0 ? null : `${[cmd, ...args].join(' ')} exited ${r.status ?? r.signal}\n${String(r.stdout).split('\n').slice(-25).join('\n')}${String(r.stderr).split('\n').slice(-10).join('\n')}`;
      };
      if (!tests.length) return { ok: true };
      let err = step('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund'], dir);
      if (!err && tests.some((t) => t.startsWith('web/'))) err = step('npm', ['--prefix', 'web', 'ci', '--ignore-scripts', '--no-audit', '--no-fund'], dir);
      for (const t of tests) {
        if (err) break;
        err = t.startsWith('web/')
          ? step('node', ['--experimental-strip-types', '--test', t.slice('web/'.length)], join(dir, 'web'))
          : step('node', ['test-all.mjs', '--only', t.slice('tests/'.length)], dir);
      }
      return err ? { ok: false, error: err } : { ok: true };
    },
    push: ({ url, ref, old, sha }) => {
      const tmp = mkdtempSync(join(env.RUNNER_TEMP || tmpdir(), 'pubfork-key-'));
      try {
        const key = join(tmp, 'key');
        writeFileSync(key, env.PUBFORK_SSH_KEY.endsWith('\n') ? env.PUBFORK_SSH_KEY : `${env.PUBFORK_SSH_KEY}\n`, { mode: 0o600 });
        const ssh = `ssh -i ${key} -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=${hosts}`;
        git(['push', '--quiet', `--force-with-lease=refs/heads/${ref}:${old}`, url, `${sha}:refs/heads/${ref}`], { env: { ...withoutSecrets(env), GIT_SSH_COMMAND: ssh } });
        return { ok: true };
      } catch (e) {
        return { ok: false, error: firstLine(e) };
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    },
    // GitHub moves refs/pull/N/head a moment after the branch push.
    awaitPrHead: (n, sha) => {
      for (let i = 0; i < 24; i++) {
        try {
          if (git(['ls-remote', `https://github.com/${UPSTREAM_REPO}.git`, `refs/pull/${n}/head`]).startsWith(sha)) return true;
        } catch { /* retry */ }
        sleepSync(5000);
      }
      return false;
    },
  };
}

/**
 * @param {{n:number, upstream:string, resolver?:string, io?:object, env?:object, log?:Function}} opts
 * @returns {{ok:true, sha:string}|{ok:false, reason:string}}
 */
export function rebasePrBranch({ n, upstream, resolver, env = process.env, io = defaultIo(env), log = console.log }) {
  const refuse = (reason) => ({ ok: false, reason });
  let info;
  try { info = io.prInfo(n); } catch (e) { return refuse(`could not read PR #${n}: ${firstLine(e)}`); }
  const bad = eligiblePr(info);
  if (bad) return refuse(bad);
  if (!resolver) return refuse('no resolver configured');
  if (!io.canPush()) return refuse('no push key configured (PUBFORK_SSH_KEY and PUBFORK_KNOWN_HOSTS)');
  try {
    git(['fetch', '--no-tags', '--quiet', io.pubforkUrl, `refs/heads/${info.headRef}`]);
  } catch (e) { return refuse(`could not fetch ${info.headRef}: ${firstLine(e)}`); }
  const fetched = git(['rev-parse', 'FETCH_HEAD']);
  if (fetched !== info.headSha) return refuse(`branch ${info.headRef} moved since PR #${n} was read (${fetched.slice(0, 9)} vs ${String(info.headSha).slice(0, 9)})`);

  const dir = mkdtempSync(join(env.RUNNER_TEMP || tmpdir(), `pr${n}-`));
  const home = process.cwd();
  let sha;
  try {
    git(['worktree', 'add', '--detach', '--quiet', dir, info.headSha]);
    process.chdir(dir);
    log(`rebasing PR #${n} (${info.headRef} ${info.headSha.slice(0, 9)}) onto upstream ${upstream.slice(0, 9)}`);
    const rebased = rebaseForkStack({ upstream, old: info.headSha, resolver, forkRows: [], merged: () => null, env: withoutSecrets(env, ['CLAUDE_CODE_OAUTH_TOKEN']), log });
    if (!rebased.ok) return refuse(rebased.error);
    sha = git(['rev-parse', 'HEAD']);
    if (sha === info.headSha) return refuse('the branch is already on the upstream base');
    const changed = git(['diff', '--name-only', upstream, 'HEAD']).split('\n').filter(Boolean);
    const tests = git(['ls-files']).split('\n').filter((f) => /^(web\/)?tests\/.*\.test\.mjs$/.test(f));
    const picked = relevantTests(changed, tests, (f) => readFileSync(f, 'utf8'));
    log(`PR #${n} suites: ${picked.join(' ') || 'none'}`);
    const t = io.runTests(dir, picked);
    if (!t.ok) return refuse(`tests failed: ${t.error}`);
  } catch (e) {
    return refuse(firstLine(e));
  } finally {
    process.chdir(home);
    try { git(['worktree', 'remove', '--force', dir]); } catch { rmSync(dir, { recursive: true, force: true }); }
  }
  const pushed = io.push({ url: io.pushUrl ?? io.pubforkUrl, ref: info.headRef, old: info.headSha, sha });
  if (!pushed.ok) return refuse(`push refused: ${pushed.error}`);
  log(`pushed PR #${n}: ${info.headRef} ${info.headSha.slice(0, 9)} -> ${sha.slice(0, 9)}`);
  if (!io.awaitPrHead(n, sha)) return refuse(`pushed ${sha.slice(0, 9)} to ${info.headRef}, but PR #${n} head did not follow`);
  return { ok: true, sha };
}
