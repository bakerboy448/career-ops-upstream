import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { migrateRoot, postedFromRaw, migrateScanHistoryText } from '../migrate-records.mjs';
import { SCAN_HISTORY_COLUMNS } from '../lib/scan-history-columns.mjs';
import { buildLocationFilter } from '../scan.mjs';

const row = (o) => SCAN_HISTORY_COLUMNS.map((c) => o[c] ?? '').join('\t');

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'co-migrate-'));
  mkdirSync(path.join(root, 'data'), { recursive: true });
  mkdirSync(path.join(root, 'jds'));
  mkdirSync(path.join(root, 'reports'));
  writeFileSync(path.join(root, 'portals.yml'), 'company_aliases:\n  Example Bank: [ebos]\n  Globex US: [glob]\n');
  const oldHeader = SCAN_HISTORY_COLUMNS.slice(0, 21).join('\t');
  writeFileSync(path.join(root, 'data/scan-history.tsv'), [
    oldHeader,
    row({ url: 'https://x.example/1', first_seen: '2026-10-01', portal: 'ashby', title: 'Sr. Teller', company: 'ebos', status: 'added', location: 'Evanston, Illinois, United States · Hybrid', salary_min: '22', salary_max: '33', salary_currency: 'USD' }),
    row({ url: 'https://x.example/2', first_seen: '2026-10-01', portal: 'ashby', title: 'Analyst II', company: 'Example Bank, N.A.', status: 'added', location: 'US-Remote', salary_min: '90000', salary_max: '120000' }),
  ].join('\n') + '\n');
  writeFileSync(path.join(root, 'data/pipeline.md'), '# P\n\n## Pending\n\n- [ ] https://x.example/3 | glob | Director, AML | Chicago IL USA | $1 | posted: 2026-10-01\n');
  writeFileSync(path.join(root, 'data/applications.md'), '# T\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n| 1 | 2026-10-01 | Acme LLP | Analyst | 4.0/5 | Evaluated | x | [001](../reports/001.md) | n |\n');
  writeFileSync(path.join(root, 'jds/a.md'), '---\nurl: "https://x.example/1"\ncompany: "ebos"\ntitle: "Sr. Teller"\ncaptured: "2026-10-01"\nposted_at: ""\nlocation: "Chicago, Illinois"\nremote: ""\nseniority: "senior"\nsalary_min: "22"\nsalary_max: "33"\nsalary_currency: "USD"\nsource: "x"\n---\n\nbody\n');
  return root;
}

test('migration rewrites every store, then a second pass changes nothing', async () => {
  const root = fixture();
  try {
    const first = await migrateRoot(root, { apply: true, rebuild: false });
    assert.equal(first.stores['data/scan-history.tsv'].salaryRestored, 0);
    const lines = readFileSync(path.join(root, 'data/scan-history.tsv'), 'utf8').trim().split('\n');
    assert.equal(lines[0], SCAN_HISTORY_COLUMNS.join('\t'));
    const r1 = Object.fromEntries(SCAN_HISTORY_COLUMNS.map((c, i) => [c, lines[1].split('\t')[i]]));
    assert.equal(r1.company, 'Example Bank');
    assert.equal(r1.normalized_company, 'example bank');
    assert.equal(r1.location, 'Evanston, IL');
    assert.equal(r1.metro, 'Chicago, IL');
    assert.equal(r1.remote, 'hybrid');
    assert.equal(r1.salary_min, '22');
    assert.equal(r1.title, 'Sr. Teller');
    assert.equal(r1.title_level, 'Sr');
    const r2 = Object.fromEntries(SCAN_HISTORY_COLUMNS.map((c, i) => [c, lines[2].split('\t')[i]]));
    assert.equal(r2.location, 'Remote (US)');
    assert.equal(r2.remote, 'remote');
    assert.equal(r2.salary_min, '90000');
    assert.equal(r2.title_level, 'II');
    assert.match(readFileSync(path.join(root, 'data/pipeline.md'), 'utf8'), /\| Globex US \| Director, AML \| Chicago, IL \| \$1 \| posted: 2026-10-01/);
    assert.match(readFileSync(path.join(root, 'data/applications.md'), 'utf8'), /\| Acme \| Analyst \|/);
    const jd = readFileSync(path.join(root, 'jds/a.md'), 'utf8');
    assert.match(jd, /company: "Example Bank"/);
    assert.match(jd, /location: "Chicago, IL"\nmetro: "Chicago, IL"\nremote: ""/);
    assert.match(jd, /title_level: "Sr"/);
    assert.match(jd, /salary_min: "22"/);

    const second = await migrateRoot(root, { apply: true, rebuild: false });
    for (const [store, v] of Object.entries(second.stores)) assert.ok(!v.changed && !v.filesChanged, `${store} changed on re-run`);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('report comp_source jd_transparency_law is reclassified to jd_stated', async () => {
  const { migrateReportText } = await import('../migrate-records.mjs');
  const md = '# r\n\n## Machine Summary\n\n```yaml\ncompany: "Wells Fargo"\ncomp_source: "jd_transparency_law"\n```\n';
  const out = migrateReportText(md).text;
  assert.match(out, /comp_source: "jd_stated"/);
  assert.equal(migrateReportText(out).text, out);
});

test('postedFromRaw: the figures as given, with no inferred period', () => {
  assert.deepEqual(postedFromRaw('employer careers API', '18-20 USD', 'hour'), { min: '18', max: '20', period: '' });
  assert.deepEqual(postedFromRaw('employer careers API', '90000', 'year', { maxOnly: true }), { min: '', max: '90000', period: '' });
  assert.deepEqual(postedFromRaw('posted range in the JD', '$45.50 - $60 per hour', 'hour'), { min: '45.5', max: '60', period: 'hour' });
  assert.equal(postedFromRaw('employer careers API', '', 'hour'), null);
});

test('location filter: a suburb passes an allow entry for its metro', () => {
  const filter = buildLocationFilter({ allow: ['Chicago'], block: ['India'] });
  assert.equal(filter('Evanston, Illinois, United States'), true);
  assert.equal(filter('Rosemont, IL'), true);
  assert.equal(filter('Austin, TX'), false);
  assert.equal(filter('Chicago, India'), false);
});

test('pay backfill: a stated range in the saved JD fills pay; unstated JDs and rows with pay stay as they are', () => {
  const header = SCAN_HISTORY_COLUMNS.join('\t');
  const base = { first_seen: '2026-10-01', portal: 'greenhouse-api', title: 'Analyst', company: 'Acme', status: 'added', location: 'Chicago, IL' };
  const text = [
    header,
    row({ ...base, url: 'https://x.example/a', jd_file: 'jds/a.md' }),
    row({ ...base, url: 'https://x.example/b', jd_file: 'jds/b.md' }),
    row({ ...base, url: 'https://x.example/c', jd_file: 'jds/a.md', salary_min: '90000', salary_max: '100000', pay_raw: '90000-100000 USD', pay_source: 'employer careers API' }),
  ].join('\n') + '\n';
  const jds = { 'jds/a.md': 'Pay range: $185,000 - $245,000 per year', 'jds/b.md': 'Competitive salary.' };
  const r = migrateScanHistoryText(text, undefined, (f) => jds[f] ?? null);
  assert.equal(r.payBackfilled, 1);
  const rows = r.text.trim().split('\n').slice(1).map((l) => Object.fromEntries(SCAN_HISTORY_COLUMNS.map((c, i) => [c, l.split('\t')[i]])));
  assert.equal(rows[0].salary_min, '185000');
  assert.equal(rows[0].pay_raw, '$185,000 - $245,000 per year');
  assert.equal(rows[1].pay_raw, '');
  assert.equal(rows[2].pay_raw, '90000-100000 USD');
  assert.equal(migrateScanHistoryText(r.text, undefined, (f) => jds[f] ?? null).payBackfilled, 0);
});

test('pay backfill: migrateRoot finds a JD by its front-matter url when the row has no jd_file', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'co-payfill-'));
  mkdirSync(path.join(root, 'data'), { recursive: true });
  mkdirSync(path.join(root, 'jds'));
  const r0 = row({ url: 'https://x.example/z', first_seen: '2026-10-01', portal: 'greenhouse-api', title: 'Analyst', company: 'Acme', status: 'added', location: 'Chicago, IL' });
  writeFileSync(path.join(root, 'data/scan-history.tsv'), [SCAN_HISTORY_COLUMNS.join('\t'), r0].join('\n') + '\n');
  writeFileSync(path.join(root, 'jds/z.md'), '---\nurl: "https://x.example/z"\n---\n\nBase pay: $120,000 - $150,000 a year\n');
  try {
    const report = await migrateRoot(root, { apply: true, rebuild: false });
    assert.equal(report.stores['data/scan-history.tsv'].payBackfilled, 1);
    assert.match(readFileSync(path.join(root, 'data/scan-history.tsv'), 'utf8'), /\$120,000 - \$150,000 a year/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
