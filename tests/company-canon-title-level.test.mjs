import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalCompany, companyKey } from '../lib/company-canon.mjs';
import { deriveTitleLevel } from '../lib/title-level.mjs';
import { salaryCells } from '../lib/offer-fields.mjs';

test('company: spelling, case, slug and legal-suffix variants share one canonical name', () => {
  for (const v of ['Bank of America', 'Bank of America, N.A.', 'bankofamerica', 'BankOfAmerica', 'bofa', 'bank of america']) {
    assert.equal(canonicalCompany(v), 'Bank of America', v);
  }
  assert.equal(canonicalCompany('Mars, Inc. (Mars Petcare)'), 'Mars');
  assert.equal(canonicalCompany('RSM US LLP'), 'RSM US');
  assert.equal(canonicalCompany('rsm'), 'RSM US');
  assert.equal(canonicalCompany('scotiabank'), 'Scotiabank (BNS)');
  assert.equal(canonicalCompany('m and t bank'), 'M&T Bank');
  assert.equal(canonicalCompany('Acme Holdings'), 'Acme Holdings');
  assert.equal(canonicalCompany(''), '');
  assert.equal(canonicalCompany(undefined), '');
});

test('company: idempotent and key is case/punctuation-insensitive', () => {
  for (const v of ['Chime Financial, Inc.', 'u s bank', 'U.S. Bank', 'ardenthealth', 'Wintrust Financial Corporation']) {
    assert.equal(canonicalCompany(canonicalCompany(v)), canonicalCompany(v), v);
  }
  assert.equal(companyKey('Acme, Inc.'), companyKey('ACME Inc'));
});

test('title level: the level word is split out, the title is untouched', () => {
  const cases = {
    'Chief Compliance Officer': 'C-Level', 'EVP, Operations': 'EVP', 'SVP Technology': 'SVP', 'Senior Vice President, AML': 'SVP',
    'AVP, Model Risk': 'AVP', 'Assistant Vice President - Fraud': 'AVP', 'Vice President, AML': 'VP', 'Head of AML Analytics': 'Head',
    'Senior Director of Compliance': 'Senior Director', 'Director, Transaction Monitoring': 'Director', 'Principal Data Scientist': 'Principal',
    'Senior Manager, AML Technology': 'Senior Manager', 'Manager, AML': 'Manager', 'Lead Engineer': 'Lead', 'Sr. Fraud Analyst': 'Sr',
    'Compliance Analyst III': 'III', 'Fraud Analyst II': 'II', 'Software Engineer I - Payments': 'I', 'Jr. Universal Banker': 'Jr',
    'Summer Intern': 'Intern', 'Teller': '', 'Universal Banker': '',
  };
  for (const [t, level] of Object.entries(cases)) assert.equal(deriveTitleLevel(t), level, t);
  assert.equal(deriveTitleLevel(''), '');
  assert.equal(deriveTitleLevel(null), '');
});

test('pay: an hourly-looking range is stored as annual; annual figures are untouched', () => {
  assert.deepEqual(salaryCells({ min: 22, max: 33, currency: 'usd' }), { salary_min: '45760', salary_max: '68640', salary_currency: 'USD' });
  assert.deepEqual(salaryCells({ min: 120000, max: 160000, currency: 'USD' }), { salary_min: '120000', salary_max: '160000', salary_currency: 'USD' });
});
