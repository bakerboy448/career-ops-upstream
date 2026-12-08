// tests/workday-curl-switch.test.mjs — CAREER_OPS_WORKDAY_CURL gates the curl
// transport in the Workday provider: off by default, on adds viaCurl and drops
// the browser-like headers; the limits and breaker still apply.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import workday, { resetWorkdayRetryBudgets, workdayCurlEnabled, workdayBreakerOpen } from '../providers/workday.mjs';

const entry = (host) => ({
  name: host,
  api: `https://${host}.wd1.myworkdayjobs.com/wday/cxs/${host}/Ext/jobs`,
  careers_url: `https://${host}.wd1.myworkdayjobs.com/Ext`,
});

const realEnv = process.env.CAREER_OPS_WORKDAY_CURL;
const realError = console.error;
beforeEach(() => { resetWorkdayRetryBudgets(); console.error = () => {}; });
afterEach(() => {
  console.error = realError;
  if (realEnv === undefined) delete process.env.CAREER_OPS_WORKDAY_CURL; else process.env.CAREER_OPS_WORKDAY_CURL = realEnv;
});

function recordingCtx(handler = () => ({ total: 0, jobPostings: [] })) {
  const seen = [];
  return { seen, ctx: { titleFilterPositive: ['AML'], sleep: async () => {}, fetchJson: async (url, opts) => { seen.push(opts); return handler(url, opts); } } };
}

test('switch is off by default', async () => {
  delete process.env.CAREER_OPS_WORKDAY_CURL;
  assert.equal(workdayCurlEnabled(), false);
  const { ctx, seen } = recordingCtx();
  await workday.fetch(entry('alpha'), ctx);
  assert.ok(seen.length > 0);
  assert.ok(seen.every((o) => !o.viaCurl));
  assert.ok(seen.every((o) => o.headers['user-agent']), 'Node transport keeps its existing headers');
});

test('switch on: viaCurl set and only content-type/accept headers remain', async () => {
  process.env.CAREER_OPS_WORKDAY_CURL = '1';
  assert.equal(workdayCurlEnabled(), true);
  const { ctx, seen } = recordingCtx();
  await workday.fetch(entry('alpha'), ctx);
  assert.ok(seen.length > 0);
  for (const o of seen) {
    assert.equal(o.viaCurl, true);
    assert.deepEqual(Object.keys(o.headers).sort(), ['accept', 'content-type']);
    assert.equal(o.method, 'POST');
  }
});

test('switch on: 429 ladder and breaker still apply to curl-shaped errors', async () => {
  process.env.CAREER_OPS_WORKDAY_CURL = '1';
  const { ctx } = recordingCtx(() => {
    const err = new Error('HTTP 429 (Cloudflare challenge, cf-mitigated: challenge)');
    err.status = 429; err.retryAfter = '1'; err.cfMitigated = 'challenge';
    throw err;
  });
  for (const h of ['alpha', 'bravo', 'charlie']) { try { await workday.fetch(entry(h), ctx); } catch { /* expected */ } }
  assert.equal(workdayBreakerOpen(), true);
});
