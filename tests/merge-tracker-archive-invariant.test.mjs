// tests/merge-tracker-archive-invariant.test.mjs — a tracker-addition TSV must
// never reach tracker-additions/merged/ unless its row is actually reflected
// in applications.md (added, updated, or a documented no-op skip).
//
// Root cause (report 2080/SoFi, batch id 58, 2026-09): the archive step
// computed `archivable` as "every pending TSV except the ones explicitly
// pushed onto failedAdditions" — a BLACKLIST that only covered the single
// "duplicate row could not be located to update" failure. Every other
// `continue` in the per-file loop (a malformed TSV rejected by
// parseTsvContent, and any future skip nobody remembered to push onto
// failedAdditions) left the file eligible for archiving with no row ever
// written and no evidence trail. Driven as a CLI integration test through the
// CAREER_OPS_TRACKER / CAREER_OPS_ADDITIONS / CAREER_OPS_BATCH_STATE env
// overrides, matching tests/merge-tracker.test.mjs.
import { pass, fail, NODE, ROOT } from './helpers.mjs';
import { join } from 'path';
import { spawnSync } from 'child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync } from 'fs';
import { tmpdir } from 'os';

console.log('\nmerge-tracker.mjs — archive-only-what-was-written invariant');

// merge-tracker refuses headerless additions by default (#6062).
const TSV_HEADER = ['num', 'date', 'company', 'role', 'status', 'score', 'pdf', 'report', 'notes'].join('\t') + '\n';

const TRACKER_HEADER = [
  '# Applications Tracker',
  '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
  '',
].join('\n');

/**
 * One merge run in an isolated workspace.
 *
 * @param {Record<string,string>} additions - TSV filename → file content.
 * @param {{rows?: string, batchState?: string}} [opts]
 * @returns {{tracker: string, output: string, exitCode: number, archived: string[], pending: string[]}}
 */
function runMerge(additions, opts = {}) {
  const work = mkdtempSync(join(tmpdir(), 'cops-merge-invariant-'));
  try {
    const tracker = join(work, 'applications.md');
    const addsDir = join(work, 'adds');
    const batchStateFile = join(work, 'batch-state.tsv');
    mkdirSync(addsDir, { recursive: true });
    writeFileSync(tracker, TRACKER_HEADER + (opts.rows ?? ''));
    writeFileSync(batchStateFile, opts.batchState ?? 'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries\n');
    for (const [name, content] of Object.entries(additions)) {
      writeFileSync(join(addsDir, name), content);
    }
    // spawnSync, not execFileSync: execFileSync's return value on a
    // SUCCESSFUL (exit 0) run is stdout only, and the "left pending" warning
    // this suite asserts on goes to stderr — an exit-0 case would silently
    // never see it. spawnSync always hands back both streams.
    const result = spawnSync(NODE, [join(ROOT, 'merge-tracker.mjs')], {
      encoding: 'utf-8',
      timeout: 30000,
      env: {
        ...process.env,
        CAREER_OPS_TRACKER: tracker,
        CAREER_OPS_ADDITIONS: addsDir,
        CAREER_OPS_BATCH_STATE: batchStateFile,
      },
    });
    const output = String(result.stdout ?? '') + String(result.stderr ?? '');
    const exitCode = result.status ?? -1;
    const mergedDir = join(addsDir, 'merged');
    return {
      tracker: readFileSync(tracker, 'utf-8'),
      output,
      exitCode,
      archived: existsSync(mergedDir) ? readdirSync(mergedDir) : [],
      pending: readdirSync(addsDir).filter(f => f.endsWith('.tsv')),
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

// --- A malformed TSV must stay pending, never archived ---
{
  // Four fields: below parseTsvContent's 8-field minimum, so addition is null
  // and the row is never written anywhere.
  const malformed = '999\t2026-09-01\tBadCo\tBad Role\n';
  const r = runMerge({ '999.tsv': malformed });

  if (!r.tracker.includes('BadCo')) {
    pass('a malformed TSV never gets its row written into the tracker');
  } else {
    fail('a malformed TSV never gets its row written into the tracker', `tracker unexpectedly contains BadCo:\n${r.tracker}`);
  }

  if (!r.archived.includes('999.tsv')) {
    pass('a malformed TSV whose row was never written is NOT archived to merged/');
  } else {
    fail('a malformed TSV whose row was never written is NOT archived to merged/', `999.tsv was archived: ${r.archived.join(', ')}`);
  }

  if (r.pending.includes('999.tsv')) {
    pass('the malformed TSV stays pending in tracker-additions/ for re-inspection');
  } else {
    fail('the malformed TSV stays pending in tracker-additions/ for re-inspection', `pending: ${r.pending.join(', ')}`);
  }

  // Exit 0, not 1: batch-runner.sh runs `node merge-tracker.mjs` under
  // `set -e` with no `||` fallback, so escalating a routine malformed TSV to
  // a hard failure would abort reconcile-pipeline.mjs and verify-pipeline.mjs
  // for the whole batch over one bad input among (typically) dozens. The
  // safety property is "never archived without landing", not "any skip is
  // fatal" -- fatal stays reserved for the genuine internal-consistency case
  // (a row found once and then not found again to update).
  if (r.exitCode === 0) {
    pass('a run that leaves a malformed TSV pending still exits zero (does not abort the batch)');
  } else {
    fail('a run that leaves a malformed TSV pending still exits zero (does not abort the batch)', `exitCode=${r.exitCode}\n${r.output}`);
  }

  if (/no confirmed outcome/.test(r.output)) {
    pass('the unresolved-outcome reason is logged for operator visibility');
  } else {
    fail('the unresolved-outcome reason is logged for operator visibility', r.output);
  }
}

// --- A genuinely safe, documented skip (FAILED_REPORT_NUMBERS refusal) is
// still archived, so the fix does not regress the legitimate-skip path ---
{
  const batchState = [
    'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries',
    '77\thttps://example.com/job/77\tfailed\t2026-09-01T00:00:00Z\t2026-09-01T00:01:00Z\t3005\t-\tfabricated\t1',
    '',
  ].join('\n');
  const suspect = [3005, '2026-09-01', 'SuspectCo', 'Suspect Role', 'Evaluated', '4.9/5', '❌',
    '[3005](reports/3005-suspectco.md)', 'fabricated result the worker itself marked failed'].join('\t') + '\n';
  const r = runMerge({ '77.tsv': suspect }, { batchState });

  if (!r.tracker.includes('SuspectCo')) {
    pass('a report the batch runner marked failed never lands its row (fabrication guard intact)');
  } else {
    fail('a report the batch runner marked failed never lands its row (fabrication guard intact)', r.tracker);
  }

  if (r.pending.includes('77.tsv') && !r.archived.includes('77.tsv')) {
    pass('the fabrication-guard skip stays pending for the re-run its warning asks for');
  } else {
    fail('the fabrication-guard skip stays pending for the re-run its warning asks for', `archived=${r.archived.join(',')} pending=${r.pending.join(',')}`);
  }

  if (r.exitCode === 0) {
    pass('a run containing only documented safe skips exits zero');
  } else {
    fail('a run containing only documented safe skips exits zero', `exitCode=${r.exitCode}\n${r.output}`);
  }
}

// --- Control: a genuine new-entry add is still written AND archived ---
{
  const good = TSV_HEADER + [4001, '2026-09-01', 'GoodCo', 'Good Role', 'Evaluated', '4.0/5', '❌',
    '[4001](reports/4001-goodco.md)', 'a real evaluation'].join('\t') + '\n';
  const r = runMerge({ '55.tsv': good });

  if (r.tracker.includes('GoodCo') && r.archived.includes('55.tsv') && !r.pending.includes('55.tsv')) {
    pass('a genuine new-entry add still lands its row AND archives the TSV');
  } else {
    fail('a genuine new-entry add still lands its row AND archives the TSV', `tracker has GoodCo=${r.tracker.includes('GoodCo')} archived=${r.archived.join(',')} pending=${r.pending.join(',')}`);
  }

  if (r.exitCode === 0) {
    pass('a run with only a successful add exits zero');
  } else {
    fail('a run with only a successful add exits zero', `exitCode=${r.exitCode}\n${r.output}`);
  }
}

// --- Batch-id collision: a retry reusing an id already present in merged/
// must not clobber the earlier evaluation's archived evidence ---
{
  const work = mkdtempSync(join(tmpdir(), 'cops-merge-collision-'));
  try {
    const tracker = join(work, 'applications.md');
    const addsDir = join(work, 'adds');
    const mergedDir = join(addsDir, 'merged');
    mkdirSync(mergedDir, { recursive: true });
    writeFileSync(tracker, TRACKER_HEADER);
    // A prior evaluation for batch id 58 already merged under report 2001.
    const priorMerged = [2001, '2026-08-01', 'FirstCo', 'First Role', 'Evaluated', '1.0/5', '❌',
      '[2001](reports/2001-firstco.md)', 'earlier attempt'].join('\t') + '\n';
    writeFileSync(join(mergedDir, '58.tsv'), priorMerged);
    writeFileSync(tracker, TRACKER_HEADER
      + '| 2001 | 2026-08-01 | FirstCo | First Role | 1.0/5 | SKIP | ❌ | [2001](reports/2001-firstco.md) | earlier attempt |\n');
    // A retry for the SAME batch id, different report number, distinct company.
    const retry = TSV_HEADER + [2080, '2026-09-01', 'SecondCo', 'Second Role', 'Evaluated', '2.4/5', '❌',
      '[2080](reports/2080-secondco.md)', 'retry attempt'].join('\t') + '\n';
    writeFileSync(join(addsDir, '58.tsv'), retry);

    // spawnSync, not execFileSync: the collision warning goes to stderr, and
    // execFileSync's return value on a SUCCESSFUL run is stdout only — a
    // stderr-only assertion would silently never see it on the happy path.
    const result = spawnSync(NODE, [join(ROOT, 'merge-tracker.mjs')], {
      encoding: 'utf-8', timeout: 30000,
      env: { ...process.env, CAREER_OPS_TRACKER: tracker, CAREER_OPS_ADDITIONS: addsDir },
    });
    const output = String(result.stdout ?? '') + String(result.stderr ?? '');
    const exitCode = result.status ?? -1;
    const trackerText = readFileSync(tracker, 'utf-8');
    const mergedFiles = readdirSync(mergedDir);
    const priorStillIntact = readFileSync(join(mergedDir, '58.tsv'), 'utf-8').includes('FirstCo');
    const retryArchivedSomewhere = mergedFiles.some(f => readFileSync(join(mergedDir, f), 'utf-8').includes('SecondCo'));

    if (trackerText.includes('SecondCo')) {
      pass('a retry reusing a merged batch id still gets its row written into the tracker');
    } else {
      fail('a retry reusing a merged batch id still gets its row written into the tracker', trackerText);
    }

    if (priorStillIntact) {
      pass('the PRIOR evaluation\'s archived TSV survives, unclobbered, at 58.tsv');
    } else {
      fail('the PRIOR evaluation\'s archived TSV survives, unclobbered, at 58.tsv', readFileSync(join(mergedDir, '58.tsv'), 'utf-8'));
    }

    if (retryArchivedSomewhere) {
      pass('the retry\'s TSV is archived too, under a disambiguated name (no evidence lost)');
    } else {
      fail('the retry\'s TSV is archived too, under a disambiguated name (no evidence lost)', `merged/ contains: ${mergedFiles.join(', ')}`);
    }

    if (/already exists in merged\/ \(batch id reused/.test(output)) {
      pass('the batch-id collision is logged, not silently resolved');
    } else {
      fail('the batch-id collision is logged, not silently resolved', output);
    }

    if (exitCode === 0) {
      pass('a batch-id-collision run that still lands both rows exits zero');
    } else {
      fail('a batch-id-collision run that still lands both rows exits zero', `exitCode=${exitCode}\n${output}`);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
