// tests/comp-fields.test.mjs — structured pay range (comp_* Machine Summary keys).
//
// Covers: parsing the comp_* block a scorer emits, the deterministic backfill
// parser on real-shaped report snippets, the backfill script's dry-run/apply
// behaviour, and the applications.db column migration running idempotently.
import { pass, fail, warn } from './helpers.mjs';
import { join } from 'path';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'fs';
import { tmpdir } from 'os';

console.log('\ncomp-fields — structured pay range');

const {
  COMP_FIELDS, readMachineSummary, normalizeCompFields, parseCompText,
  compFromReport, writeCompFields, normalizeSalary,
} = await import(new URL('../lib/comp-fields.mjs', import.meta.url).href);

function check(cond, msg) { if (cond) pass(msg); else fail(msg); }

function report({ adv = 'null', comp = '', blockD = '' } = {}) {
  return `# Evaluation: Acme — Analyst

**Score:** 3.5/5

---

## Machine Summary

\`\`\`yaml
company: "Acme"
role: "Analyst"
score: 3.5
advertised_comp: ${adv}
${comp}risk_level: "Low"
\`\`\`

## A) Role Summary

Role text.

## D) Compensation and Demand

${blockD}

## E) Personalization Plan

Plan.
`;
}

// ── 1. Parsing an emitted block ─────────────────────────────────────

const emitted = report({
  adv: '"$150K-$200K"',
  comp: 'comp_min: 150000\ncomp_max: 200000\ncomp_currency: "USD"\ncomp_period: "year"\ncomp_type: "base"\ncomp_source: "jd_stated"\ncomp_confidence: "high"\n',
});
const f = normalizeCompFields(readMachineSummary(emitted));
check(f && f.comp_min === 150000 && f.comp_max === 200000 && f.comp_currency === 'USD'
  && f.comp_period === 'year' && f.comp_type === 'base' && f.comp_source === 'jd_stated'
  && f.comp_confidence === 'high', 'emitted comp_* block parses to all seven fields');

const bad = normalizeCompFields({ comp_source: 'JD_STATED', comp_min: '200,000', comp_max: 150000, comp_period: 'weekly', comp_currency: 'usd', comp_type: 'bonus' });
check(bad && bad.comp_source === 'jd_stated' && bad.comp_min === 150000 && bad.comp_max === 200000
  && bad.comp_period === null && bad.comp_type === null && bad.comp_currency === 'USD',
'invalid enums become null, swapped bounds are reordered, case is normalized');

check(normalizeCompFields({ advertised_comp: '$1' }) === null, 'a summary with no comp_source is not structured (null)');
const none = normalizeCompFields({ comp_source: 'none', comp_min: 5, comp_currency: 'USD' });
check(none && none.comp_source === 'none' && COMP_FIELDS.filter((k) => k !== 'comp_source').every((k) => none[k] === null),
  'comp_source none forces every other field to null');

const plain = report({ adv: '"$150K-$200K"' });
const written = writeCompFields(plain, { comp_min: 150000, comp_max: 200000, comp_currency: 'USD', comp_period: 'year', comp_type: 'base', comp_source: 'jd_stated', comp_confidence: 'high' });
const reread = normalizeCompFields(readMachineSummary(written));
check(reread && reread.comp_min === 150000 && /advertised_comp: "\$150K-\$200K"\ncomp_min: 150000\n/.test(written),
  'writeCompFields inserts the block after advertised_comp and round-trips');
check(writeCompFields(written, { ...reread, comp_max: 210000 }).match(/^comp_max:/gm).length === 1,
  'writeCompFields replaces existing comp_* lines instead of duplicating them');
check(writeCompFields('# no summary here\n', reread) === null, 'writeCompFields returns null without a Machine Summary fence');

// ── 2. Backfill parser on real-shaped snippets ──────────────────────

const cases = [
  { name: 'range with cents', md: report({ adv: '"$122,290.00 - $209,640.00"' }),
    want: { comp_min: 122290, comp_max: 209640, comp_currency: 'USD', comp_period: 'year', comp_type: 'base', comp_source: 'jd_stated', comp_confidence: 'high' } },
  { name: 'hourly', md: report({ adv: '"$59 - $89 per hour"' }),
    want: { comp_min: 59, comp_max: 89, comp_period: 'hour', comp_source: 'jd_stated' } },
  { name: '"$150K-$200K"', md: report({ adv: '"$150K-$200K"' }),
    want: { comp_min: 150000, comp_max: 200000, comp_currency: 'USD' } },
  { name: '"150,000 - 200,000 USD"', md: report({ adv: '"150,000 - 200,000 USD"' }),
    want: { comp_min: 150000, comp_max: 200000, comp_currency: 'USD' } },
  { name: '"$180-240K" (K on upper bound only)', md: report({ adv: '"$180-240K"' }),
    want: { comp_min: 180000, comp_max: 240000 } },
  { name: 'multi-band per state', md: report({ adv: '"$164,000 - $224,000 (all other U.S. states); $185,000 - $245,000 (CA, WA, NY, NJ, CT)"' }),
    want: { comp_min: 164000, comp_max: 245000, comp_confidence: 'high' } },
  { name: 'monthly annualised', md: report({ adv: '"$2,000/month USD to start"' }),
    want: { comp_min: 24000, comp_max: 24000, comp_period: 'year', comp_confidence: 'high' } },
  { name: 'base + incentive stays base', md: report({ adv: '"$33,770.00 to $170,000.00 base + ~50% sales incentive"' }),
    want: { comp_min: 33770, comp_max: 170000, comp_type: 'base' } },
  { name: 'OTE', md: report({ adv: '"$120K-$160K OTE"' }),
    want: { comp_type: 'ote' } },
  { name: 'pay-transparency law', md: report({ adv: '"$100,800.00 - $151,200.00"', blockD: '- **Advertised range:** $100,800.00 - $151,200.00 (required by New York pay-transparency law)' }),
    want: { comp_min: 100800, comp_source: 'jd_stated' } },
  { name: 'market estimate in Block D', md: report({ blockD: 'The JD states no salary figure.\n\nGlassdoor estimates a total pay range of $95K-$110K for the title.' }),
    status: 'none', want: { comp_source: 'none', comp_min: null, comp_max: null } },
  { name: "candidate's target is not the job's range", md: report({ blockD: "No advertised figure. This sits below the candidate's $180K-240K TC target." }),
    status: 'none' },
  { name: 'missing range', md: report({ blockD: 'The JD states no salary figure. Compensation reliability: Unknown.' }),
    status: 'none', want: { comp_source: 'none', comp_min: null, comp_max: null } },
  { name: 'two different market ranges are not pay', md: report({ blockD: 'Glassdoor lists $100K-$130K.\n\nLevels.fyi lists $140K-$190K.' }),
    status: 'none', want: { comp_source: 'none', comp_min: null } },
  { name: 'range with unclear attribution', md: report({ blockD: 'Range $100K-$130K mentioned in an old thread.' }),
    status: 'ambiguous' },
  { name: 'DOE advertised_comp is no figure, not an ambiguity', md: report({ adv: '"competitive"' }),
    status: 'none', want: { comp_source: 'none', comp_min: null } },
  { name: '"DOE" advertised_comp', md: report({ adv: '"DOE"' }),
    status: 'none' },
  { name: 'non-numeric, non-DOE advertised_comp', md: report({ adv: '"see posting"' }),
    status: 'ambiguous' },
  // Real advertised_comp strings from scored reports (2026-10 corpus).
  { name: 'real: hourly words on both bounds', md: report({ adv: '"$17.25 hourly – $28 hourly"' }),
    want: { comp_min: 17.25, comp_max: 28, comp_period: 'hour', comp_confidence: 'high' } },
  { name: 'real: bare dollar range with no period is hourly', md: report({ adv: '"$30.00-$35.00"' }),
    want: { comp_min: 30, comp_max: 35, comp_period: 'hour', comp_confidence: 'high' } },
  { name: 'real: ISO code before each bound', md: report({ adv: '"USD 101,120.00 - USD 139,040.00"' }),
    want: { comp_min: 101120, comp_max: 139040, comp_currency: 'USD', comp_period: 'year' } },
  { name: 'real: ISO code after each bound', md: report({ adv: '"136,000.00 USD - 170,000.00 USD"' }),
    want: { comp_min: 136000, comp_max: 170000, comp_currency: 'USD' } },
  { name: 'real: ISO code and $ before each bound, /Year', md: report({ adv: '"USD $60,000 - USD $75,000/Year"' }),
    want: { comp_min: 60000, comp_max: 75000, comp_period: 'year' } },
  { name: 'real: "and up to" range', md: report({ adv: '"$139,000.00 and up to $193,000.00 (base)"' }),
    want: { comp_min: 139000, comp_max: 193000, comp_type: 'base' } },
  { name: 'real: zloty', md: report({ adv: '"zł120,200.00 - zł190,000.00"' }),
    want: { comp_min: 120200, comp_max: 190000, comp_currency: 'PLN' } },
  { name: 'real: forint', md: report({ adv: '"Ft35,000,000.00 - Ft79,200,000.00"' }),
    want: { comp_min: 35000000, comp_max: 79200000, comp_currency: 'HUF' } },
  { name: 'real: CA$ with K', md: report({ adv: '"CA$190K – CA$230K"' }),
    want: { comp_min: 190000, comp_max: 230000, comp_currency: 'CAD' } },
  { name: '401(k) is not $401K', md: report({ adv: '"$120,000, 401(k) match"' }),
    want: { comp_min: 120000, comp_max: 120000 } },
  { name: '"up to" is a ceiling only', md: report({ adv: '"Up to $150K"' }),
    want: { comp_min: null, comp_max: 150000, comp_confidence: 'high' } },
  { name: '"$150K+" is a floor only', md: report({ adv: '"$150K+"' }),
    want: { comp_min: 150000, comp_max: null } },
  { name: 'weekly annualised', md: report({ adv: '"$1,200 per week"' }),
    want: { comp_min: 62400, comp_max: 62400, comp_period: 'year' } },
  { name: 'daily annualised', md: report({ adv: '"£500/day"' }),
    want: { comp_min: 130000, comp_currency: 'GBP', comp_period: 'year' } },
];

for (const c of cases) {
  const r = compFromReport(c.md);
  const wantStatus = c.status ?? 'parsed';
  const mismatches = Object.entries(c.want ?? {}).filter(([k, v]) => r.fields?.[k] !== v)
    .map(([k, v]) => `${k}=${r.fields?.[k]} (want ${v})`);
  check(r.status === wantStatus && mismatches.length === 0,
    `backfill: ${c.name} -> ${wantStatus}${mismatches.length ? ' — ' + mismatches.join(', ') : ''}${r.status !== wantStatus ? ` (got ${r.status})` : ''}`);
}

check(compFromReport(emitted).status === 'structured', 'backfill leaves a report with comp_source alone');
check(parseCompText('no numbers here') === null && parseCompText(null) === null, 'parseCompText returns null without a pay figure');

// ── 3. Backfill script: dry-run writes nothing, apply is idempotent ─

// ── 2b. Pay-transparency postings are the primary source ────────────

// Real-format postings. Each must come back posted, high, with its own min/max.
const ilPosting = report({
  adv: '"$98,000.00 - $163,000.00"',
  blockD: '- **Advertised range:** $98,000.00 - $163,000.00 (Chicago, IL; disclosed under the Illinois Equal Pay Act pay-transparency requirement)',
});
const il = compFromReport(ilPosting);
check(il.status === 'parsed' && il.fields.comp_min === 98000 && il.fields.comp_max === 163000
  && il.fields.comp_source === 'jd_stated' && il.fields.comp_confidence === 'high' && il.evidence[0] === '$98,000.00 - $163,000.00',
  `IL posting "$X - $Y" -> posted range, high, cited text kept (${JSON.stringify(il)})`);
const caPosting = report({ adv: '"$145,000-$205,000 base salary (CA, WA, NY, NJ, CT) plus annual bonus target of 15% and equity"' });
const ca = compFromReport(caPosting);
const caNorm = normalizeSalary(ca.fields, { text: '$145,000-$205,000 base salary (CA, WA, NY, NJ, CT) plus annual bonus target of 15% and equity' });
check(ca.status === 'parsed' && ca.fields.comp_min === 145000 && ca.fields.comp_max === 205000 && ca.fields.comp_type === 'base'
  && ca.fields.comp_confidence === 'high' && caNorm.min === 145000 && caNorm.max === 205000 && caNorm.basis === 'base' && caNorm.confidence === 1,
  'CA posting with range plus bonus text -> base range as posted; the bonus is not folded in or used to discount it');
const hrPosting = report({ adv: '"$18.75 - $35.75 per hour"' });
const hr = compFromReport(hrPosting);
const hrNorm = normalizeSalary(hr.fields, { text: '$18.75 - $35.75 per hour' });
check(hr.fields.comp_period === 'hour' && hr.fields.comp_confidence === 'high' && hrNorm.min === 39000 && hrNorm.max === 74360
  && hrNorm.flags.includes('hourly') && hrNorm.flags.includes('wide_range') && hrNorm.confidence === 1,
  `hourly posting -> annualised at 2080 h, wide range shown and flagged, not discounted (${JSON.stringify(hrNorm)})`);

// A posted range beats a recorded estimate or none (aj 2154-onepay: advertised
// "$130K – $160K • Offers Equity" but comp_source "none").
const missed = report({ adv: '"$130K – $160K • Offers Equity"', comp: 'comp_source: "none"\n' });
const missedR = compFromReport(missed);
check(missedR.status === 'parsed' && missedR.fields.comp_min === 130000 && missedR.fields.comp_source === 'jd_stated',
  'a posted advertised_comp replaces a recorded comp_source none');
const estOverPosted = report({
  adv: '"$120,000 - $150,000"',
  comp: 'comp_min: 160000\ncomp_max: 190000\ncomp_currency: "USD"\ncomp_period: "year"\ncomp_type: "total"\ncomp_source: "estimate"\ncomp_confidence: "low"\n',
});
const eop = compFromReport(estOverPosted);
check(eop.status === 'parsed' && eop.fields.comp_min === 120000 && eop.fields.comp_max === 150000 && eop.fields.comp_source === 'jd_stated',
  'a posted range replaces a market estimate the scorer wrote instead');
check(compFromReport(report({ blockD: 'No figure posted. Glassdoor estimates $95K-$110K.' })).fields.comp_source === 'none',
  'a market figure is never pay: nothing posted means comp_source none');
const estOnly = report({ comp: 'comp_min: 160000\ncomp_max: 190000\ncomp_currency: "USD"\ncomp_period: "year"\ncomp_type: "total"\ncomp_source: "estimate"\ncomp_confidence: "low"\n' });
const eo = compFromReport(estOnly);
check(eo.status === 'structured' && eo.relabel && eo.clearedEstimate && eo.fields.comp_source === 'none' && eo.fields.comp_min === null,
  'a recorded estimate with nothing posted is cleared to none');

// ── 3. Normalisation to annual base ─────────────────────────────────

const {
  profileTarget, compFromAts, atsOutranks, baseShare, HOURS_PER_YEAR,
} = await import(new URL('../lib/comp-fields.mjs', import.meta.url).href);
const F = (over = {}) => ({ comp_min: 150000, comp_max: 200000, comp_currency: 'USD', comp_period: 'year', comp_type: 'base', comp_source: 'jd_stated', comp_confidence: 'high', ...over });

const n1 = normalizeSalary(F());
check(n1.min === 150000 && n1.max === 200000 && n1.mid === 175000 && n1.currency === 'USD' && n1.basis === 'base'
  && n1.posted && n1.confidence === 1 && n1.label === 'posted (pay-transparency)' && !n1.converted,
  `a posted range normalises unchanged, labelled posted, confidence 1 (${JSON.stringify(n1)})`);
const nLow = normalizeSalary(F({ comp_confidence: 'low', comp_source: 'jd_transparency_law' }));
check(nLow.confidence === 1 && nLow.posted, 'a posted range is never discounted, whatever comp_confidence the scorer wrote');
const n2 = normalizeSalary(F({ comp_min: 59, comp_max: 89, comp_period: 'hour' }));
check(HOURS_PER_YEAR === 2080 && n2.min === 59 * 2080 && n2.max === 89 * 2080 && n2.flags.includes('hourly'),
  'hourly is annualised at 2080 h');
const n3 = normalizeSalary(F({ comp_currency: 'CAD', comp_min: 100000, comp_max: 120000 }), { currency: 'USD', fxRates: { CAD: 0.7 } });
check(n3.min === 70000 && n3.max === 84000 && n3.converted && n3.sourceCurrency === 'CAD' && n3.flags.includes('converted') && n3.confidence === 1,
  'foreign currency converts with the profile fx_rates override, flagged, not discounted');
const n3b = normalizeSalary(F({ comp_currency: 'EUR' }), { currency: 'USD' });
check(n3b && n3b.converted && n3b.min > 150000, 'foreign currency falls back to the built-in FX table');
check(normalizeSalary(F({ comp_currency: 'XYZ' })) === null, 'an unknown currency cannot be normalised (null, not a guess)');
const n4 = normalizeSalary(F({ comp_type: 'ote', comp_min: 200000, comp_max: 200000 }), { text: 'OTE $200K (60% Base + 40% Commission)' });
check(n4.min === 120000 && n4.basis === 'base' && n4.flags.includes('base_from_ote_split'), 'an OTE with a stated split is reduced to base');
const n5 = normalizeSalary(F({ comp_type: 'ote' }));
check(n5.basis === 'ote' && n5.flags.includes('ote') && n5.min === 150000 && n5.confidence === 1, 'an OTE without a split is shown as OTE, not discounted');
const n6 = normalizeSalary(F({ comp_min: null, comp_max: 150000, comp_confidence: 'medium' }));
check(n6.min === 150000 && n6.max === 150000 && n6.flags.includes('up_to') && n6.confidence === 1, '"up to" fills the floor from the ceiling, flagged');
const nWide = normalizeSalary(F({ comp_min: 100000, comp_max: 220000 }));
check(nWide.min === 100000 && nWide.max === 220000 && nWide.flags.includes('wide_range') && nWide.confidence === 1,
  'a very wide posted range is shown in full and flagged, not discarded or discounted');
const nTotal = normalizeSalary(F({ comp_type: 'total' }));
check(nTotal.basis === 'total' && nTotal.flags.includes('total_comp') && nTotal.confidence === 1, 'total comp is labelled total, not discounted');
check(normalizeSalary(F({ comp_source: 'estimate', comp_confidence: 'high' })) === null, 'a market estimate is no pay value (null)');
check(normalizeSalary(F({ comp_source: 'none' })) === null && normalizeSalary(null) === null, 'no comp_source or none normalises to null');
check(baseShare('This role is a 50/50 split. Base + Commission') === 0.5 && baseShare('70% Base / 30% Commission') === 0.7 && baseShare('$150K') === null,
  'baseShare reads "NN% base" and "NN/NN split"');

const ats = compFromAts('180000-220000 USD');
check(ats && ats.comp_min === 180000 && ats.comp_max === 220000 && ats.comp_currency === 'USD' && ats.comp_source === 'jd_stated' && ats.comp_confidence === 'high',
  'compFromAts reads the scan.mjs compensation cell as a JD figure');
check(compFromAts('') === null && compFromAts('competitive') === null, 'compFromAts ignores a cell with no figure');
check(atsOutranks(null) && atsOutranks({ comp_source: 'none' }) && atsOutranks({ comp_source: 'estimate' }) && !atsOutranks({ comp_source: 'jd_stated' }),
  'ATS outranks no figure and an estimate, never a JD figure');

// profileTarget must read config/profile.yml the same way the web's profileComp does.
if (!existsSync(new URL('../web/src', import.meta.url))) {
  warn('web/ not present in this checkout — skipping the profileComp parity check');
} else {
const { profileComp } = await import(new URL('../web/src/lib/comp.mjs', import.meta.url).href);
for (const comp of [
  { target_range: '$180K - $240K', currency: 'USD' },
  { target_range: '$150K-200K', minimum: '$120K', currency: 'usd' },
  { target_range: '150000-200000' },
  { minimum: 95000, currency: 'CAD' },
  { target_range: 'competitive' },
  null,
]) {
  const a = profileTarget(comp);
  const b = profileComp(comp);
  check(a.currency === b.currency && a.targetMin === b.targetMin && a.targetMax === b.targetMax && a.floor === b.floor,
    `profileTarget matches the web profileComp for ${JSON.stringify(comp)}`);
}
}

// rescore.mjs scores comp against the profile, not a hardcoded floor.
const { classifyComp, compDeltaFor, compTargetLine } = await import(new URL('../rescore.mjs', import.meta.url).href);
const aj = profileTarget({ target_range: '$180K - $240K', currency: 'USD' });
check(compTargetLine(aj) === 210000, 'target line is the middle of the target range');
check(classifyComp({ comp_mid: 150000, comp_high: 170000 }, aj) === 'belowFloor'
  && classifyComp({ comp_mid: 175000, comp_high: 200000 }, aj) === 'meetsFloor'
  && classifyComp({ comp_mid: 215000, comp_high: 240000 }, aj) === 'aboveTarget'
  && classifyComp({ comp_mid: null, comp_high: null }, aj) === 'unknown',
'classifyComp buckets against the profile floor and target');
check(classifyComp({ comp_mid: 50000, comp_high: 60000 }, profileTarget({ currency: 'USD' })) === 'noTarget',
  'a profile with no comp target does not score comp');
check(compDeltaFor('belowFloor', { comp_source: 'estimate' }) === -0.1
  && compDeltaFor('belowFloor', { comp_source: 'jd_stated', salary_flags: ['wide_range'] }) === -0.5
  && compDeltaFor('aboveTarget', { comp_source: 'jd_transparency_law' }) === 0.2,
  'a market estimate scores as unknown pay; a posted range (even wide) counts in full');

// pipeline.md -> batch-input.tsv carries scan.mjs's compensation cell.
const { atsComp } = await import(new URL('../batch/pipeline-to-batch-input.mjs', import.meta.url).href);
check(atsComp('- [ ] https://x.test/1 | Acme | Analyst | Remote | 180000-220000 USD | posted: 2026-10-01') === '180000-220000 USD'
  && atsComp('- [ ] https://x.test/1 | Acme | Analyst | Remote | posted: 2026-10-01') === ''
  && atsComp('- [ ] https://x.test/1 | Acme | Analyst') === '',
'atsComp reads the positional compensation cell only');

const work = mkdtempSync(join(tmpdir(), 'cops-comp-'));
const priorDbEnv = process.env.CAREER_OPS_TRACKER_DB;
try {
  const reportsDir = join(work, 'reports');
  mkdirSync(reportsDir);
  const files = {
    '001-acme-2026-09-01.md': report({ adv: '"$150K-$200K"' }),
    '002-beta-2026-09-01.md': report({ blockD: 'The JD states no salary figure.' }),
    '003-gamma-2026-09-01.md': report({ blockD: 'Range $100K-$130K mentioned in an old thread.' }),
    '004-RESERVED.md': 'reserved\n',
    '2026-09-01-triage-digest.md': '| $100-150K |\n',
  };
  for (const [n, body] of Object.entries(files)) writeFileSync(join(reportsDir, n), body);

  const { backfillReports } = await import(new URL('../backfill-comp.mjs', import.meta.url).href);
  const dry = backfillReports(reportsDir);
  check(dry.counts.total === 3 && dry.counts.parsed === 1 && dry.counts.none === 1 && dry.counts.ambiguous === 1 && dry.counts.written === 0,
    `dry-run counts parsed/none/ambiguous and skips RESERVED + digest (${JSON.stringify(dry.counts)})`);
  check(readFileSync(join(reportsDir, '001-acme-2026-09-01.md'), 'utf-8') === files['001-acme-2026-09-01.md'], 'dry-run writes nothing');

  const applied = backfillReports(reportsDir, { apply: true });
  check(applied.counts.written === 2, 'apply writes parsed and none rows, never ambiguous ones');
  check(readFileSync(join(reportsDir, '003-gamma-2026-09-01.md'), 'utf-8') === files['003-gamma-2026-09-01.md'], 'ambiguous report is left untouched');
  const again = backfillReports(reportsDir, { apply: true });
  check(again.counts.structured === 2 && again.counts.written === 0, 'second apply is a no-op (already structured)');

  // ── 4. applications.db migration ──────────────────────────────────
  const dbFile = join(work, 'applications.db');
  process.env.CAREER_OPS_TRACKER_DB = dbFile;
  const { DatabaseSync } = await import('node:sqlite');
  const old = new DatabaseSync(dbFile);
  old.exec(`CREATE TABLE applications (id INTEGER PRIMARY KEY, pos INTEGER NOT NULL, date TEXT NOT NULL, company TEXT NOT NULL, role TEXT NOT NULL, score TEXT NOT NULL DEFAULT '—', status TEXT NOT NULL, pdf TEXT NOT NULL DEFAULT '❌', report TEXT NOT NULL DEFAULT '—', notes TEXT NOT NULL DEFAULT '');
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO applications (id, pos, date, company, role, status) VALUES (1, 0, '2026-09-01', 'Acme', 'Analyst', 'Evaluated');
    INSERT INTO meta (key, value) VALUES ('md_sha256', 'abc');`);
  old.close();

  const { openDb, migrateCompColumns, compForReport } = await import(new URL('../tracker.mjs', import.meta.url).href);
  const db1 = openDb(DatabaseSync);
  const cols1 = db1.prepare('PRAGMA table_info(applications)').all().map((c) => c.name);
  check(COMP_FIELDS.every((k) => cols1.includes(k)), 'openDb adds all seven comp_* columns to a pre-existing index');
  check(db1.prepare('SELECT company FROM applications WHERE id = 1').get()?.company === 'Acme', 'migration keeps existing rows');
  check(!db1.prepare("SELECT value FROM meta WHERE key = 'md_sha256'").get(), 'migration clears the sync hash so the next read resyncs');
  check(migrateCompColumns(db1) === 0, 'migration run again adds nothing');
  db1.close();
  const db2 = openDb(DatabaseSync);
  const cols2 = db2.prepare('PRAGMA table_info(applications)').all().map((c) => c.name);
  check(cols2.length === cols1.length, `reopening does not duplicate or fail (${cols2.length} columns)`);
  db2.close();

  const vals = compForReport(`[001](${join(reportsDir, '001-acme-2026-09-01.md')})`);
  check(vals[0] === 150000 && vals[1] === 200000 && vals[5] === 'jd_stated', 'compForReport reads comp_* from the linked report');
  check(compForReport('—').every((v) => v === null), 'compForReport yields nulls without a report link');

  const { payForReport, SALARY_COLUMNS, loadScanLocations } = await import(new URL('../tracker.mjs', import.meta.url).href);
  check(SALARY_COLUMNS.every((k) => cols2.includes(k)), 'openDb adds the salary_* and location columns');
  mkdirSync(join(work, 'data'), { recursive: true });
  writeFileSync(join(work, 'data', 'scan-history.tsv'),
    'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\tlocation\n'
    + 'https://jobs.example.test/acme/1\t2026-09-01\tgreenhouse\tAnalyst\tAcme\tadded\tChicago, IL\n');
  const hourlyReport = join(reportsDir, '005-hourly-2026-09-01.md');
  writeFileSync(hourlyReport, report({
    adv: '"$59 - $89 per hour"',
    comp: 'comp_min: 59\ncomp_max: 89\ncomp_currency: "USD"\ncomp_period: "hour"\ncomp_type: "base"\ncomp_source: "jd_stated"\ncomp_confidence: "high"\n',
  }).replace('**Score:** 3.5/5', '**Score:** 3.5/5\n**URL:** https://jobs.example.test/acme/1'));
  const pay = payForReport(`[005](${hourlyReport})`, { profile: profileTarget({ currency: 'USD' }), locations: loadScanLocations(work) });
  const sal = Object.fromEntries(SALARY_COLUMNS.map((k, i) => [k, pay[COMP_FIELDS.length + i]]));
  check(sal.salary_min === 59 * 2080 && sal.salary_max === 89 * 2080 && sal.salary_currency === 'USD' && sal.salary_confidence === 1 && sal.comp_cited === '$59 - $89 per hour' && sal.salary_flags.includes('hourly') && sal.location === 'Chicago, IL',
    `payForReport adds the annual salary and the scan-history location (${JSON.stringify(sal)})`);

  // ATS salary on one report (the batch-runner.sh post-report step).
  const { applyAtsComp } = await import(new URL('../backfill-comp.mjs', import.meta.url).href);
  const noneReport = join(reportsDir, '006-none-2026-09-01.md');
  writeFileSync(noneReport, report({ comp: 'comp_source: "none"\n' }));
  check(applyAtsComp(noneReport, '150000-180000 USD').status === 'would_write', 'ATS dry-run reports would_write without writing');
  check(applyAtsComp(noneReport, '150000-180000 USD', { apply: true }).status === 'written'
    && normalizeCompFields(readMachineSummary(readFileSync(noneReport, 'utf-8'))).comp_min === 150000, 'ATS figure replaces comp_source none');
  check(applyAtsComp(hourlyReport, '150000-180000 USD', { apply: true }).status === 'kept',
    'ATS figure never replaces a JD figure');
} catch (err) {
  fail(`comp-fields suite threw: ${err?.stack || err}`);
} finally {
  if (priorDbEnv === undefined) delete process.env.CAREER_OPS_TRACKER_DB;
  else process.env.CAREER_OPS_TRACKER_DB = priorDbEnv;
  rmSync(work, { recursive: true, force: true });
}
