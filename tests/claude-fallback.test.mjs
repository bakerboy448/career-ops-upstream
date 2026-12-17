// tests/claude-fallback.test.mjs: a `claude` call that hits the usage limit
// retries once on CLAUDE_CODE_OAUTH_TOKEN_FALLBACK and keeps using it until the
// reset time the primary printed.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT } from './helpers.mjs';
import { isUsageLimitText, parseResetMs } from '../lib/claude-fallback.mjs';

const skip = process.platform === 'win32' ? 'the fake CLI is a POSIX shebang script' : false;
const WRAPPER = join(ROOT, 'scripts', 'claude-fallback.mjs');
const LIMIT = "You've hit your weekly limit · resets 3pm (UTC)";

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'claude-fallback-'));
  const calls = join(dir, 'calls.log');
  const fake = join(dir, 'claude');
  writeFileSync(fake, `#!${process.execPath}
const fs = require('fs');
const t = process.env.CLAUDE_CODE_OAUTH_TOKEN;
fs.appendFileSync(${JSON.stringify(calls)}, t + '\\n');
if (process.env.FAKE_FAIL === 'other') { console.error('boom'); process.exitCode = 2; }
else if (t === 'primary' || process.env.FAKE_ALWAYS_LIMIT) { console.log(${JSON.stringify(LIMIT)}); process.exitCode = 1; }
else console.log('ok:' + t);
`);
  chmodSync(fake, 0o755);
  const state = join(dir, 'state.json');
  const run = (env) => spawnSync(process.execPath, [WRAPPER, fake, '-p', 'x'], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, CAREER_OPS_CLAUDE_FALLBACK_STATE: state, CLAUDE_CODE_OAUTH_TOKEN: 'primary', ...env },
  });
  const callList = () => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : []);
  return { dir, state, run, callList };
}

test('usage-limit text is recognised, other failures are not', () => {
  assert.equal(isUsageLimitText(LIMIT), true);
  assert.equal(isUsageLimitText('Claude usage limit reached. Your limit will reset at 3pm'), true);
  assert.equal(isUsageLimitText('API Error: 500 internal'), false);
});

test('reset time parses to a moment within a week, or null', () => {
  const now = Date.UTC(2026, 11, 17, 12, 0);
  const t = parseResetMs(LIMIT, now);
  assert.equal(t, Date.UTC(2026, 11, 17, 15, 0));
  assert.ok(parseResetMs("resets Dec 22, 3pm (America/Chicago)", now) > now);
  assert.equal(parseResetMs('no reset here', now), null);
});

test('limit on the primary retries once on the fallback and remembers it', { skip }, () => {
  const f = fixture();
  try {
    const r = f.run({ CLAUDE_CODE_OAUTH_TOKEN_FALLBACK: 'fallback' });
    assert.equal(r.status, 0);
    assert.equal(r.stdout.trim(), 'ok:fallback');
    assert.deepEqual(f.callList(), ['primary', 'fallback']);
    assert.ok(JSON.parse(readFileSync(f.state, 'utf8')).until > Date.now());
    const r2 = f.run({ CLAUDE_CODE_OAUTH_TOKEN_FALLBACK: 'fallback' });
    assert.equal(r2.stdout.trim(), 'ok:fallback');
    assert.deepEqual(f.callList(), ['primary', 'fallback', 'fallback']);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('an elapsed reset time goes back to the primary', { skip }, () => {
  const f = fixture();
  try {
    writeFileSync(f.state, JSON.stringify({ until: Date.now() - 1000 }));
    f.run({ CLAUDE_CODE_OAUTH_TOKEN_FALLBACK: 'fallback' });
    assert.equal(f.callList()[0], 'primary');
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('no fallback token keeps today\'s behavior', { skip }, () => {
  const f = fixture();
  try {
    const r = f.run({ CLAUDE_CODE_OAUTH_TOKEN_FALLBACK: '' });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /hit your weekly limit/);
    assert.deepEqual(f.callList(), ['primary']);
    assert.equal(existsSync(f.state), false);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('a failure that is not the usage limit never switches token', { skip }, () => {
  const f = fixture();
  try {
    const r = f.run({ CLAUDE_CODE_OAUTH_TOKEN_FALLBACK: 'fallback', FAKE_FAIL: 'other' });
    assert.equal(r.status, 2);
    assert.deepEqual(f.callList(), ['primary']);
    assert.equal(existsSync(f.state), false);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('both accounts at the limit surface the limit once, exit nonzero', { skip }, () => {
  const f = fixture();
  try {
    const r = f.run({ CLAUDE_CODE_OAUTH_TOKEN_FALLBACK: 'fallback', FAKE_ALWAYS_LIMIT: '1' });
    assert.equal(r.status, 1);
    assert.deepEqual(f.callList(), ['primary', 'fallback']);
    assert.equal((r.stdout.match(/weekly limit/g) || []).length, 1);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('resolveCliLaunch routes claude through the wrapper only when a fallback token is set', async () => {
  const { resolveCliLaunch } = await import('../lib/agent-launch.mjs');
  const on = resolveCliLaunch('claude', ['-p', 'x'], { platform: 'linux', env: { CLAUDE_CODE_OAUTH_TOKEN_FALLBACK: 't' } });
  assert.equal(on.args[0], WRAPPER);
  assert.deepEqual(on.args.slice(1), ['claude', '-p', 'x']);
  assert.deepEqual(resolveCliLaunch('claude', ['-p', 'x'], { platform: 'linux', env: {} }), { command: 'claude', args: ['-p', 'x'] });
  assert.deepEqual(resolveCliLaunch('codex', ['x'], { platform: 'linux', env: { CLAUDE_CODE_OAUTH_TOKEN_FALLBACK: 't' } }), { command: 'codex', args: ['x'] });
});
