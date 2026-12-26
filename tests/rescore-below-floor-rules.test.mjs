import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreRow } from '../rescore.mjs';
import { resolveRules, DEFAULT_WEIGHTS } from '../lib/scoring-profile.mjs';

const weights = { ...DEFAULT_WEIGHTS, seniority: { seniorOrLead: 0.3, belowFloorGrind: -0.5, unknown: 0.0 } };
const rules = resolveRules({ rules: { below_floor_title: '\\b(Junior|Intern)\\b', below_floor_signal: 'below.*floor' } });
const below = (row) => scoreRow({ role: 'Analyst', archetype: '', ...row }, weights, rules).reasons.some((r) => r.startsWith('seniority belowFloorGrind'));

test('a degree gate or experience gate written as seniority_mismatch does not dock the score', () => {
  assert.equal(below({ discard_reasons: ['seniority_mismatch: requires a master\'s degree'] }), false);
  assert.equal(below({ discard_reasons: ['downlevel: 8+ years required'] }), false);
});

test('a below_floor_title match still docks the score', () => {
  assert.equal(below({ role: 'Junior Analyst' }), true);
});

test('a below_floor_signal match in the hard stops still docks the score', () => {
  assert.equal(below({ hard_stops: ['role is below the comp floor'] }), true);
});
