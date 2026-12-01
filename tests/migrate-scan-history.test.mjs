import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CURRENT_HEADER, FORK_V1_COLUMNS, FORK_V2_COLUMNS, migrateScanHistory } from '../migrate-scan-history.mjs';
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
    [ra.url, ra.location, ra.normalized_location, ra.work_mode, ra.metro, ra.salary_min, ra.salary_max, ra.salary_currency, ra.seniority, ra.title_level, ra.period_original, ra.pay_source, ra.pay_raw, ra.closes_at, ra.employment_type],
    ['https://a.example/1', 'Austin, TX', 'Austin, TX', 'hybrid', 'Austin, TX', '95000', '125000', 'USD', 'senior', 'Sr', 'year', 'employer careers API', '95-125k USD', '2026-12-31', 'full_time'],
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

const DROPPED = ['jd_file', 'pay_mid', 'pay_type'];

test('the current layout carries no jd_file, pay_mid, or pay_type column', () => {
  for (const name of DROPPED) assert.ok(!SCAN_HISTORY_COLUMNS.includes(name), name);
  assert.equal(SCAN_HISTORY_COLUMNS.length, 28);
  assert.deepEqual(SCAN_HISTORY_COLUMNS, FORK_V2_COLUMNS.filter((name) => !DROPPED.includes(name)));
});

const V2_HEADER = FORK_V2_COLUMNS.join('\t');
const V2_FIELDS = { url: 'https://d.example/4', first_seen: '2026-12-10', portal: 'workday', title: 'Coordinator', company: 'Lab', status: 'added', jd_file: 'jds/d.md', salary_min: '20', salary_max: '24', salary_currency: 'USD', pay_mid: '22', period_original: 'hour', pay_type: '', pay_source: 'employer careers API', pay_raw: '20-24 USD', title_level: 'IC' };
const v2Row = (fields) => FORK_V2_COLUMNS.map((name) => fields[name] ?? '').join('\t');
const newLayoutRow = (fields) => SCAN_HISTORY_COLUMNS.map((name) => fields[name] ?? '').join('\t');

test('a 31-column file drops jd_file, pay_mid and pay_type by name; a row the new scanner appended stays as is', () => {
  const appended = newLayoutRow({ url: 'https://e.example/5', status: 'added', salary_min: '30', salary_max: '40', pay_raw: '30-40 USD' });
  const short = 'https://f.example/6\t2026-01-02\tlever\tTeller\tBank\tskipped_title';
  const r = migrateScanHistory(`${V2_HEADER}\n${v2Row(V2_FIELDS)}\n${appended}\n${short}\n`);
  assert.equal(r.refused, null);
  assert.equal(r.relaidRows, 1);
  const [header, a, b, c] = r.text.trimEnd().split('\n');
  assert.equal(header, CURRENT_HEADER);
  assert.equal(a.split('\t').length, 28);
  const ra = parseScanHistoryLine(a);
  assert.deepEqual([ra.url, ra.salary_min, ra.salary_max, ra.salary_currency, ra.period_original, ra.pay_source, ra.pay_raw, ra.title_level],
    ['https://d.example/4', '20', '24', 'USD', 'hour', 'employer careers API', '20-24 USD', 'IC']);
  assert.ok(!a.includes('jds/d.md'));
  assert.equal(b, appended);
  assert.equal(c, short);
  const again = migrateScanHistory(r.text);
  assert.equal(again.changed, false);
});

test('a row of another width under the 31-column header refuses the file', () => {
  const odd = v2Row(V2_FIELDS).split('\t').slice(0, 25).join('\t');
  const text = `${V2_HEADER}\n${v2Row(V2_FIELDS)}\n${odd}\n`;
  const r = migrateScanHistory(text);
  assert.match(r.refused, /neither the 31-column layout nor the current one/);
  assert.equal(r.text, text);
});

test('CLI: --backup-suffix names the backup and leaves an older .bak alone', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'co-migrate-v2-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const file = join(dir, 'scan-history.tsv');
  const v2 = `${V2_HEADER}\n${v2Row(V2_FIELDS)}\n`;
  writeFileSync(file, v2);
  writeFileSync(`${file}.bak`, 'older backup');
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('CAREER_OPS_')));
  const run = (args) => spawnSync(process.execPath, [CLI, '--file', file, ...args], { cwd: dir, env: { ...env, CAREER_OPS_ROOT: dir }, encoding: 'utf8', timeout: 30_000 });
  const applied = run(['--apply', '--backup-suffix', '.bak-20261217']);
  assert.equal(applied.status, 0, applied.stderr);
  assert.equal(readFileSync(`${file}.bak-20261217`, 'utf8'), v2);
  assert.equal(readFileSync(`${file}.bak`, 'utf8'), 'older backup');
  assert.equal(readFileSync(file, 'utf8').split('\n')[0], CURRENT_HEADER);
});
