// fetch-jd.mjs proves a posting unreadable only on an answer no browser could improve.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { unreadablePostingReason } from '../fetch-jd.mjs';

const URL = 'https://jobs.example.com/job/1';
const answering = (status, body = '') => async () => new Response(status === 204 ? null : body, { status });

test('a 200 with an empty body is unreadable', async () => {
  assert.match(await unreadablePostingReason(URL, answering(200)), /HTTP 200 with an empty page/);
  assert.match(await unreadablePostingReason(URL, answering(200, ' \n ')), /empty page/);
});

test('404 and 410 are unreadable', async () => {
  assert.match(await unreadablePostingReason(URL, answering(404, 'nope')), /HTTP 404/);
  assert.match(await unreadablePostingReason(URL, answering(410, 'gone')), /HTTP 410/);
});

test('a JS shell, a bot wall, a redirect, and a network failure prove nothing', async () => {
  assert.equal(await unreadablePostingReason(URL, answering(200, '<div id="root"></div>')), null);
  assert.equal(await unreadablePostingReason(URL, answering(403, '')), null);
  assert.equal(await unreadablePostingReason(URL, async () => new Response(null, { status: 302, headers: { location: 'https://x.example/' } })), null);
  assert.equal(await unreadablePostingReason(URL, async () => { throw new Error('ECONNRESET'); }), null);
});

test('a private address is never requested', async () => {
  let called = false;
  const reason = await unreadablePostingReason('http://127.0.0.1/job', async () => { called = true; return new Response(''); });
  assert.equal(reason, null);
  assert.equal(called, false);
});
