// tests/apify-cache.test.mjs — entry.cache_file shares one actor run across
// consumers: the first fetch calls Apify, later fetches inside ttl_hours read
// the cache, and a changed input or an expired entry runs the actor again.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rmSync } from './helpers.mjs';
import apify from '../plugins/apify/index.mjs';

const ITEMS = [{ title: 'BSA Analyst', url: 'https://jobs.example.test/1', company: 'Acme' }];
const realFetch = globalThis.fetch;
const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

let base, runs, entry;
const ctx = { env: { APIFY_TOKEN: 'test-token' } };

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'apify-cache-')));
  runs = 0;
  entry = {
    name: 'fixture',
    actor: 'owner/actor',
    input: { position: 'BSA', maxItems: 12 },
    cache_file: join(base, 'shared', 'fixture.json'),
    ttl_hours: 20,
    field_map: { title: 'title', url: 'url', company: 'company' },
  };
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.endsWith('/acts/owner~actor/runs')) { runs++; return json({ data: { id: 'run-1' } }); }
    if (u.endsWith('/actor-runs/run-1')) return json({ data: { status: 'SUCCEEDED' } });
    if (u.endsWith('/actor-runs/run-1/dataset/items')) return json(ITEMS);
    throw new Error(`unexpected request in test: ${u}`);
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
  rmSync(base, { recursive: true, force: true });
});

test('second fetch inside the TTL reads the cache without an actor run', async () => {
  const a = await apify.provider.fetch(entry, ctx);
  const b = await apify.provider.fetch(entry, ctx);
  assert.equal(runs, 1);
  assert.deepEqual(b, a);
  assert.equal(a.length, 1);
});

test('an expired cache runs the actor again', async () => {
  await apify.provider.fetch(entry, ctx);
  const c = JSON.parse(readFileSync(entry.cache_file, 'utf-8'));
  c.fetched_at = new Date(Date.now() - 21 * 3600_000).toISOString();
  writeFileSync(entry.cache_file, JSON.stringify(c));
  await apify.provider.fetch(entry, ctx);
  assert.equal(runs, 2);
});

test('a changed input does not read the old cache', async () => {
  await apify.provider.fetch(entry, ctx);
  await apify.provider.fetch({ ...entry, input: { position: 'BSA', maxItems: 25 } }, ctx);
  assert.equal(runs, 2);
});

test('without cache_file every fetch runs the actor', async () => {
  const { cache_file, ...plain } = entry;
  await apify.provider.fetch(plain, ctx);
  await apify.provider.fetch(plain, ctx);
  assert.equal(runs, 2);
});
