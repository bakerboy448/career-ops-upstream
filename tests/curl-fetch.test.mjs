// tests/curl-fetch.test.mjs — curl transport helper: argv construction, status
// parsing, non-200 error shape, timeout, proxy passthrough, body over stdin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildCurlArgs, parseCurlResponse, fetchViaCurl, fetchJsonViaCurl, curlProxyFor } from '../providers/_curl-fetch.mjs';

const URL_OK = 'https://bmo.wd3.myworkdayjobs.com/wday/cxs/bmo/External/jobs';

// A stand-in curl: a node script that records argv and stdin, then prints a canned reply.
function fakeCurl(reply, { sleepMs = 0 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-curl-'));
  const log = path.join(dir, 'log.json');
  const bin = path.join(dir, 'curl');
  fs.writeFileSync(bin, `#!${process.execPath}
const fs = require('fs');
let stdin = '';
process.stdin.on('data', (d) => (stdin += d));
process.stdin.on('end', () => {
  fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: process.argv.slice(2), stdin }));
  setTimeout(() => process.stdout.write(${JSON.stringify(reply)}), ${sleepMs});
});
`, { mode: 0o755 });
  return { bin, read: () => JSON.parse(fs.readFileSync(log, 'utf8')), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('buildCurlArgs: argv array, body via stdin, proxy and headers as separate entries', () => {
  const args = buildCurlArgs(URL_OK, { method: 'post', headers: { 'content-type': 'application/json' }, hasBody: true, proxy: 'http://career-ops-egress:3128', timeoutMs: 120_000 });
  assert.deepEqual(args.slice(args.indexOf('-X'), args.indexOf('-X') + 2), ['-X', 'POST']);
  assert.deepEqual(args.slice(args.indexOf('--proxy'), args.indexOf('--proxy') + 2), ['--proxy', 'http://career-ops-egress:3128']);
  assert.ok(args.includes('content-type: application/json'));
  assert.deepEqual(args.slice(args.indexOf('--data-binary'), args.indexOf('--data-binary') + 2), ['--data-binary', '@-']);
  assert.equal(args[args.indexOf('--max-time') + 1], '120');
  assert.equal(args.at(-2), '--url');
  assert.equal(args[0], '-q', 'ignores any curlrc');
  assert.ok(!args.some((a) => a.toLowerCase().startsWith('user-agent')), 'no User-Agent set: curl default');
});

test('buildCurlArgs: rejects header injection, bad method, non-http protocol', () => {
  assert.throws(() => buildCurlArgs(URL_OK, { headers: { 'x-a': 'b\r\nHost: evil' } }), /invalid header/);
  assert.throws(() => buildCurlArgs(URL_OK, { headers: { 'x a': 'b' } }), /invalid header/);
  assert.throws(() => buildCurlArgs(URL_OK, { method: 'GET; rm' }), /invalid method/);
  assert.throws(() => buildCurlArgs('file:///etc/passwd'), /unsupported protocol/);
});

test('parseCurlResponse: skips 1xx blocks, lowercases headers, keeps the body', () => {
  const raw = Buffer.from('HTTP/1.1 100 Continue\r\n\r\nHTTP/2 429 \r\nRetry-After: 7\r\ncf-mitigated: challenge\r\n\r\n{"x":1}');
  const r = parseCurlResponse(raw);
  assert.equal(r.status, 429);
  assert.equal(r.headers.get('retry-after'), '7');
  assert.equal(r.body.toString(), '{"x":1}');
});

test('fetchViaCurl: execFile argv, proxy passthrough, body on stdin, 200 parsed', async () => {
  const f = fakeCurl('HTTP/2 200 \r\ncontent-type: application/json\r\n\r\n{"total":1}');
  try {
    const res = await fetchViaCurl(URL_OK, { method: 'POST', headers: { accept: 'application/json' }, body: '{"limit":5}', proxy: 'http://p:3128', timeoutMs: 5000, curlBin: f.bin });
    assert.equal(res.status, 200);
    assert.equal(res.body.toString(), '{"total":1}');
    const seen = f.read();
    assert.equal(seen.stdin, '{"limit":5}');
    assert.ok(seen.argv.includes('http://p:3128'));
    assert.ok(!seen.argv.includes('{"limit":5}'), 'body never on argv');
  } finally { f.cleanup(); }
});

test('fetchViaCurl: timeout rejects', async () => {
  const f = fakeCurl('HTTP/2 200 \r\n\r\n{}', { sleepMs: 5000 });
  try {
    await assert.rejects(fetchViaCurl(URL_OK, { timeoutMs: 100, curlBin: f.bin, signal: AbortSignal.timeout(200) }), /curl transport failed/);
  } finally { f.cleanup(); }
});

test('fetchViaCurl: nonzero exit surfaces stderr', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-curl-'));
  const bin = path.join(dir, 'curl');
  fs.writeFileSync(bin, `#!${process.execPath}\nprocess.stderr.write('curl: (28) Operation timed out'); process.exitCode = 28;\n`, { mode: 0o755 });
  try {
    await assert.rejects(fetchViaCurl(URL_OK, { curlBin: bin }), /exit 28.*timed out/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('fetchJsonViaCurl: non-200 carries the status, Retry-After, body, and cf-mitigated', async () => {
  const f = fakeCurl('HTTP/2 429 \r\nretry-after: 9\r\ncf-mitigated: challenge\r\n\r\n<html>challenge</html>');
  const env = { CAREER_OPS_TRUST_PROXY_EGRESS: '1', HTTPS_PROXY: 'http://p:3128' };
  try {
    const seenStatus = [];
    await assert.rejects(fetchJsonViaCurl(URL_OK, { method: 'POST', body: '{}', curlBin: f.bin, env, onResponse: (r) => seenStatus.push(r.status) }), (err) => {
      assert.equal(err.status, 429);
      assert.equal(err.retryAfter, '9');
      assert.equal(err.cfMitigated, 'challenge');
      assert.match(err.message, /Cloudflare challenge/);
      assert.match(err.body, /challenge/);
      return true;
    });
    assert.deepEqual(seenStatus, [429]);
  } finally { f.cleanup(); }
});

test('fetchJsonViaCurl: 200 returns parsed JSON; no trusted proxy returns undefined without running curl', async () => {
  const f = fakeCurl('HTTP/2 200 \r\n\r\n{"total":3}');
  try {
    const env = { CAREER_OPS_TRUST_PROXY_EGRESS: '1', HTTPS_PROXY: 'http://p:3128' };
    assert.deepEqual(await fetchJsonViaCurl(URL_OK, { curlBin: f.bin, env }), { total: 3 });
    assert.equal(await fetchJsonViaCurl(URL_OK, { curlBin: '/nonexistent', env: {} }), undefined);
    assert.equal(curlProxyFor(URL_OK, { HTTPS_PROXY: 'http://p:3128' }), undefined, 'trust flag required');
  } finally { f.cleanup(); }
});
