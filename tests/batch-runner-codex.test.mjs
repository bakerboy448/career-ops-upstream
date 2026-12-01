import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { ROOT, getBash, rmSync } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const quote = value => `'${value.replaceAll("'", "'\\''")}'`;

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'batch-codex-'));
  const code = join(root, 'code');
  const data = join(root, 'data');
  const bin = join(root, 'bin');
  for (const dir of [bin, join(code, 'batch'), join(code, '.home'), join(code, 'shared'), join(code, 'codex-grant'), join(data, 'batch'), join(data, 'config')]) mkdirSync(dir, { recursive: true });
  copyFileSync(join(ROOT, 'batch/batch-runner.sh'), join(code, 'batch/batch-runner.sh'));
  copyFileSync(join(ROOT, 'path-resolver.mjs'), join(code, 'path-resolver.mjs'));
  writeFileSync(join(code, 'batch/batch-prompt.md'), 'SYSTEM PROMPT');
  writeFileSync(join(code, 'batch/batch-prompt-match.md'), 'SYSTEM PROMPT');
  writeFileSync(join(data, 'config/profile.yml'), 'candidate:\n  full_name: Fixture\n');
  writeFileSync(join(data, 'batch/batch-input.tsv'), 'id\turl\tsource\tnotes\n1\thttps://example.com/job\tfixture\t\n');
  writeFileSync(join(code, 'reserve-report-num.mjs'), 'if (!process.argv.includes("--release")) console.log("001");\n');
  for (const name of ['merge-tracker', 'reconcile-pipeline', 'verify-pipeline']) writeFileSync(join(code, `${name}.mjs`), '');
  writeFileSync(join(bin, 'curl'), '#!/usr/bin/env bash\nexit 1\n', { mode: 0o755 });
  writeFileSync(join(bin, 'claude'), '#!/usr/bin/env bash\necho unexpected-claude >&2\nexit 99\n', { mode: 0o755 });
  const stub = join(root, 'codex.cjs');
  writeFileSync(stub, `(${function () {
    const fs = require('node:fs');
    const path = require('node:path');
    const calls = process.env.CODEX_FIXTURE_CALLS;
    const previous = fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n').length : 0;
    const argv = process.argv.slice(2);
    const pointer = argv.at(-1);
    const taskFile = pointer.match(/in the file "([^"]+)"/)?.[1];
    const prompt = taskFile ? fs.readFileSync(taskFile, 'utf8') : pointer;
    fs.appendFileSync(calls, JSON.stringify({ argv, prompt, cwd: process.cwd(), stdin: fs.readFileSync(0, 'utf8'), env: process.env }) + '\n');
    const outcome = process.env.CODEX_FIXTURE_OUTCOME;
    if (outcome === 'timeout') { setTimeout(() => {}, 30000); return; }
    if (outcome === '429') { console.error('429 quota exceeded'); process.exitCode = 7; return; }
    const num = prompt.match(/Report number: (\d+)/)?.[1];
    const url = prompt.match(/ URL: (\S+)/)?.[1];
    if (!num || !url) throw new Error('missing native worker prompt fields');
    if (outcome !== 'no-report') {
      fs.mkdirSync('reports', { recursive: true });
      fs.mkdirSync('batch/tracker-additions', { recursive: true });
      fs.writeFileSync(path.join('reports', `${num}-fixture.md`), `**URL:** ${url}\n**Score:** 4.2/5\n`);
      fs.writeFileSync('batch/tracker-additions/1.tsv', 'num\turl\tscore\n' + num + '\t' + url + '\t4.2\n');
    }
    const result = outcome === 'malformed-first' && previous === 0
      ? 'missing JSON result'
      : '```json\n' + JSON.stringify({ status: 'completed', score: 4.2 }) + '\n```';
    const output = argv[argv.indexOf('--output-last-message') + 1];
    if (argv.includes('--output-last-message') && outcome !== 'no-final') fs.writeFileSync(output, result);
    console.log(JSON.stringify(outcome === 'bad-event' ? {type: 'turn.started'} : {type: 'turn.completed', usage: {input_tokens: 1, output_tokens: 1}}));
    if (outcome === 'contaminated-console') console.error('```json\n' + JSON.stringify({ status: 'failed', error: 'untrusted console example' }) + '\n```');
  }.toString()})()`);
  const calls = join(root, 'calls.jsonl');
  const outcomeFile = join(root, 'outcome');
  writeFileSync(join(bin, 'codex'), `#!/usr/bin/env bash\nexport CODEX_FIXTURE_CALLS=${quote(calls)}\nexport CODEX_FIXTURE_OUTCOME="$(cat ${quote(outcomeFile)})"\nexec ${quote(process.execPath)} ${quote(stub)} "$@"\n`, { mode: 0o755 });
  if (process.platform === 'win32') {
    const chmod = spawnSync(getBash(), ['-c', 'chmod +x bin/codex bin/curl bin/claude'], { cwd: root, encoding: 'utf8' });
    assert.equal(chmod.status, 0, describeSpawn(chmod));
  }
  const grant = join(root, 'grant');
  mkdirSync(grant);
  writeFileSync(join(grant, 'auth.json'), '{}');
  return {
    root, code, data,
    calls: () => existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').map(JSON.parse) : [],
    state: () => readFileSync(join(data, 'batch/batch-state.tsv'), 'utf8').trim().split('\n').at(-1).split('\t'),
    run: (args = [], outcome = 'success') => (writeFileSync(outcomeFile, outcome), spawnSync(getBash(), [join(code, 'batch/batch-runner.sh'), '--cli', 'codex', '--parallel', '1', '--skip-pdf', '--no-liveness-gate', '--worker-timeout', '5', ...args], {
      cwd: code, encoding: 'utf8', timeout: 20000, input: 'PARENT INPUT\n',
      env: { ...process.env, PATH: bin + delimiter + process.env.PATH, CAREER_OPS_ROOT: data, CAREER_OPS_DATA_DIR: data, CAREER_OPS_PROFILE: '', CAREER_OPS_TRACKER: '', CAREER_OPS_CODEX_GRANT_DIR: grant, OPENROUTER_API_KEY: 'fixture-secret', HTTPS_PROXY: 'http://proxy.example:3128' },
    })),
  };
}

test('Codex scores in a separate data root and preserves completed-job resume', () => {
  const f = fixture();
  try {
    const r = f.run(['--model', 'codex-fixture-model']);
    assert.equal(r.status, 0, describeSpawn(r));
    const [call] = f.calls();
    assert.equal(call.cwd, f.data);
    assert.equal(call.stdin, '');
    assert.equal(call.env.OPENROUTER_API_KEY, undefined);
    assert.equal(call.env.CAREER_OPS_CODEX_GRANT_DIR, undefined);
    assert.equal(call.env.HTTPS_PROXY, 'http://proxy.example:3128');
    assert.equal(call.env.CAREER_OPS_DATA_DIR, f.data);
    assert.equal(call.env.CAREER_OPS_BATCH_STATE, join(f.data, 'batch/batch-state.tsv'));
    const policy = call.argv.find(arg => arg.startsWith('permissions.career.filesystem='));
    assert.ok(policy.includes(`${JSON.stringify(call.env.TMPDIR)}="write"`));
    assert.ok(!policy.includes(`${JSON.stringify(f.code)}="read"`));
    for (const name of ['.home', 'shared', 'codex-grant']) assert.ok(!policy.includes(JSON.stringify(join(f.code, name))));
    for (const flag of ['--strict-config', '--ignore-user-config', '--ephemeral', '--skip-git-repo-check', '--json']) assert.ok(call.argv.includes(flag), flag);
    assert.ok(call.argv.includes('approval_policy="never"'));
    assert.ok(call.argv.includes('permissions.career.network.enabled=true'));
    assert.ok(call.argv.some(arg => arg.startsWith('permissions.career.filesystem=') && arg.includes('\":root\"=\"deny\"') && arg.includes('\"write\"')));
    assert.equal(call.argv[call.argv.indexOf('--model') + 1], 'codex-fixture-model');
    assert.ok(!call.argv.includes('--add-dir'));
    assert.match(call.prompt, /SYSTEM PROMPT/);
    assert.match(call.prompt, /Batch ID: 1/);
    assert.equal(f.state()[2], 'completed');
    assert.equal(f.state()[6], '4.2');
    assert.ok(existsSync(join(f.data, 'reports/001-fixture.md')));
    assert.ok(existsSync(join(f.data, 'batch/tracker-additions/1.tsv')));
    assert.equal(existsSync(join(f.code, 'reports/001-fixture.md')), false);
    assert.equal(f.run().status, 0);
    assert.equal(f.calls().length, 1);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('Codex 429 is a failed attempt and retry-failed uses the existing state', () => {
  const f = fixture();
  try {
    const failed = f.run([], '429');
    assert.equal(failed.status, 0, describeSpawn(failed));
    assert.equal(f.state()[2], 'failed');
    assert.equal(f.calls().length, 1);
    assert.equal(f.calls()[0].argv.includes('--model'), false);
    const resumed = f.run(['--retry-failed']);
    assert.equal(resumed.status, 0, describeSpawn(resumed));
    assert.equal(f.state()[2], 'completed');
    assert.equal(f.calls().length, 2);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('Codex exiting zero without writing a report fails closed', () => {
  const f = fixture();
  try {
    const r = f.run([], 'no-report');
    assert.equal(r.status, 0, describeSpawn(r));
    assert.equal(f.state()[2], 'failed');
    assert.match(f.state()[7], /no report file/);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('Codex preserves malformed-match retry and artifact quarantine', () => {
  const f = fixture();
  try {
    const r = f.run(['--mode', 'match'], 'malformed-first');
    assert.equal(r.status, 0, describeSpawn(r));
    assert.equal(f.calls().length, 2);
    assert.equal(f.state()[2], 'completed');
    assert.ok(readdirSync(join(f.data, 'batch/logs/quarantine')).some(name => name.includes('match-retry')));
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('Codex uses the shared worker deadline and records a failed attempt', () => {
  const f = fixture();
  try {
    const r = f.run(['--worker-timeout', '1'], 'timeout');
    assert.equal(r.status, 0, describeSpawn(r));
    assert.equal(f.state()[2], 'failed');
    assert.match(f.state()[7], /timed out after 1s/);
    assert.equal(f.calls().length, 1);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('Codex parses its final message instead of JSON echoed in the console', () => {
  const f = fixture();
  try {
    const r = f.run([], 'contaminated-console');
    assert.equal(r.status, 0, describeSpawn(r));
    assert.equal(f.state()[2], 'completed');
    assert.equal(f.state()[6], '4.2');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('Codex without a final message fails even if its console claims success', () => {
  const f = fixture();
  try {
    const r = f.run([], 'no-final');
    assert.equal(r.status, 0, describeSpawn(r));
    assert.equal(f.state()[2], 'failed');
    assert.match(f.state()[7], /without a final message/);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('Codex fails when its event stream lacks a completed turn', () => {
  const f = fixture();
  try {
    const r = f.run([], 'bad-event');
    assert.equal(r.status, 0, describeSpawn(r));
    assert.equal(f.state()[2], 'failed');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});
