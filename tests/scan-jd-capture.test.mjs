import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { captureJdTexts, formatScanHistoryRow } from '../scan.mjs';
import { SCAN_HISTORY_COLUMNS, parseScanHistoryLine } from '../lib/scan-history-columns.mjs';

const DESC = 'Responsibilities include transaction monitoring and SAR filing for the bank. '.repeat(8);

function offer(over = {}) {
  return {
    url: 'https://boards.greenhouse.io/acme/jobs/777', source: 'greenhouse-api', company: 'Acme', title: 'Senior BSA Analyst',
    location: 'Remote - USA', postedAt: Date.UTC(2026, 9, 1), description: DESC,
    salary: { min: 95000, max: 125000, currency: 'usd' }, ...over,
  };
}

test('scan-history row carries salary, work mode, seniority and the capture path', () => {
  const row = parseScanHistoryLine(formatScanHistoryRow({ ...offer(), jdFile: 'jds/x.md' }, '2026-10-20'));
  assert.equal(row.posted_at, '2026-10-01');
  assert.equal(row.location, 'Remote - USA');
  assert.equal(row.normalized_location, 'Remote (US)');
  assert.equal(row.salary_min, '95000');
  assert.equal(row.salary_max, '125000');
  assert.equal(row.salary_currency, 'USD');
  assert.equal(row.work_mode, 'remote');
  assert.equal(row.seniority, 'senior');
  assert.equal(row.jd_file, 'jds/x.md');
});

test('an offer with no extra data leaves the new cells empty', () => {
  const line = formatScanHistoryRow({ url: 'https://x.example/1', source: 's', company: 'C', title: 'Analyst' }, '2026-10-20');
  assert.equal(line.split('\t').length, SCAN_HISTORY_COLUMNS.length);
  const row = parseScanHistoryLine(line);
  assert.deepEqual([row.salary_min, row.salary_max, row.salary_currency, row.work_mode, row.jd_file], ['', '', '', '', '']);
  assert.equal(row.seniority, 'mid');
});

test('captureJdTexts saves described offers, links them, and skips the rest', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'co-scan-jd-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const jdsDir = join(dir, 'jds');
  const withText = offer();
  const noText = offer({ url: 'https://x.example/2', description: undefined });
  const saved = captureJdTexts([withText, noText], '2026-10-20', jdsDir);
  assert.equal(saved, 1);
  assert.match(withText.jdFile, /^jds\/2026-10-20_acme_senior-bsa-analyst_[0-9a-f]{16}\.md$/);
  assert.equal(noText.jdFile, undefined);
  const files = readdirSync(jdsDir);
  assert.equal(files.length, 1);
  const content = readFileSync(join(jdsDir, files[0]), 'utf8');
  assert.match(content, /\nsalary_min: "95000"\n/);
  assert.match(content, /\nremote: "remote"\n/);
  assert.ok(content.includes(DESC.trim()));

  assert.equal(captureJdTexts([offer()], '2026-10-21', jdsDir), 0, 'a repeat scan keeps the first capture');
  assert.equal(readdirSync(jdsDir).length, 1);
});
