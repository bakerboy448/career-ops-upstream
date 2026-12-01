import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MIN_JD_CHARS, findTextCapture, lookupScanHistory, saveJdText, toPlainText, urlIdentity } from '../lib/jd-store.mjs';
import { SCAN_HISTORY_COLUMNS } from '../lib/scan-history-columns.mjs';

const CLI = fileURLToPath(new URL('../jd-store.mjs', import.meta.url));
const URL1 = 'https://boards.greenhouse.io/acme/jobs/123';
const BODY = 'Responsibilities: monitor transactions for suspicious activity and file SARs. '.repeat(8);

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'co-jd-store-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return dir;
}

test('saves a capture with a YAML header and the full text', (t) => {
  const jdsDir = join(scratch(t), 'jds');
  const r = saveJdText({
    jdsDir, url: URL1, text: BODY, date: '2026-10-20',
    fields: { company: 'Acme Bank', title: 'Senior BSA Analyst', posted_at: '2026-10-01', location: 'Chicago, IL',
      remote: 'hybrid', seniority: 'senior', salary_min: '90000', salary_max: '120000', salary_currency: 'USD', source: 'greenhouse-api' },
  });
  assert.equal(r.status, 'saved');
  assert.equal(r.filename, `2026-10-20_acme-bank_senior-bsa-analyst_${urlIdentity(URL1)}.md`);
  const content = readFileSync(join(jdsDir, r.filename), 'utf8');
  assert.match(content, /^---\nurl: "https:\/\/boards\.greenhouse\.io\/acme\/jobs\/123"\ncompany: "Acme Bank"\n/);
  assert.match(content, /\nposted_at: "2026-10-01"\n/);
  assert.match(content, /\nsalary_currency: "USD"\n/);
  assert.ok(content.includes(BODY.trim()), 'full JD text is present');
  assert.equal(content.split('\n---\n').length, 2, 'exactly one header block');
});

test('a second save for the same URL keeps the first file', (t) => {
  const jdsDir = join(scratch(t), 'jds');
  const first = saveJdText({ jdsDir, url: URL1, text: BODY, date: '2026-10-20', fields: { company: 'Acme' } });
  const second = saveJdText({ jdsDir, url: URL1, text: BODY + ' changed', date: '2026-10-25', fields: { company: 'Acme' } });
  assert.equal(second.status, 'exists');
  assert.equal(second.filename, first.filename);
  assert.deepEqual(readdirSync(jdsDir), [first.filename]);
  assert.equal(findTextCapture(jdsDir, URL1), first.filename);
});

test('header values are quoted so hostile text cannot break the YAML', (t) => {
  const jdsDir = join(scratch(t), 'jds');
  const r = saveJdText({ jdsDir, url: URL1, text: BODY, date: '2026-10-20',
    fields: { company: 'Evil"\ninjected: true', title: 'a: b # c' } });
  const header = readFileSync(join(jdsDir, r.filename), 'utf8').split('\n---\n')[0];
  assert.ok(!/^injected:/m.test(header));
  assert.match(header, /company: "Evil\\" injected: true"/);
});

test('short text, login walls and non-http URLs are skipped without writing', (t) => {
  const jdsDir = join(scratch(t), 'jds');
  const short = saveJdText({ jdsDir, url: URL1, text: 'x'.repeat(MIN_JD_CHARS - 1) });
  assert.equal(short.status, 'skipped');
  const wall = saveJdText({ jdsDir, url: URL1, text: `Please enable JavaScript to view this job. ${'filler words '.repeat(60)}` });
  assert.equal(wall.status, 'skipped');
  assert.match(wall.reason, /JavaScript/);
  const badUrl = saveJdText({ jdsDir, url: 'file:///etc/passwd', text: BODY });
  assert.equal(badUrl.status, 'skipped');
  assert.equal(existsSync(jdsDir), false, 'nothing was created');
});

test('HTML input is reduced to text with line breaks kept', () => {
  const text = toPlainText('<html><body><h1>Analyst</h1><p>Do things &amp; stuff</p><ul><li>One</li><li>Two</li></ul><script>evil()</script></body></html>');
  assert.ok(!text.includes('<') && !text.includes('evil'));
  assert.match(text, /Analyst\n/);
  assert.match(text, /Do things & stuff/);
  assert.match(text, /- One\n- Two/);
  assert.equal(toPlainText('plain text stays\n\n\nas is'), 'plain text stays\n\n\nas is');
});

function historyLine(values) {
  return SCAN_HISTORY_COLUMNS.map((c) => values[c] ?? '').join('\t');
}

test('lookupScanHistory returns the last row for the exact URL', (t) => {
  const dir = scratch(t);
  const file = join(dir, 'scan-history.tsv');
  writeFileSync(file, `${SCAN_HISTORY_COLUMNS.join('\t')}\n`
    + `${historyLine({ url: URL1, company: 'Old', title: 'T' })}\n`
    + `${historyLine({ url: `${URL1}9`, company: 'Other' })}\n`
    + `${historyLine({ url: URL1, company: 'Acme', title: 'Analyst', location: 'Remote' })}\n`);
  assert.equal(lookupScanHistory(file, URL1).company, 'Acme');
  assert.equal(lookupScanHistory(file, 'https://nope.example/x'), null);
  assert.equal(lookupScanHistory(join(dir, 'missing.tsv'), URL1), null);
});

test('CLI fills the header from the scan-history row and prints the capture path', (t) => {
  const root = scratch(t);
  mkdirSync(join(root, 'data'));
  writeFileSync(join(root, 'data', 'scan-history.tsv'), `${SCAN_HISTORY_COLUMNS.join('\t')}\n`
    + `${historyLine({ url: URL1, portal: 'greenhouse-api', company: 'Acme', title: 'Senior Analyst', location: 'Remote - USA',
      posted_at: '2026-10-02', salary_min: '100000', salary_max: '130000', salary_currency: 'USD' })}\n`);
  const jdFile = join(root, 'jd.txt');
  writeFileSync(jdFile, BODY);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('CAREER_OPS_')));
  const run = spawnSync(process.execPath, [CLI, '--url', URL1, '--file', jdFile, '--date', '2026-10-20'],
    { env: { ...env, CAREER_OPS_ROOT: root }, encoding: 'utf8', timeout: 30_000 });
  assert.equal(run.status, 0, run.stderr);
  const rel = run.stdout.trim();
  assert.match(rel, /^jds\/2026-10-20_acme_senior-analyst_[0-9a-f]{16}\.md$/);
  const content = readFileSync(join(root, rel), 'utf8');
  assert.match(content, /\nposted_at: "2026-10-02"\n/);
  assert.match(content, /\nremote: "remote"\n/);
  assert.match(content, /\nseniority: "senior"\n/);
  assert.match(content, /\nsalary_max: "130000"\n/);
  assert.match(content, /\nsource: "greenhouse-api"\n/);

  const again = spawnSync(process.execPath, [CLI, '--url', URL1, '--file', jdFile], { env: { ...env, CAREER_OPS_ROOT: root }, encoding: 'utf8', timeout: 30_000 });
  assert.equal(again.status, 0);
  assert.equal(again.stdout.trim(), rel);

  const thin = join(root, 'thin.txt');
  writeFileSync(thin, 'too short');
  const skipped = spawnSync(process.execPath, [CLI, '--url', `${URL1}4`, '--file', thin], { env: { ...env, CAREER_OPS_ROOT: root }, encoding: 'utf8', timeout: 30_000 });
  assert.equal(skipped.status, 1);
  assert.match(skipped.stderr, /skipped/);
});
