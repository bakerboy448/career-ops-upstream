// Built In answers HTTP 200 with the posting shell and Apply controls after
// removal; the only signal is the "Sorry, this job was removed" banner.
import { pass, fail } from './helpers.mjs';
import { classifyLiveness } from '../liveness-core.mjs';

console.log('\nliveness-core - Built In removed postings classify as expired');

const run = (url, bodyText) => classifyLiveness({
  status: 200, requestedUrl: url, finalUrl: url, bodyText, applyControls: ['Apply'],
}).result;

const shapes = [
  ['https://www.builtinchicago.org/job/bsa-aml-program-director/8765048',
    'Sorry, this job was removed at 01:12 a.m. (CST) on Thursday, Apr 23, 2026\nBSA/AML Program Director\nApply'],
  ['https://www.builtinchicago.org/job/aml-analytics-senior-manager/8408034',
    'Sorry, this job was removed at 03:13 a.m. (CST) on Tuesday, May 19, 2026\nAML Analytics Senior Manager\nApply'],
  ['https://www.builtinchicago.org/job/senior-manager-us-aml-advisory/8455129',
    'Sorry, this job was removed\nSenior Manager, US AML Advisory\nApply'],
];
for (const [url, body] of shapes) {
  run(url, body) === 'expired' ? pass(`removed banner -> expired (${url.split('/').pop()})`) : fail(`removed banner still active (${url})`);
}

run('https://www.builtinchicago.org/job/live/1', 'Senior Analyst. You will own the roadmap and lead delivery across teams. Apply now.') === 'active'
  ? pass('live posting stays active')
  : fail('live posting regressed');
