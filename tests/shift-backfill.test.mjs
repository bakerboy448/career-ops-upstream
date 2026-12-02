import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readShiftFields } from '../lib/shift-fields.mjs';

test('backfill dry-run counts, apply writes, a rerun finds nothing to do', async () => {
  const { backfillShifts } = await import('../backfill-shifts.mjs');
  const { urlIdentity } = await import('../lib/jd-store.mjs');
  const root = mkdtempSync(join(tmpdir(), 'shift-'));
  try {
    mkdirSync(join(root, 'reports'));
    mkdirSync(join(root, 'jds'));
    const url = 'https://example.com/job/1';
    const rep = `# Eval\n\n**URL:** ${url}\n\n## Machine Summary\n\n\`\`\`yaml\ncompany: "A"\nscore: 4\n\`\`\`\n`;
    const r1 = join(root, 'reports', '001-a-2026-01-01.md');
    writeFileSync(r1, rep);
    writeFileSync(join(root, 'reports', '002-b-2026-01-01.md'), rep.replace('/1', '/2'));
    writeFileSync(join(root, 'jds', `2026-01-01_a_mls_${urlIdentity(url)}.md`), `---\nurl: "${url}"\n---\nMLS. Schedule: Nights 11p-7a.\n`);
    const dry = backfillShifts(root);
    assert.deepEqual([dry.counts.total, dry.counts.would_write, dry.counts.no_jd, dry.counts.written], [2, 1, 1, 0]);
    assert.equal(readFileSync(r1, 'utf8'), rep);
    const done = backfillShifts(root, { apply: true });
    assert.equal(done.counts.written, 1);
    assert.equal(readShiftFields(readFileSync(r1, 'utf8')).shift_class, 'night');
    assert.equal(backfillShifts(root).counts.would_write, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
