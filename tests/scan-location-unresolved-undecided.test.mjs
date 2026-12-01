import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLocationFilter } from '../scan.mjs';
import workday from '../providers/workday.mjs';

const filter = buildLocationFilter({ allow: ['Remote', 'Chicago', 'IL'] });
const JOB_URL = 'https://acme.wd12.myworkdayjobs.com/acme-jobs/job/Multi/X_JR1';

test('an unresolved count placeholder fails the filter, so scan.mjs must key on the flag', () => {
  assert.equal(filter('4 Locations', '', 'AML Analyst'), false);
});

test('enrichLocation flags a posting whose detail has no location', async () => {
  const job = { title: 'X', url: JOB_URL, location: '3 Locations' };
  await workday.enrichLocation(job, { fetchJson: async () => ({ jobPostingInfo: {} }) });
  assert.equal(job.locationUnresolved, true);
});

test('enrichLocation does not flag a posting it resolves', async () => {
  const job = { title: 'X', url: JOB_URL, location: '3 Locations' };
  await workday.enrichLocation(job, {
    fetchJson: async () => ({ jobPostingInfo: { location: 'IL Chicago', additionalLocations: [] } }),
  });
  assert.equal(job.locationUnresolved, undefined);
  assert.equal(job.location, 'IL Chicago');
});
