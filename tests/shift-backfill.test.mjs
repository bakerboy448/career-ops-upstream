import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readShiftFields } from '../lib/shift-fields.mjs';
import { captureIdentity } from '../jd-capture.mjs';
import { backfillShifts, jdBody } from '../backfill-shifts.mjs';

const report = (url) => `# Eval\n\n**URL:** ${url}\n\n## Machine Summary\n\n\`\`\`yaml\ncompany: "A"\nscore: 4\n\`\`\`\n`;
const capture = (url, text) => `# MLS — Example Lab\n\n- **URL:** ${url}\n- **Company:** Example Lab\n\n> Captured verbatim from the browser.\n\n---\n\n${text}\n`;

test('dry-run counts, apply writes, a rerun finds nothing to do', () => {
  const root = mkdtempSync(join(tmpdir(), 'shift-'));
  try {
    mkdirSync(join(root, 'reports'));
    mkdirSync(join(root, 'jds'));
    const url = 'https://example.com/job/1';
    const r1 = join(root, 'reports', '001-a-2026-01-01.md');
    writeFileSync(r1, report(url));
    writeFileSync(join(root, 'reports', '002-b-2026-01-01.md'), report('https://example.com/job/2'));
    writeFileSync(join(root, 'jds', `2026-01-01_example-lab_mls_${captureIdentity(url)}.md`), capture(url, 'Schedule: Nights 11p-7a.'));
    const dry = backfillShifts(root);
    assert.deepEqual([dry.counts.total, dry.counts.would_write, dry.counts.no_jd, dry.counts.written], [2, 1, 1, 0]);
    assert.equal(readFileSync(r1, 'utf8'), report(url));
    assert.equal(backfillShifts(root, { apply: true }).counts.written, 1);
    assert.equal(readShiftFields(readFileSync(r1, 'utf8')).shift_class, 'night');
    assert.equal(backfillShifts(root).counts.would_write, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the capture header is not read as shift text', () => {
  assert.equal(jdBody(capture('https://example.com/job/1', 'Body line.')).trim(), 'Body line.');
  assert.equal(jdBody('---\nurl: "x"\n---\nBody line.\n'), 'Body line.\n');
  assert.equal(jdBody('Plain text.'), 'Plain text.');
});

test('a report with no Machine Summary fence is counted and left alone', () => {
  const root = mkdtempSync(join(tmpdir(), 'shift-'));
  try {
    mkdirSync(join(root, 'reports'));
    mkdirSync(join(root, 'jds'));
    const url = 'https://example.com/job/3';
    const f = join(root, 'reports', '003-c-2026-01-01.md');
    writeFileSync(f, `# Eval\n\n**URL:** ${url}\n`);
    writeFileSync(join(root, 'jds', `2026-01-01_x_y_${captureIdentity(url)}.md`), capture(url, 'Days 7a-3p.'));
    const { counts } = backfillShifts(root, { apply: true });
    assert.deepEqual([counts.no_machine_summary, counts.written], [1, 0]);
    assert.equal(readFileSync(f, 'utf8'), `# Eval\n\n**URL:** ${url}\n`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
