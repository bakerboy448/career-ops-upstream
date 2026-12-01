// tests/workflow-billing.test.mjs — keep GitHub Actions on this private fork at $0.
//
// Two things bill here: artifact storage past the account's shared pool, and
// GitHub-hosted runner minutes. So every upload-artifact step sets
// retention-days of 1 to 3, and every job a non-manual trigger can start runs
// on a self-hosted runner. A job whose `if:` limits it to another repository
// never gets a runner in this fork, so it is exempt.
//
// Run:  node --test tests/workflow-billing.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sep } from 'node:path';
import { load } from 'js-yaml';
import { ROOT } from './helpers.mjs';
import { trackedFiles } from '../lib/mjs-files.mjs';

const workflowFiles = trackedFiles(ROOT, (p) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(p.split(sep).join('/')));
const workflows = workflowFiles.map((abs) => ({ name: abs.split(sep).pop(), doc: load(readFileSync(abs, 'utf8')) }));

function uploadSteps(node, out = []) {
  if (Array.isArray(node)) {
    for (const item of node) uploadSteps(item, out);
  } else if (node && typeof node === 'object') {
    if (typeof node.uses === 'string' && node.uses.startsWith('actions/upload-artifact')) out.push(node);
    for (const value of Object.values(node)) uploadSteps(value, out);
  }
  return out;
}

function triggers(doc) {
  const on = doc.on ?? doc[true];
  if (typeof on === 'string') return [on];
  if (Array.isArray(on)) return on;
  return Object.keys(on ?? {});
}

const selfHosted = (runsOn) =>
  (Array.isArray(runsOn) && runsOn.includes('self-hosted')) ||
  (runsOn && typeof runsOn === 'object' && Array.isArray(runsOn.labels) && runsOn.labels.includes('self-hosted')) ||
  runsOn === 'self-hosted';

const ownRepo = 'bakerboy448/career-ops';
const pinnedElsewhere = (cond) => {
  const m = typeof cond === 'string' && cond.match(/github\.repository\s*==\s*'([^']+)'/);
  return Boolean(m) && m[1] !== ownRepo;
};

test('every artifact upload keeps it 1 to 3 days', () => {
  const offenders = [];
  for (const { name, doc } of workflows) {
    for (const step of uploadSteps(doc)) {
      const days = step.with?.['retention-days'];
      if (!(Number.isInteger(days) && days >= 1 && days <= 3)) {
        offenders.push(`${name}: ${step.name || step.uses} (retention-days: ${days ?? 'unset, repo default'})`);
      }
    }
  }
  assert.deepEqual(offenders, [], `set retention-days to 1-3 on: ${offenders.join(', ')}`);
});

test('only manual triggers may use a GitHub-hosted runner', () => {
  const offenders = [];
  for (const { name, doc } of workflows) {
    const auto = triggers(doc).filter((t) => t !== 'workflow_dispatch');
    if (auto.length === 0) continue;
    for (const [id, job] of Object.entries(doc.jobs ?? {})) {
      if (job.uses) continue;
      if (selfHosted(job['runs-on']) || pinnedElsewhere(job.if)) continue;
      offenders.push(`${name}: ${id} (runs-on ${JSON.stringify(job['runs-on'])}, triggers ${auto.join('/')})`);
    }
  }
  assert.deepEqual(offenders, [], `use a self-hosted runner for: ${offenders.join(', ')}`);
});
