// tests/liveness-pipeline-expiry.test.mjs — closed postings must leave the open
// Pending rows of data/pipeline.md, and the observed aggregator hosts must be
// on the blocklist the web-search intake already applies.
//
// Run:  node --test tests/liveness-pipeline-expiry.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { pendingPipelineUrls, planPendingExpiry } from '../liveness-core.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const PIPELINE = [
  '# Pipeline',
  '',
  '## Pending',
  '',
  '- [ ] https://a.example/job/1 | Acme | Analyst | posted: 2026-09-01',
  '- [ ] https://b.example/job/2 | Beta | Manager',
  '- [x] https://c.example/job/3 | Gamma | Lead',
  '- [ ] local:jds/x.md | Delta | Director',
  '- [ ] https://a.example/job/1 | Acme | Analyst | duplicate',
  '',
  '## Processed',
  '',
  '- [ ] https://a.example/job/1 | Acme | in Processed, never touched',
  '',
].join('\n');

test('pendingPipelineUrls lists open Pending http(s) rows once each', () => {
  assert.deepEqual(pendingPipelineUrls(PIPELINE), ['https://a.example/job/1', 'https://b.example/job/2']);
});

test('planPendingExpiry closes only matching open Pending rows and keeps every line', () => {
  const { text, closed } = planPendingExpiry(PIPELINE, ['https://a.example/job/1', 'https://c.example/job/3'], '2026-11-04');
  assert.deepEqual(closed, ['https://a.example/job/1', 'https://a.example/job/1']);
  const lines = text.split('\n');
  assert.equal(lines.length, PIPELINE.split('\n').length);
  assert.equal(lines[4], '- [x] https://a.example/job/1 | Acme | Analyst | posted: 2026-09-01 | closed 2026-11-04');
  assert.equal(lines[5], '- [ ] https://b.example/job/2 | Beta | Manager');
  assert.equal(lines[6], '- [x] https://c.example/job/3 | Gamma | Lead');
  assert.equal(lines[12], '- [ ] https://a.example/job/1 | Acme | in Processed, never touched');
});

test('planPendingExpiry with no closed URLs returns the text unchanged', () => {
  const { text, closed } = planPendingExpiry(PIPELINE, [], '2026-11-04');
  assert.equal(text, PIPELINE);
  assert.deepEqual(closed, []);
});

test('a tab after ## still opens or closes the Pending section', () => {
  const text = [
    '##\tPending',
    '- [ ] https://a.example/job/1 | Acme',
    '##\tProcessed',
    '- [ ] https://b.example/job/2 | Beta',
    '',
  ].join('\n');
  assert.deepEqual(pendingPipelineUrls(text), ['https://a.example/job/1']);
});

test('a Pending URL the Skip writer rejects is not a liveness target', () => {
  const long = `https://jobs.example/${'a'.repeat(2048)}`;
  const text = `## Pending\n\n- [ ] ${long} | Acme | Analyst\n- [ ] https://b.example/job/2 | Beta | Manager\n`;
  assert.deepEqual(pendingPipelineUrls(text), ['https://b.example/job/2']);
});

// The Skip writer (applyInboxSkip) closes rows in the first Pending section
// only, like scan.mjs, sync-batch-input.mjs and the inbox. A row under a
// second Pending heading was checked and reported as closing, then left open.
test('only the first Pending section is swept, the one the Skip writer can close', () => {
  const text = [
    '## Pending',
    '- [ ] https://a.example/job/1 | Acme | Analyst',
    '',
    '## Processed',
    '- [x] https://c.example/job/3 | Gamma | Lead',
    '',
    '## Pendientes',
    '- [ ] https://b.example/job/2 | Beta | Manager',
    '',
  ].join('\n');
  assert.deepEqual(pendingPipelineUrls(text), ['https://a.example/job/1']);
  const { closed } = planPendingExpiry(text, ['https://a.example/job/1', 'https://b.example/job/2'], '2026-12-05');
  assert.deepEqual(closed, ['https://a.example/job/1']);
});

test('every URL the sweep lists is one the writer closes', () => {
  const text = '## Pending\n- [ ] https://a.example/job/1 | Acme\n## Pending\n- [ ] https://b.example/job/2 | Beta\n';
  const urls = pendingPipelineUrls(text);
  assert.deepEqual(planPendingExpiry(text, urls, '2026-12-05').closed, urls);
});

test('observed repost boards are blocked, employer boards are not', async () => {
  const { loadAggregatorDomains, checkAggregatorRepost } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);
  // Job boards sit in url-key's supplement (#8147), so the queue drops them
  // without the scan's repost warning.
  const { isAggregatorUrl } = await import(pathToFileURL(join(ROOT, 'url-key.mjs')).href);
  const map = loadAggregatorDomains();
  for (const url of [
    'https://www.builtinchicago.org/job/program-director/8765048',
    'https://source-mate.jobboardly.com/jobs/x',
    'https://talents.vaia.com/companies/acme/consultant-115023477/',
    'https://legalalphabet.com/job/director-job-at-crypto',
    'https://jobs.nodegree.com/x',
    'https://dev.capjeff.com/library/job/analyst',
    'https://www.ziprecruiter.ie/jobs/x',
    'https://www.simplyhired.ie/job/x',
    'https://symicorgroup.betterteam.com/x',
  ]) assert.ok(checkAggregatorRepost({ url }, map) || isAggregatorUrl(url), url);
  for (const url of [
    'https://jobs.example.com/en/job/x',
    'https://acme.wd12.myworkdayjobs.com/Acme/job/x',
    'https://www.linkedin.com/jobs/view/1',
    'https://www.indeed.com/viewjob?jk=1',
  ]) assert.equal(checkAggregatorRepost({ url }, map), null, url);
});
