// Pay is only what the posting states. An estimated, market or model figure
// is not pay data: it must never be produced, stored, counted or shown.
// Run: node --test tests/no-estimated-pay.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

import {
  compFromReport, normalizeCompFields, normalizeSalary, SOURCE_LABELS,
} from '../lib/comp-fields.mjs';
import { payRecord, PAY_SOURCES, PAY_CONFIDENCES } from '../lib/pay-record.mjs';
import { compDeltaFor } from '../rescore.mjs';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// A checkout without web/ skips the web checks.
const HAS_WEB = existsSync(join(ROOT, 'web', 'src'));
const webComp = HAS_WEB ? await import(pathToFileURL(join(ROOT, 'web', 'src', 'lib', 'comp.mjs')).href) : null;
const webTest = HAS_WEB ? test : test.skip;
const read = (p) => readFileSync(join(ROOT, p), 'utf-8');

const ESTIMATE = {
  comp_min: 150000, comp_max: 200000, comp_currency: 'USD', comp_period: 'year',
  comp_type: 'base', comp_source: 'estimate', comp_confidence: 'low',
};

function report({ comp = '', adv = 'null', blockD = '' } = {}) {
  return `# Eval\n\n## Machine Summary\n\n\`\`\`yaml\ncompany: "X"\nrole: "Y"\nscore: 4.0\nadvertised_comp: ${adv}\n${comp}\`\`\`\n\n## D) Comp\n\n${blockD}\n\n## E) Next\n`;
}

const MARKET_TEXTS = [
  'The JD states no salary figure.\n\nGlassdoor estimates a total pay range of $95K-$110K for the title.',
  'No figure posted. Levels.fyi median $140K-$190K for peers.',
  'Market data suggests $120,000 - $150,000 typical for this level.',
  'Estimated range (no posting figure): $100K-$130K.',
];

test('no code path derives an estimate from report text', () => {
  for (const blockD of MARKET_TEXTS) {
    const r = compFromReport(report({ blockD }));
    assert.notEqual(r.fields?.comp_source, 'estimate', blockD);
    if (r.fields) assert.equal(r.fields.comp_min, null, blockD);
  }
});

test('a stored estimate reads as not posted everywhere', () => {
  const n = normalizeCompFields(ESTIMATE);
  assert.equal(n.comp_source, 'none');
  assert.equal(n.comp_min, null);
  assert.equal(n.comp_max, null);
  assert.equal(normalizeSalary(ESTIMATE), null);
  assert.equal(payRecord(ESTIMATE, { text: '' }), null);
  assert.equal(compDeltaFor('aboveTarget', ESTIMATE), compDeltaFor('unknown', {}));
});

test('a stored estimate with nothing posted is cleared on reprocess', () => {
  const comp = Object.entries(ESTIMATE).map(([k, v]) => `${k}: ${JSON.stringify(v)}\n`).join('');
  const r = compFromReport(report({ comp }));
  assert.equal(r.clearedEstimate, true);
  assert.equal(r.relabel, true);
  assert.equal(r.fields.comp_source, 'none');
  assert.equal(r.fields.comp_min, null);
});

test('posted pay is kept: hourly x 2080 and OTE base split still apply', () => {
  const posted = { ...ESTIMATE, comp_source: 'jd_stated', comp_confidence: 'high' };
  assert.equal(normalizeSalary(posted).min, 150000);
  assert.equal(normalizeSalary({ ...posted, comp_min: 50, comp_max: 60, comp_period: 'hour' }).min, 50 * 2080);
  assert.equal(normalizeSalary({ ...posted, comp_type: 'ote' }, { text: '60% base / 40% commission' }).min, 90000);
});

webTest('web payRange, analytics and salary stats leave estimates out', () => {
  assert.equal(webComp.payRange(ESTIMATE), null);
  assert.equal(webComp.payRange({ ...ESTIMATE, salary_min: 150000, salary_max: 200000, salary_mid: 175000 }), null);
  const profile = webComp.profileComp({ target_range: '$150K-200K', currency: 'USD', minimum: '$160K' });
  const rows = [
    { id: 1, score: '4.0/5', ...ESTIMATE, comp_source: 'jd_stated' },
    { id: 2, score: '4.0/5', ...ESTIMATE },
  ];
  const a = webComp.compAnalytics(rows, profile);
  assert.equal(a.withPay, 1);
  assert.equal(a.noPay, 1);
  assert.equal('estimate' in a.bySource, false);
  const v = webComp.salaryView(rows, profile);
  assert.equal(v.counts.withPay, 1);
  assert.deepEqual(v.rows.map((r) => r.id), ['1']);
  assert.equal(Object.values(webComp.SOURCE_FILTERS).some((s) => s.includes('estimate') && s.includes('jd_stated')), false);
});

test('no label or source value presents an estimate as pay', () => {
  for (const label of Object.values(SOURCE_LABELS)) assert.doesNotMatch(label, /estimat/i);
  if (HAS_WEB) {
    for (const label of Object.values(webComp.SOURCE_LABELS)) assert.doesNotMatch(label, /estimat/i);
    assert.equal(webComp.SOURCE_BADGES.estimate, undefined);
  }
  for (const v of [...PAY_SOURCES, ...PAY_CONFIDENCES]) assert.doesNotMatch(v, /estimat/i);
});

test('UI text and the scoring prompt never offer estimated pay', () => {
  for (const f of (HAS_WEB ? [
    'web/src/components/salary-view.tsx',
    'web/src/components/pay-range.tsx',
    'web/src/components/analytics-view.tsx',
    'web/src/app/analytics/page.tsx',
  ] : [])) {
    const src = read(f);
    assert.doesNotMatch(src, /estimates? only where|estimate: no range|Posted \/ est|"estimate"|posted or estimated/i, f);
  }
  const prompt = read('batch/batch-prompt.md');
  assert.doesNotMatch(prompt, /`estimate` for a Block D/);
  assert.doesNotMatch(prompt, /Market estimates are for postings with no range/);
  assert.doesNotMatch(prompt, /WebSearch for salary bands/);
  assert.match(prompt, /Never write `comp_source: "estimate"`/);
  for (const f of ['modes/_shared.md', 'modes/oferta.md']) {
    assert.doesNotMatch(read(f), /Market estimates are for postings with no range/, f);
  }
});
