// Pay is the employer's posted figure, kept as posted. No confidence or
// reliability value, no guessed period or currency, and no derived number
// written back into a source record.
// Run: node --test tests/comp-posted-only.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

import * as compFields from '../lib/comp-fields.mjs';
import * as payRec from '../lib/pay-record.mjs';
import { salaryCells, payCells, payCellsForOffer } from '../lib/offer-fields.mjs';
import { SCAN_HISTORY_COLUMNS } from '../lib/scan-history-columns.mjs';
import { SALARY_COLUMNS } from '../tracker.mjs';
import { migrateScanHistoryText, migrateJdText } from '../migrate-records.mjs';
import { classifyComp } from '../rescore.mjs';

const {
  COMP_FIELDS, normalizeCompFields, normalizeSalary, parseCompText, writeCompFields, compFromReport, profileTarget,
} = compFields;
const { payRecord, NO_PAY, clearsFloor } = payRec;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf-8');
// A checkout without web/ has no web checks to run.
const HAS_WEB = existsSync(join(ROOT, 'web', 'src'));
const webComp = HAS_WEB ? await import(pathToFileURL(join(ROOT, 'web', 'src', 'lib', 'comp.mjs')).href) : null;

const POSTED = { comp_min: 150000, comp_max: 200000, comp_currency: 'USD', comp_period: 'year', comp_type: 'base', comp_source: 'jd_stated' };
const noConfidence = (obj, where) => {
  for (const k of Object.keys(obj || {})) assert.doesNotMatch(k, /confidence/i, `${where} carries ${k}`);
};

test('no pay field, record or column carries a confidence value', () => {
  assert.equal(COMP_FIELDS.includes('comp_confidence'), false);
  assert.equal('COMP_CONFIDENCES' in compFields, false);
  assert.equal('PAY_CONFIDENCES' in payRec, false);
  noConfidence(normalizeCompFields({ ...POSTED, comp_confidence: 'medium' }), 'normalizeCompFields');
  noConfidence(normalizeSalary(POSTED), 'normalizeSalary');
  noConfidence(payRecord(POSTED, { text: '$150,000 - $200,000' }), 'payRecord');
  noConfidence(NO_PAY, 'NO_PAY');
  noConfidence(payCells({ min: 100000, max: 120000, currency: 'USD' }), 'payCells');
  noConfidence(payCellsForOffer({ description: 'Pay: $100,000 - $120,000 per year' }), 'payCellsForOffer');
  for (const c of SALARY_COLUMNS) assert.doesNotMatch(c, /confidence/i, `tracker column ${c}`);
});

test('scan-history keeps the retired slot so positional rows still line up', () => {
  assert.equal(SCAN_HISTORY_COLUMNS.includes('pay_confidence'), false);
  assert.equal(SCAN_HISTORY_COLUMNS[27], 'retired_28');
  assert.equal(SCAN_HISTORY_COLUMNS[28], 'pay_raw');
  assert.equal(SCAN_HISTORY_COLUMNS.length, 31);
});

test('an old Machine Summary loses comp_confidence on rewrite; posted values stay', () => {
  const md = '# r\n\n## Machine Summary\n\n```yaml\ncompany: "X"\nadvertised_comp: "$150,000 - $200,000"\ncomp_min: 150000\ncomp_max: 200000\ncomp_currency: "USD"\ncomp_period: "year"\ncomp_type: "base"\ncomp_source: "jd_stated"\ncomp_confidence: "medium"\n```\n';
  const r = compFromReport(md);
  assert.equal(r.relabel, true);
  const out = writeCompFields(md, r.fields);
  assert.doesNotMatch(out, /comp_confidence/);
  assert.match(out, /comp_min: 150000\ncomp_max: 200000/);
});

test('a posted figure with no stated period is kept as posted, period null', () => {
  const p = parseCompText('$30.00-$35.00');
  assert.deepEqual([p.min, p.max, p.period], [30, 35, null]);
  assert.equal(parseCompText('$59 - $89 per hour').period, 'hour');
  const fields = { ...POSTED, comp_min: 30, comp_max: 35, comp_period: null };
  assert.equal(normalizeSalary(fields), null, 'no comparison value without a stated period');
  const rec = payRecord(fields, { text: '$30.00-$35.00' });
  assert.deepEqual([rec.pay_min, rec.pay_max, rec.period_original, rec.pay_usd_max], [30, 35, '', null]);
  assert.equal(clearsFloor(rec, 100000), null);
});

test('a stored period the posting text does not state is cleared on reprocess', () => {
  const md = '# r\n\n## Machine Summary\n\n```yaml\ncompany: "X"\nadvertised_comp: "$30.00-$35.00"\ncomp_min: 30\ncomp_max: 35\ncomp_currency: "USD"\ncomp_period: "hour"\ncomp_type: "base"\ncomp_source: "jd_stated"\n```\n';
  const r = compFromReport(md);
  assert.equal(r.relabel, true);
  assert.equal(r.fields.comp_period, null);
  assert.equal(r.fields.comp_min, 30);
});

test('a posted figure with no currency is kept, never assumed USD', () => {
  const fields = { ...POSTED, comp_currency: null };
  assert.equal(normalizeSalary(fields, { currency: 'USD' }), null);
  const rec = payRecord(fields, { text: '150k-200k' });
  assert.deepEqual([rec.pay_min, rec.pay_max, rec.pay_currency, rec.pay_usd_max], [150000, 200000, '', null]);
});

test('a converted figure carries its rate and date; the posted figure stays in its currency', () => {
  const n = normalizeSalary({ ...POSTED, comp_min: 100000, comp_max: 140000, comp_currency: 'CAD' }, { currency: 'USD' });
  assert.equal(n.fxRate, 0.72);
  const rec = payRecord({ ...POSTED, comp_min: 100000, comp_max: 140000, comp_currency: 'CAD' }, { text: 'C$100,000 - C$140,000', derivedOn: '2026-12-01' });
  assert.deepEqual([rec.pay_min, rec.pay_currency, rec.pay_usd_min, rec.pay_fx_rate, rec.pay_fx_date], [100000, 'CAD', 72000, 0.72, '2026-12-01']);
});

test('provider pay is stored as given: no x2080 on small figures', () => {
  assert.deepEqual(salaryCells({ min: 22, max: 33, currency: 'usd' }), { salary_min: '22', salary_max: '33', salary_currency: 'USD' });
  const c = payCells({ min: 22, max: 33, currency: 'USD' });
  assert.deepEqual([c.salary_min, c.salary_max, c.period_original, c.pay_raw], ['22', '33', '', '22-33 USD']);
  const h = payCellsForOffer({ description: 'Pay: $45.50 - $60 per hour' });
  assert.deepEqual([h.salary_min, h.salary_max, h.period_original], ['45.5', '60', 'hour']);
});

test('migrate-records restores posted provider pay and writes no derived value into a source record', () => {
  const row = (o) => SCAN_HISTORY_COLUMNS.map((c) => o[c] ?? '').join('\t');
  const header = SCAN_HISTORY_COLUMNS.join('\t');
  const raw = [header,
    row({ url: 'https://x.example/1', title: 'Teller', company: 'Acme', status: 'added', salary_min: '22', salary_max: '33', salary_currency: 'USD' }),
    row({ url: 'https://x.example/2', title: 'Teller', company: 'Acme', status: 'added', salary_min: '45760', salary_max: '68640', salary_currency: 'USD', pay_mid: '57200', period_original: 'hour', pay_source: 'employer careers API', retired_28: 'parsed with assumptions', pay_raw: '22-33 USD' }),
  ].join('\n') + '\n';
  const out = migrateScanHistoryText(raw).text.split('\n');
  const get = (line) => Object.fromEntries(SCAN_HISTORY_COLUMNS.map((c, i) => [c, line.split('\t')[i]]));
  const r1 = get(out[1]);
  assert.deepEqual([r1.salary_min, r1.salary_max, r1.period_original, r1.retired_28], ['22', '33', '', '']);
  const r2 = get(out[2]);
  assert.deepEqual([r2.salary_min, r2.salary_max, r2.period_original, r2.pay_mid, r2.retired_28], ['22', '33', '', '27.5', 'parsed with assumptions']);
  const jd = migrateJdText('---\nurl: "https://x.example/1"\ncompany: "Acme"\ntitle: "Teller"\nlocation: ""\nseniority: ""\nsalary_min: "22"\nsalary_max: "33"\nsalary_currency: "USD"\nsource: "x"\n---\n\nbody\n').text;
  assert.match(jd, /salary_min: "22"/);
  assert.doesNotMatch(jd, /pay_confidence|period_original: "hour"/);
});

test('comp bucket: posted max vs floor, posted mid vs target; nothing posted is unknown', () => {
  const profile = profileTarget({ currency: 'USD', minimum: '$150K', target_range: '$170K-$210K' });
  const row = (lo, hi) => ({ comp_low: lo, comp_high: hi, comp_mid: lo == null ? null : (lo + hi) / 2 });
  assert.equal(classifyComp(row(100000, 140000), profile), 'belowFloor');
  assert.equal(classifyComp(row(140000, 180000), profile), 'meetsFloor');
  assert.equal(classifyComp(row(180000, 220000), profile), 'aboveTarget');
  assert.equal(classifyComp(row(null, null), profile), 'unknown');
  assert.equal(classifyComp(row(180000, 220000), profileTarget(null)), 'noTarget');
});

test('mode text scores posted pay against the profile, with no market or reliability guess', () => {
  const files = ['modes/_shared.md', 'modes/oferta.md', 'modes/ofertas.md', 'modes/gambit.md', 'modes/scan.md', 'batch/batch-prompt.md'];
  for (const f of files) {
    const t = read(f);
    assert.doesNotMatch(t, /Salary vs market|top quartile|market median|1=below market|slightly below market|clearly below market/i, f);
    assert.doesNotMatch(t, /comp(?:ensation)? reliability/i, f);
    assert.doesNotMatch(t, /comp_confidence|pay_confidence|comp_estimate/, f);
    assert.doesNotMatch(t, /Estimated compensation|\bestimated\b[^.\n]{0,40}\b(?:pay|salary|comp|compensation)\b/i, f);
  }
  const prompt = read('batch/batch-prompt.md');
  assert.doesNotMatch(prompt, /jd_transparency_law \|/);
  for (const f of ['modes/_shared.md', 'batch/batch-prompt.md']) {
    const t = read(f);
    assert.match(t, /below the floor/i, f);
    assert.match(t, /compensation\.minimum/, f);
    assert.match(t, /target_range/, f);
  }
});

test('shortlist and all-in comp never fill a component the user did not give', () => {
  assert.doesNotMatch(read('shortlist.mjs'), /all_in_estimate|COMP_ESTIMATE_DEFAULTS|\(est\./);
  assert.doesNotMatch(read('all-in-comp.mjs'), /PKG\.estimate|DEFAULTS\b/);
  assert.doesNotMatch(read('lib/scoring-profile.mjs'), /DEFAULT_ESTIMATE|estimate_defaults/);
});

if (HAS_WEB) {
  test('web: no confidence on a range, no confidence filter, posted text without a comparison value', () => {
    assert.equal('CONFIDENCE_STEPS' in webComp, false);
    const r = webComp.payRange({ ...POSTED, salary_min: 150000, salary_max: 200000, salary_mid: 175000, salary_currency: 'USD', salary_confidence: 0.77, pay_confidence: 'exact posted' });
    noConfidence(r, 'payRange');
    assert.equal(webComp.payRange({ ...POSTED, comp_min: 30, comp_max: 35, comp_period: null }), null);
    const p = webComp.postedPay({ ...POSTED, comp_min: 30, comp_max: 35, comp_period: null, comp_cited: '$30.00-$35.00' });
    assert.deepEqual([p.min, p.max, p.currency, p.period, p.text], [30, 35, 'USD', null, '$30.00-$35.00']);
    assert.equal(webComp.postedPay({ comp_source: 'none' }), null);
    for (const f of ['web/src/components/salary-view.tsx', 'web/src/components/pipeline-view.tsx', 'web/src/components/pay-range.tsx', 'web/src/lib/comp-server.ts']) {
      assert.doesNotMatch(read(f), /confidence|\bConf\b/i, f);
    }
  });
}
