// tests/workday-fetch-curl.test.mjs — single Workday CXS requests made outside
// the scanner (liveness check, JD read) use the curl transport under the same
// CAREER_OPS_WORKDAY_CURL switch as the scan, and the Node transport otherwise.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fetchResponseViaCurl } from '../providers/_curl-fetch.mjs';
import { workdayFetch } from '../providers/workday.mjs';
import { checkLivenessViaApi } from '../liveness-api.mjs';

const API = 'https://acme.wd3.myworkdayjobs.com/wday/cxs/acme/External/job/Berlin/QA-Engineer_R0419758-1';
const POSTING = 'https://acme.wd3.myworkdayjobs.com/en-US/External/job/Berlin/QA-Engineer_R0419758-1';
const PROXY_ENV = { CAREER_OPS_TRUST_PROXY_EGRESS: '1', https_proxy: 'http://p:3128' };
const LIVE = '{"jobPostingInfo":{"title":"QA Engineer","canApply":true,"posted":true}}';

// A stand-in curl: a node script that records argv, then prints a canned reply.
function fakeCurl(reply) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-curl-'));
  const log = path.join(dir, 'log.json');
  const bin = path.join(dir, 'curl');
  fs.writeFileSync(bin, `#!${process.execPath}
const fs = require('fs');
process.stdin.resume();
process.stdin.on('end', () => {
  fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: process.argv.slice(2) }));
  process.stdout.write(${JSON.stringify(reply)});
});
`, { mode: 0o755 });
  return { dir, bin, read: () => JSON.parse(fs.readFileSync(log, 'utf8')), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const saved = {};
const ENV_KEYS = ['CAREER_OPS_WORKDAY_CURL', 'CAREER_OPS_TRUST_PROXY_EGRESS', 'https_proxy', 'HTTPS_PROXY', 'http_proxy', 'HTTP_PROXY', 'PATH'];
for (const k of ENV_KEYS) saved[k] = process.env[k];
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
});

test('fetchResponseViaCurl: a Response the caller can read, non-2xx included', async () => {
  const ok = fakeCurl(`HTTP/2 200 \r\ncontent-type: application/json\r\ncontent-encoding: gzip\r\n\r\n${LIVE}`);
  const limited = fakeCurl('HTTP/2 429 \r\ncf-mitigated: challenge\r\n\r\n<html>challenge</html>');
  try {
    const res = await fetchResponseViaCurl(API, { curlBin: ok.bin, env: PROXY_ENV });
    assert.equal(res.status, 200);
    assert.equal(res.ok, true);
    assert.equal(res.headers.get('content-encoding'), null, 'curl already decoded the body');
    assert.equal((await res.json()).jobPostingInfo.title, 'QA Engineer');
    const res429 = await fetchResponseViaCurl(API, { curlBin: limited.bin, env: PROXY_ENV });
    assert.equal(res429.status, 429);
    assert.equal(res429.headers.get('cf-mitigated'), 'challenge');
  } finally { ok.cleanup(); limited.cleanup(); }
});

test('fetchResponseViaCurl: no trusted proxy is undefined; redirect "error" rejects a 3xx', async () => {
  assert.equal(await fetchResponseViaCurl(API, { curlBin: '/nonexistent', env: {} }), undefined);
  const moved = fakeCurl('HTTP/2 302 \r\nlocation: https://elsewhere.example/\r\n\r\n');
  try {
    await assert.rejects(fetchResponseViaCurl(API, { curlBin: moved.bin, env: PROXY_ENV, redirect: 'error' }), /unexpected redirect/);
    assert.equal((await fetchResponseViaCurl(API, { curlBin: moved.bin, env: PROXY_ENV, redirect: 'manual' })).status, 302);
  } finally { moved.cleanup(); }
});

test('workdayFetch: switch off, or on without a proxy, keeps the Node transport and its headers', async () => {
  const seen = [];
  globalThis.fetch = async (url, init) => { seen.push(init); return new Response(LIVE, { status: 200 }); };
  for (const k of ['https_proxy', 'HTTPS_PROXY', 'http_proxy', 'HTTP_PROXY']) delete process.env[k];
  delete process.env.CAREER_OPS_WORKDAY_CURL;
  assert.equal((await workdayFetch(API, { headers: { 'user-agent': 'ua', accept: 'application/json' } })).status, 200);
  process.env.CAREER_OPS_WORKDAY_CURL = '1';
  assert.equal((await workdayFetch(API, { headers: { 'user-agent': 'ua', accept: 'application/json' } })).status, 200);
  assert.equal(seen.length, 2);
  assert.ok(seen.every((init) => init.headers['user-agent'] === 'ua'));
});

test('workdayFetch: switch on behind the proxy goes through curl with only accept/content-type', async () => {
  const f = fakeCurl(`HTTP/2 200 \r\n\r\n${LIVE}`);
  globalThis.fetch = async () => { throw new Error('Node transport must not be used'); };
  process.env.CAREER_OPS_WORKDAY_CURL = '1';
  try {
    const res = await workdayFetch(API, { headers: { 'user-agent': 'ua', accept: 'application/json' }, redirect: 'error', curlBin: f.bin, env: PROXY_ENV });
    assert.equal(res.status, 200);
    const { argv } = f.read();
    assert.deepEqual(argv.slice(argv.indexOf('--proxy'), argv.indexOf('--proxy') + 2), ['--proxy', 'http://p:3128']);
    assert.ok(argv.includes('accept: application/json'));
    assert.ok(!argv.some((a) => /^user-agent:/i.test(a)), 'curl sends its own User-Agent');
  } finally { f.cleanup(); }
});

test('liveness check: a Workday posting is read through curl when the switch is on', async () => {
  const f = fakeCurl(`HTTP/2 200 \r\ncontent-type: application/json\r\n\r\n${LIVE}`);
  // Node's client is the one Workday's front challenges; here it answers 429.
  globalThis.fetch = async () => new Response('<html>challenge</html>', { status: 429 });
  Object.assign(process.env, PROXY_ENV, { CAREER_OPS_WORKDAY_CURL: '1', PATH: `${f.dir}${path.delimiter}${process.env.PATH}` });
  try {
    const verdict = await checkLivenessViaApi(POSTING);
    assert.equal(verdict?.result, 'active');
    assert.ok(f.read().argv.includes(API));
    delete process.env.CAREER_OPS_WORKDAY_CURL;
    assert.equal((await checkLivenessViaApi(POSTING))?.code, 'workday_api_unavailable');
  } finally { f.cleanup(); }
});
