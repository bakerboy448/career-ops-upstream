// tests/pay-bands.test.mjs — per-location pay bands in a posting's pay text.
//
// A posting that lists one range per city, state or zone must show the range
// for the user's own location, never the lowest minimum to the highest
// maximum across every location presented as one range.
import { pass, fail } from './helpers.mjs';
import { join } from 'path';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';

console.log('\npay-bands — per-location pay ranges');

const { parsePayBands, pickPayBand, homePlace, localizeComp, readHomeLocation } = await import(new URL('../lib/pay-bands.mjs', import.meta.url).href);

function check(cond, msg) { if (cond) pass(msg); else fail(msg); }

const CHICAGO = homePlace('Chicago, IL');

// Posting text from a real multi-location posting (employer name removed).
const MULTI_ADV = 'McLean, VA: $200,700 - $229,100; Richmond, VA: $182,500 - $208,300; Riverwoods, IL: $182,500 - $208,300; New York, NY: $219,000 - $249,900 (Sr. Mgr, Product Management)';
const MULTI_JD = `The minimum and maximum full-time annual salaries for this role are listed below, by location. Please note that this salary information is solely for candidates hired to perform work within one of these locations.

McLean, VA: $200,700 - $229,100 for Sr. Mgr, Product Management

Richmond, VA: $182,500 - $208,300 for Sr. Mgr, Product Management

Riverwoods, IL: $182,500 - $208,300 for Sr. Mgr, Product Management

New York, NY: $219,000 - $249,900 for Sr. Mgr, Product Management

Candidates hired to work in other locations will be subject to the pay range associated with that location.`;

{
  const bands = parsePayBands(MULTI_ADV);
  check(bands.length === 4, `multi-location advertised_comp splits into 4 bands (got ${bands.length})`);
  check(bands.map((b) => b.label).join(' | ') === 'McLean, VA | Richmond, VA | Riverwoods, IL | New York, NY',
    `each band carries its location label (got ${bands.map((b) => b.label).join(' | ')})`);
  const pick = pickPayBand(bands, CHICAGO);
  check(pick && pick.min === 182500 && pick.max === 208300 && pick.label === 'Riverwoods, IL' && pick.matchedBy === 'metro',
    `THE BUG: a Chicago user gets the Riverwoods, IL band, not $182.5K-$249.9K (got ${JSON.stringify(pick && { min: pick.min, max: pick.max, label: pick.label, by: pick.matchedBy })})`);
  check(pick.period === 'year' && pick.currency === 'USD', 'picked band keeps period and currency');
}

{
  const pick = pickPayBand(parsePayBands(MULTI_JD), CHICAGO);
  check(pick && pick.min === 182500 && pick.max === 208300 && pick.label === 'Riverwoods, IL',
    `the JD's own per-line layout picks the same band (got ${JSON.stringify(pick && [pick.min, pick.max, pick.label])})`);
}

{
  const pick = pickPayBand(parsePayBands(MULTI_ADV), homePlace('Richmond, VA'));
  check(pick && pick.min === 182500 && pick.label === 'Richmond, VA' && pick.matchedBy === 'city', 'exact city wins');
}

{
  const pick = pickPayBand(parsePayBands(MULTI_ADV), homePlace('Denver, CO'));
  check(pick && pick.min === 182500 && pick.max === 249900 && pick.label === 'varies by location' && pick.matchedBy === 'varies',
    `no matching location: full span, labelled "varies by location" (got ${JSON.stringify(pick && [pick.min, pick.max, pick.label])})`);
  const none = pickPayBand(parsePayBands(MULTI_ADV), null);
  check(none && none.label === 'varies by location', 'no home location configured: labelled "varies by location"');
}

// State-only tiers with an all-other tier.
{
  const adv = '$164,000 - $224,000 (all other U.S. states); $185,000 - $245,000 (CA, WA, NY, NJ, CT)';
  const bands = parsePayBands(adv);
  check(bands.length === 2, 'state tiers: 2 bands');
  const chi = pickPayBand(bands, CHICAGO);
  check(chi && chi.min === 164000 && chi.max === 224000 && chi.matchedBy === 'other', `state tiers: Chicago falls to the all-other tier (got ${JSON.stringify(chi && [chi.min, chi.max, chi.matchedBy])})`);
  const sea = pickPayBand(bands, homePlace('Seattle, WA'));
  check(sea && sea.min === 185000 && sea.max === 245000 && sea.matchedBy === 'state', 'state tiers: a WA user gets the CA/WA/NY/NJ/CT band');
}

{
  const adv = 'USA base pay range (CA, WA, NY, NJ, CT): $230,000 - $290,000; USA base pay range (all other U.S. states): $204,000 - $264,000';
  const chi = pickPayBand(parsePayBands(adv), CHICAGO);
  check(chi && chi.min === 204000 && chi.max === 264000, `label before the range in parentheses (got ${JSON.stringify(chi && [chi.min, chi.max])})`);
}

{
  const adv = '$183,400 - $249,700 (Illinois residents; other state bands: CO $166,600-$227,100; WA/NY/Southern CA $183,400-$249,700; Northern CA $191,700-$261,200)';
  const bands = parsePayBands(adv);
  check(bands.length === 4, `state names and nested bands: 4 bands (got ${bands.length})`);
  const chi = pickPayBand(bands, CHICAGO);
  check(chi && chi.min === 183400 && chi.max === 249700 && chi.matchedBy === 'state', `"Illinois residents" matches an IL user by state (got ${JSON.stringify(chi && [chi.min, chi.max, chi.matchedBy])})`);
  const co = pickPayBand(bands, homePlace('Denver, CO'));
  check(co && co.min === 166600 && co.max === 227100, 'a CO user gets the CO band');
}

{
  const adv = '$133,100 - $236,400 annually (IL $149,100 - $216,000)';
  const chi = pickPayBand(parsePayBands(adv), CHICAGO);
  check(chi && chi.min === 149100 && chi.max === 216000 && chi.matchedBy === 'state', `a state code right before a nested range labels that range (got ${JSON.stringify(chi && [chi.min, chi.max])})`);
}

{
  const adv = 'USA base pay range (CA, WA, NY, NJ, CT) per year: $130,000 - $180,000; USA base pay range (all other U.S. states) per year: $115,000 - $165,000';
  const chi = pickPayBand(parsePayBands(adv), CHICAGO);
  check(chi && chi.min === 115000 && chi.max === 165000 && chi.label === 'all other U.S. states', `closed parenthesis in a label before the range (got ${JSON.stringify(chi && [chi.min, chi.label])})`);
}

{
  const adv = 'U.S. National Base Pay Range: $104,900 - $174,700; Base Pay Range for Chicago, IL is $115,400 - $192,200; Base Pay Range for New York City is $125,900 - $209,700';
  const chi = pickPayBand(parsePayBands(adv), CHICAGO);
  check(chi && chi.min === 115400 && chi.max === 192200 && chi.label === 'Chicago, IL', `"Base Pay Range for <city> is" labels (got ${JSON.stringify(chi && [chi.min, chi.label])})`);
  const den = pickPayBand(parsePayBands(adv), homePlace('Denver, CO'));
  check(den && den.min === 104900 && den.matchedBy === 'other', 'a national tier serves an unlisted location');
}

{
  const adv = '$72,700 to $118,100 national; $83,600 to $135,830 California';
  const bands = parsePayBands(adv);
  check(bands.map((b) => b.label).join(' | ') === 'national | California', `bare labels after the range (got ${bands.map((b) => b.label).join(' | ')})`);
  check(pickPayBand(bands, CHICAGO)?.min === 72700, 'bare national tier serves Chicago');
}

// Zone tiers.
{
  const adv = 'Zone 1: $104,000 - $126,000 (SF/Bay Area, NYC, Seattle); Zone 2: $93,000 - $113,000 (Chicago and others); Zone 3: $98,000 - $112,000 (Other US Metros)';
  const bands = parsePayBands(adv);
  check(bands.length === 3 && bands.every((b) => /^Zone \d/.test(b.label)), `zone tiers keep the zone name in the label (got ${bands.map((b) => b.label).join(' | ')})`);
  const chi = pickPayBand(bands, CHICAGO);
  check(chi && chi.min === 93000 && chi.max === 113000 && chi.label === 'Zone 2 (Chicago and others)', `zones: Chicago gets Zone 2 (got ${JSON.stringify(chi && [chi.min, chi.label])})`);
  const evanston = pickPayBand(bands, homePlace('Evanston, IL'));
  check(evanston && evanston.min === 93000 && evanston.matchedBy === 'metro', 'zones: a Chicago-metro suburb gets Zone 2 through the metro');
  const nyc = pickPayBand(bands, homePlace('Brooklyn, NY'));
  check(nyc && nyc.min === 104000 && nyc.matchedBy === 'metro', 'zones: a Brooklyn user gets Zone 1 through the NYC metro');
  const aus = pickPayBand(bands, homePlace('Austin, TX'));
  check(aus && aus.min === 98000 && aus.max === 112000 && aus.matchedBy === 'other', `zones: an unlisted metro gets the pure "other" zone (got ${JSON.stringify(aus && [aus.min, aus.label])})`);
}

{
  const adv = 'Phoenix, AZ/ Chicago, IL in USD per year is: $104,000 - $130,000. New York, NY/ San Francisco, CA in USD per year is: $125,000 - $156,000.';
  const chi = pickPayBand(parsePayBands(adv), CHICAGO);
  check(chi && chi.min === 104000 && chi.max === 130000 && chi.matchedBy === 'city', `slash-joined cities, sentence-separated bands (got ${JSON.stringify(chi && [chi.min, chi.max])})`);
}

{
  const adv = '$217,300-$291,500 (New York) / $207,400-$278,100 (Santa Monica) / $227,200-$304,700 (San Francisco)';
  const bands = parsePayBands(adv);
  check(bands.map((b) => b.label).join(' | ') === 'New York | Santa Monica | San Francisco', `label after the range binds to that range only (got ${bands.map((b) => b.label).join(' | ')})`);
  const la = pickPayBand(bands, homePlace('Santa Monica, CA'));
  check(la && la.min === 207400, 'Santa Monica user gets the Santa Monica band');
}

{
  const adv = 'Chicago Pay Range: $128010.00 - $152,184.00; Omaha and Richmond Pay Range: $116,382.00 - $138,414.00; Los Angeles and New York City Pay Range: $139,638.00 - $166,260.00';
  const chi = pickPayBand(parsePayBands(adv), CHICAGO);
  check(chi && chi.min === 128010 && chi.max === 152184 && chi.label === 'Chicago', `"<City> Pay Range:" labels (got ${JSON.stringify(chi && [chi.min, chi.max, chi.label])})`);
}

// Codes that are also words, and cities named like a state.
{
  const codes = parsePayBands('WA, OR, CA: $150,000 - $170,000; IN, OH: $120,000 - $140,000');
  check(pickPayBand(codes, homePlace('Salem, OR'))?.min === 150000, 'OR is Oregon in a list of codes');
  check(pickPayBand(codes, homePlace('Gary, IN'))?.min === 120000, 'IN is Indiana in a list of codes');
  check(homePlace('Gary, IN')?.city === 'Gary' && homePlace('Gary, IN')?.state === 'IN', 'homePlace keeps an Indiana city');
  check(homePlace('New York, NY')?.city === 'New York' && homePlace('New York, NY')?.state === 'NY', 'New York, NY is a city');
  check(homePlace('Washington, DC')?.city === 'Washington' && homePlace('Washington, DC')?.state === 'DC', 'Washington, DC is not Washington state');
  check(pickPayBand(parsePayBands('NY and IL: $120,000 - $140,000; TX or CO: $110,000 - $130,000'), homePlace('Austin, TX'))?.min === 110000, 'lower-case "or" still separates places');
}

// A place the label excludes, and a tier limited to a place.
{
  const FRESNO = homePlace('Fresno, CA');
  const AUSTIN = homePlace('Austin, TX');
  const except = parsePayBands('All locations except CA: $120,000 - $140,000; CA: $150,000 - $170,000');
  check(pickPayBand(except, FRESNO)?.min === 150000, 'an excluded state does not match its own exclusion');
  const outside = parsePayBands('Remote outside of California: $120,000 - $140,000; CA: $150,000 - $170,000');
  check(pickPayBand(outside, FRESNO)?.min === 150000 && pickPayBand(outside, AUSTIN)?.min === 120000, '"outside of" serves every other state');
  const only = parsePayBands('Remote (California): $150,000 - $170,000; New York: $160,000 - $180,000');
  check(pickPayBand(only, AUSTIN)?.matchedBy === 'varies', 'a remote tier limited to a state is no match elsewhere');
  const others = parsePayBands('$150,000 - $170,000 (Springfield, IL and others); $160,000 - $180,000 (New York, NY)');
  check(pickPayBand(others, AUSTIN)?.min === 150000, '"and others" still serves an unlisted place');
}

// Unchanged behaviour: no location labels.
{
  check(pickPayBand(parsePayBands('$150,000 - $200,000'), CHICAGO) === null, 'single unlabelled range: no location pick (unchanged)');
  check(pickPayBand(parsePayBands('$63,000 - $83,000 (Analytics Analyst I); $75,000 - $95,000 (Analytics Analyst II)'), CHICAGO) === null,
    'per-level bands with no location: no location pick (unchanged)');
  check(pickPayBand(parsePayBands('$240,000.00 - $255,000.00 (target); band $175,280.00 - $245,420.00 - $315,560.00'), CHICAGO) === null,
    'target plus band: no location pick (unchanged)');
  check(pickPayBand(parsePayBands(''), CHICAGO) === null && pickPayBand(parsePayBands(null), CHICAGO) === null, 'empty text: null');
}

// localizeComp rewrites only the comp_* range of a posted, location-banded figure.
{
  const fields = { comp_min: 182500, comp_max: 249900, comp_currency: 'USD', comp_period: 'year', comp_type: 'base', comp_source: 'jd_stated' };
  const loc = localizeComp(fields, MULTI_ADV, CHICAGO);
  check(loc && loc.fields.comp_min === 182500 && loc.fields.comp_max === 208300 && loc.fields.comp_type === 'base' && loc.label === 'Riverwoods, IL' && loc.bands.length === 4,
    'localizeComp: posted fields take the home band');
  check(localizeComp(fields, '$150,000 - $200,000', CHICAGO) === null, 'localizeComp: single range left alone');
  check(localizeComp({ ...fields, comp_source: 'none' }, MULTI_ADV, CHICAGO) === null, 'localizeComp: not-posted pay left alone');
}

// Home location from the profile: candidate.location, then location.city.
{
  const root = mkdtempSync(join(tmpdir(), 'pay-bands-'));
  try {
    mkdirSync(join(root, 'config'));
    writeFileSync(join(root, 'config', 'profile.yml'), 'location:\n  city: Riverwoods, IL\n');
    check(readHomeLocation(root) === 'Riverwoods, IL', 'readHomeLocation falls back to location.city');
    writeFileSync(join(root, 'config', 'profile.yml'), 'candidate:\n  location: Chicago, IL\nlocation:\n  city: Elsewhere, TX\n');
    check(readHomeLocation(root) === 'Chicago, IL', 'readHomeLocation prefers candidate.location');
    rmSync(join(root, 'config', 'profile.yml'));
    check(readHomeLocation(root) === null, 'readHomeLocation: no profile is null');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// The tracker index shows the home band and its label.
{
  const root = mkdtempSync(join(tmpdir(), 'pay-bands-tracker-'));
  try {
    mkdirSync(join(root, 'data'));
    mkdirSync(join(root, 'reports'));
    writeFileSync(join(root, 'reports', '001-acme-2026-10-21.md'), `# Evaluation: Acme — Manager

**URL:** https://example.com/job/1

## Machine Summary

\`\`\`yaml
company: "Acme"
advertised_comp: "${MULTI_ADV}"
comp_min: 182500
comp_max: 249900
comp_currency: "USD"
comp_period: "year"
comp_type: "base"
comp_source: "jd_stated"
\`\`\`
`);
    const { payForReport, SALARY_COLUMNS } = await import(new URL('../tracker.mjs', import.meta.url).href);
    const { COMP_FIELDS } = await import(new URL('../lib/comp-fields.mjs', import.meta.url).href);
    const cols = [...COMP_FIELDS, ...SALARY_COLUMNS];
    const vals = payForReport('[1](../reports/001-acme-2026-10-21.md)', { mdPath: join(root, 'data', 'applications.md'), home: CHICAGO });
    const row = Object.fromEntries(cols.map((k, i) => [k, vals[i]]));
    check(row.salary_min === 182500 && row.salary_max === 208300 && row.comp_max === 208300 && row.pay_location === 'Riverwoods, IL',
      `payForReport: index carries the home band and its label (got ${row.salary_min}-${row.salary_max} @ ${row.pay_location})`);
    const bands = JSON.parse(row.pay_bands || '[]');
    check(bands.length === 4 && bands.some((b) => b.label === 'New York, NY' && b.max === 249900), 'payForReport: every posted band stays available');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// backfill-pay-bands.mjs: dry-run by default, --apply needs a matching --expect.
{
  const { execFileSync } = await import('child_process');
  const { readFileSync } = await import('fs');
  const { planPayBands } = await import(new URL('../backfill-pay-bands.mjs', import.meta.url).href);
  const root = mkdtempSync(join(tmpdir(), 'pay-bands-backfill-'));
  const summary = (adv, min, max) => `# Evaluation: Acme — Manager\n\n## Machine Summary\n\n\`\`\`yaml\ncompany: "Acme"\nrole: "Manager"\nadvertised_comp: "${adv}"\ncomp_min: ${min}\ncomp_max: ${max}\ncomp_currency: "USD"\ncomp_period: "year"\ncomp_type: "base"\ncomp_source: "jd_stated"\n\`\`\`\n`;
  try {
    mkdirSync(join(root, 'config'));
    mkdirSync(join(root, 'reports'));
    writeFileSync(join(root, 'config', 'profile.yml'), 'candidate:\n  location: Chicago, IL\n');
    const multi = join(root, 'reports', '001-acme-2026-10-21.md');
    const single = join(root, 'reports', '002-acme-2026-10-22.md');
    writeFileSync(multi, summary(MULTI_ADV, 182500, 249900));
    writeFileSync(single, summary('$150,000 - $200,000', 150000, 200000));
    const before = readFileSync(multi, 'utf-8');

    const plan = planPayBands(join(root, 'reports'), { homeLocation: 'Chicago, IL' });
    check(plan.counts.multi_location === 1 && plan.counts.change === 1 && plan.changes[0].new[1] === 208300 && plan.changes[0].location === 'Riverwoods, IL',
      `backfill plan: 1 multi-location report changes to the Riverwoods band (got ${JSON.stringify(plan.counts)})`);
    check(readFileSync(multi, 'utf-8') === before, 'backfill plan writes nothing');

    const env = { ...process.env, CAREER_OPS_ROOT: root };
    const script = new URL('../backfill-pay-bands.mjs', import.meta.url).pathname;
    execFileSync(process.execPath, [script], { env, stdio: 'pipe' });
    check(readFileSync(multi, 'utf-8') === before, 'backfill CLI dry-run (default) writes nothing');
    let code = 0;
    try { execFileSync(process.execPath, [script, '--apply'], { env, stdio: 'pipe' }); } catch (e) { code = e.status; }
    check(code === 2 && readFileSync(multi, 'utf-8') === before, '--apply without --expect refuses');
    code = 0;
    try { execFileSync(process.execPath, [script, '--apply', '--expect', '5'], { env, stdio: 'pipe' }); } catch (e) { code = e.status; }
    check(code === 3 && readFileSync(multi, 'utf-8') === before, '--apply with a wrong --expect aborts before writing');
    execFileSync(process.execPath, [script, '--apply', '--expect', '1'], { env, stdio: 'pipe' });
    const after = readFileSync(multi, 'utf-8');
    check(/comp_min: 182500\ncomp_max: 208300/.test(after) && after.includes(MULTI_ADV), '--apply --expect 1 writes the home band and keeps every posted band in advertised_comp');
    check(readFileSync(single, 'utf-8') === summary('$150,000 - $200,000', 150000, 200000), 'single-range report untouched');
    check(planPayBands(join(root, 'reports'), { homeLocation: 'Chicago, IL' }).counts.change === 0, 'backfill is idempotent');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
