import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CURRENT_HEADER, FORK_V1_COLUMNS, migrateScanHistory } from '../migrate-scan-history.mjs';
import { SCAN_HISTORY_COLUMNS, parseScanHistoryLine } from '../lib/scan-history-columns.mjs';

const CLI = fileURLToPath(new URL('../migrate-scan-history.mjs', import.meta.url));
const OLD_HEADER = SCAN_HISTORY_COLUMNS.slice(0, 12).join('\t');
const ROW_A = 'https://a.example/1\t2026-08-23\tgreenhouse-api\tSenior Analyst\tAcme\tadded\tRemote - USA\tabc\t2026-08-06\t\t\tacme';
const ROW_B = 'https://b.example/2\t2026-08-24\tlever\tJunior Teller\tBank\tskipped_title\tChicago, IL\t\t\t\t\tbank';
const OLD = `${OLD_HEADER}\n${ROW_A}\n${ROW_B}\n`;

test('default migration rewrites the header and leaves every row byte-identical', () => {
  const r = migrateScanHistory(OLD);
  assert.equal(r.headerMigrated, true);
  assert.equal(r.changed, true);
  assert.equal(r.text, `${CURRENT_HEADER}\n${ROW_A}\n${ROW_B}\n`);
  assert.equal(r.backfilledRows, 0);
});

test('migration is idempotent', () => {
  const once = migrateScanHistory(OLD, { backfill: true });
  const twice = migrateScanHistory(once.text, { backfill: true });
  assert.equal(twice.changed, false);
  assert.equal(twice.text, once.text);
});

test('backfill pads rows and derives work_mode and seniority without touching existing cells', () => {
  const r = migrateScanHistory(OLD, { backfill: true });
  const [, a, b] = r.text.trimEnd().split('\n');
  assert.equal(a.split('\t').length, SCAN_HISTORY_COLUMNS.length);
  const ra = parseScanHistoryLine(a);
  assert.equal(ra.work_mode, 'remote');
  assert.equal(ra.seniority, 'senior');
  assert.equal(ra.url, 'https://a.example/1');
  assert.equal(ra.fingerprint, 'abc');
  assert.equal(ra.salary_min, '');
  assert.equal(ra.jd_file, '');
  const rb = parseScanHistoryLine(b);
  assert.equal(rb.work_mode, '');
  assert.equal(rb.seniority, 'entry');
  assert.equal(r.backfilledRows, 2);

  const full = ROW_A.split('\t');
  while (full.length < SCAN_HISTORY_COLUMNS.length) full.push('');
  full[SCAN_HISTORY_COLUMNS.indexOf('work_mode')] = 'hybrid';
  const keep = migrateScanHistory(`${CURRENT_HEADER}\n${full.join('\t')}\n`, { backfill: true });
  assert.equal(parseScanHistoryLine(keep.text.split('\n')[1]).work_mode, 'hybrid', 'an existing value is never overwritten');
  assert.equal(parseScanHistoryLine(keep.text.split('\n')[1]).seniority, 'senior', 'an empty sibling cell is still filled');
});

test('a file without a header, or an empty one, is refused untouched', () => {
  const headerless = `${ROW_A}\n${ROW_B}\n`;
  const r = migrateScanHistory(headerless, { backfill: true });
  assert.equal(r.refused, 'first line is not a header');
  assert.equal(r.text, headerless);
  assert.equal(migrateScanHistory('').refused, 'empty file');
});

test('CRLF input is normalized to LF', () => {
  const r = migrateScanHistory(OLD.replace(/\n/g, '\r\n'));
  assert.ok(!r.text.includes('\r'));
});

test('CLI: dry run writes nothing; --apply writes the file and a .bak', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'co-migrate-hist-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const file = join(dir, 'scan-history.tsv');
  writeFileSync(file, OLD);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('CAREER_OPS_')));
  const run = (args) => spawnSync(process.execPath, [CLI, '--file', file, ...args], { cwd: dir, env: { ...env, CAREER_OPS_ROOT: dir }, encoding: 'utf8', timeout: 30_000 });

  const dry = run([]);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /dry run/);
  assert.equal(readFileSync(file, 'utf8'), OLD);
  assert.equal(existsSync(`${file}.bak`), false);

  const applied = run(['--apply', '--backfill']);
  assert.equal(applied.status, 0, applied.stderr);
  assert.equal(readFileSync(`${file}.bak`, 'utf8'), OLD);
  const after = readFileSync(file, 'utf8');
  assert.equal(after.split('\n')[0], CURRENT_HEADER);
  assert.match(run([]).stdout, /Already on the current layout/);
});

const V1_HEADER = FORK_V1_COLUMNS.join('\t');
function v1Row(fields) {
  return FORK_V1_COLUMNS.map((name) => fields[name] ?? '').join('\t');
}
const V1_A = v1Row({ url: 'https://a.example/1', first_seen: '2026-11-20', portal: 'greenhouse-api', title: 'Senior Analyst', company: 'Acme', status: 'added', location: 'Austin, TX', fingerprint: 'abc', posted_at: '2026-11-19', normalized_company: 'acme', salary_min: '95000', salary_max: '125000', salary_currency: 'USD', remote: 'hybrid', seniority: 'senior', jd_file: 'jds/a.md', metro: 'Austin, TX', title_level: 'Sr', pay_mid: '110000', period_original: 'year', pay_type: 'base', pay_source: 'employer careers API', retired_28: 'old label', pay_raw: '95-125k USD', closes_at: '2026-12-31', employment_type: 'full_time' });
const V1_B = v1Row({ url: 'https://b.example/2', first_seen: '2026-11-21', portal: 'lever', title: 'Teller', company: 'Bank', status: 'skipped_title', location: 'Remote (US)', closes_at: '', employment_type: '' });

test('an old fork-layout file is re-laid out by column name onto the current order', () => {
  const r = migrateScanHistory(`${V1_HEADER}\n${V1_A}\n${V1_B}\n`);
  assert.equal(r.refused, null);
  assert.equal(r.relaidRows, 2);
  const [header, a, b] = r.text.trimEnd().split('\n');
  assert.equal(header, CURRENT_HEADER);
  const ra = parseScanHistoryLine(a);
  assert.equal(a.split('\t').length, SCAN_HISTORY_COLUMNS.length);
  assert.deepEqual(
    [ra.url, ra.location, ra.normalized_location, ra.work_mode, ra.metro, ra.jd_file, ra.salary_min, ra.salary_max, ra.salary_currency, ra.seniority, ra.title_level, ra.pay_mid, ra.period_original, ra.pay_type, ra.pay_source, ra.pay_raw, ra.closes_at, ra.employment_type],
    ['https://a.example/1', 'Austin, TX', 'Austin, TX', 'hybrid', 'Austin, TX', 'jds/a.md', '95000', '125000', 'USD', 'senior', 'Sr', '110000', 'year', 'base', 'employer careers API', '95-125k USD', '2026-12-31', 'full_time'],
  );
  assert.ok(!a.includes('old label'), 'the retired column is dropped');
  const rb = parseScanHistoryLine(b);
  assert.deepEqual([rb.status, rb.normalized_location, rb.work_mode, rb.salary_min, rb.closes_at], ['skipped_title', 'Remote (US)', '', '', '']);
});

test('the layout move is idempotent', () => {
  const once = migrateScanHistory(`${V1_HEADER}\n${V1_A}\n${V1_B}\n`, { backfill: true });
  const twice = migrateScanHistory(once.text, { backfill: true });
  assert.equal(twice.changed, false);
  assert.equal(twice.text, once.text);
  assert.equal(twice.relaidRows, 0);
});

test('a short old row keeps its cells and pads the rest', () => {
  const short = V1_A.split('\t').slice(0, 16).join('\t');
  const r = migrateScanHistory(`${V1_HEADER}\n${short}\n`);
  const row = parseScanHistoryLine(r.text.split('\n')[1]);
  assert.deepEqual([row.salary_min, row.salary_max, row.closes_at], ['95000', '', '']);
});

test('a new-layout row under the old header, or a row wider than the old layout, refuses the whole file', () => {
  const newRow = SCAN_HISTORY_COLUMNS.map((name) => ({ url: 'https://c.example/3', closes_at: '2026-12-31', employment_type: 'contract' })[name] ?? '').join('\t');
  const mixed = `${V1_HEADER}\n${V1_A}\n${newRow}\n`;
  const r = migrateScanHistory(mixed);
  assert.match(r.refused, /already in the new one/);
  assert.equal(r.text, mixed);
  assert.match(migrateScanHistory(`${V1_HEADER}\n${V1_A}\textra\n`).refused, /wider/);
});

test('CLI: an old fork-layout file moves with --apply and a second run reports nothing to do', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'co-migrate-v1-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const file = join(dir, 'scan-history.tsv');
  const v1 = `${V1_HEADER}\n${V1_A}\n${V1_B}\n`;
  writeFileSync(file, v1);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('CAREER_OPS_')));
  const run = (args) => spawnSync(process.execPath, [CLI, '--file', file, ...args], { cwd: dir, env: { ...env, CAREER_OPS_ROOT: dir }, encoding: 'utf8', timeout: 30_000 });
  const dry = run([]);
  assert.match(dry.stdout, /rows moved to the current layout: 2/);
  assert.equal(readFileSync(file, 'utf8'), v1);
  assert.equal(run(['--apply']).status, 0);
  assert.equal(readFileSync(`${file}.bak`, 'utf8'), v1);
  assert.equal(readFileSync(file, 'utf8').split('\n')[0], CURRENT_HEADER);
  assert.match(run(['--apply']).stdout, /Already on the current layout/);
});
