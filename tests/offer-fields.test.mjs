import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveSeniority, deriveWorkMode, salaryCells, payCellsForOffer } from '../lib/offer-fields.mjs';

test('work mode: provider-stated workplaceType wins', () => {
  assert.equal(deriveWorkMode({ workplaceType: 'Hybrid', location: 'Remote' }), 'hybrid');
  assert.equal(deriveWorkMode({ workplaceType: 'On-site', location: 'Remote - USA' }), 'onsite');
  assert.equal(deriveWorkMode({ workplaceType: 'Remote' }), 'remote');
});

test('work mode: location and title text', () => {
  assert.equal(deriveWorkMode({ location: 'Remote - USA', title: 'Analyst' }), 'remote');
  assert.equal(deriveWorkMode({ location: 'Chicago, IL', title: 'Compliance Analyst (Remote)' }), 'remote');
  assert.equal(deriveWorkMode({ location: 'Chicago (Hybrid)', title: 'Analyst' }), 'hybrid');
  assert.equal(deriveWorkMode({ location: 'Remote or Hybrid - Chicago', title: 'Analyst' }), 'hybrid');
  assert.equal(deriveWorkMode({ location: 'Austin, TX - On-site', title: 'Analyst' }), 'onsite');
});

test('work mode: negated and compound uses of "remote" are not remote', () => {
  assert.equal(deriveWorkMode({ location: 'Not remote - Dallas', title: 'Analyst' }), '');
  assert.equal(deriveWorkMode({ location: 'Denver', title: 'Remote Sensing Engineer' }), '');
  assert.equal(deriveWorkMode({ location: 'Denver', title: 'Remote Monitoring Analyst' }), '');
});

test('work mode: description phrases only count when explicit', () => {
  assert.equal(deriveWorkMode({ location: 'Chicago', title: 'A', description: 'This is a remote position open in the US.' }), 'remote');
  assert.equal(deriveWorkMode({ location: 'Chicago', title: 'A', description: 'We offer a hybrid work schedule, 3 days in office.' }), 'hybrid');
  assert.equal(deriveWorkMode({ location: 'Chicago', title: 'A', description: 'Benefits include remote learning stipends.' }), '');
});

test('work mode: nothing stated is empty, bad input is empty', () => {
  assert.equal(deriveWorkMode({ location: 'Chicago, IL', title: 'Analyst' }), '');
  assert.equal(deriveWorkMode(null), '');
  assert.equal(deriveWorkMode({ location: 42, title: {} }), '');
});

test('seniority follows classifyTier and is empty without a title', () => {
  assert.equal(deriveSeniority('Senior BSA Analyst'), 'senior');
  assert.equal(deriveSeniority('Junior Analyst'), 'entry');
  assert.equal(deriveSeniority('Compliance Intern'), 'intern');
  assert.equal(deriveSeniority('Analyst'), 'mid');
  assert.equal(deriveSeniority(''), '');
  assert.equal(deriveSeniority(undefined), '');
});

test('salary cells: range, one-sided, currency, junk', () => {
  assert.deepEqual(salaryCells({ min: 120000.4, max: 160000, currency: 'usd' }),
    { salary_min: '120000', salary_max: '160000', salary_currency: 'USD' });
  assert.deepEqual(salaryCells({ max: 90000 }), { salary_min: '', salary_max: '90000', salary_currency: '' });
  const empty = { salary_min: '', salary_max: '', salary_currency: '' };
  assert.deepEqual(salaryCells({ min: 0, max: 0, currency: 'USD' }), empty);
  assert.deepEqual(salaryCells({ min: '100', max: NaN }), empty);
  assert.deepEqual(salaryCells(undefined), empty);
});

test('payCellsForOffer: a range the description states is saved verbatim', () => {
  const c = payCellsForOffer({ description: 'Base pay range: $185,000 - $245,000 per year plus bonus.' });
  assert.equal(c.salary_min, '185000');
  assert.equal(c.salary_max, '245000');
  assert.equal(c.salary_currency, 'USD');
  assert.equal(c.pay_raw, '$185,000 - $245,000 per year');
  assert.equal(c.pay_source, 'posted range in the JD');
  assert.equal(c.pay_confidence, 'exact posted');
});

test('payCellsForOffer: hourly text is flagged and annualised, raw text kept', () => {
  const c = payCellsForOffer({ description: 'Pay: $45.50 - $60 per hour' });
  assert.equal(c.period_original, 'hour');
  assert.equal(c.pay_confidence, 'parsed with assumptions');
  assert.equal(c.pay_raw, '$45.50 - $60 per hour');
});

test('payCellsForOffer: the structured provider salary wins over description text', () => {
  const c = payCellsForOffer({ salary: { min: 100000, max: 120000, currency: 'USD' }, description: '$1 - $2' });
  assert.equal(c.pay_source, 'employer careers API');
  assert.equal(c.salary_min, '100000');
});

test('payCellsForOffer: no stated range means empty pay, never an estimate', () => {
  for (const description of ['', 'Competitive salary and equity.', '5-10 years of experience, 2020-2024 roadmap', '$10 million budget']) {
    const c = payCellsForOffer({ description });
    assert.equal(c.salary_min, '');
    assert.equal(c.pay_raw, '');
    assert.equal(c.pay_source, '');
  }
});
