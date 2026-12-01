import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildCompanyTable, canonicalCompany, companyKey, useCompanyAliases } from '../lib/company-canon.mjs';
import { deriveTitleLevel } from '../lib/title-level.mjs';
import { salaryCells } from '../lib/offer-fields.mjs';

const portals = path.join(mkdtempSync(path.join(tmpdir(), 'co-canon-')), 'portals.yml');
writeFileSync(portals, 'company_aliases:\n  Example Bank of Springfield: [ebos, examplebank]\n  "Globex (Global Exports)": []\n  A&B Trust: [a and b]\n');
process.env.CAREER_OPS_PORTALS = portals;
useCompanyAliases();

test('company: spelling, case, slug and legal-suffix variants share one canonical name', () => {
  for (const v of ['Example Bank of Springfield', 'Example Bank of Springfield, N.A.', 'examplebankofspringfield', 'ebos', 'ExampleBank']) {
    assert.equal(canonicalCompany(v), 'Example Bank of Springfield', v);
  }
  assert.equal(canonicalCompany('Acme, Inc. (Acme Widgets)'), 'Acme');
  assert.equal(canonicalCompany('globex'), 'Globex (Global Exports)');
  assert.equal(canonicalCompany('a and b trust'), 'A&B Trust');
  assert.equal(canonicalCompany('Acme Holdings'), 'Acme Holdings');
  assert.equal(canonicalCompany(''), '');
  assert.equal(canonicalCompany(undefined), '');
});

test('company: no aliases means suffix cleanup only', () => {
  assert.equal(buildCompanyTable(undefined).size, 0);
  assert.equal(buildCompanyTable(['not', 'a', 'map']).size, 0);
});

test('company: idempotent and key is case/punctuation-insensitive', () => {
  for (const v of ['Acme Financial, Inc.', 'e b o s', 'acmehealth', 'Globex, LLC']) {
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
  assert.deepEqual(salaryCells({ min: 22, max: 33, currency: 'usd' }), { salary_min: '22', salary_max: '33', salary_currency: 'USD' });
  assert.deepEqual(salaryCells({ min: 120000, max: 160000, currency: 'USD' }), { salary_min: '120000', salary_max: '160000', salary_currency: 'USD' });
});
