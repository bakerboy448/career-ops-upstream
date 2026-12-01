#!/usr/bin/env node

/**
 * migrate-scan-history.mjs — bring an existing data/scan-history.tsv onto the
 * current column layout (lib/scan-history-columns.mjs).
 *
 * scan-history.tsv is append-only and its header is written once, at file
 * creation. A release that adds columns therefore leaves older files with a
 * header that no longer describes the newest rows. Readers go through
 * parseScanHistoryLine, which reads by the declared order and treats a short
 * row's missing cells as '', so a stale header costs nothing at read time; it
 * only misleads whoever opens the file in a spreadsheet or hands it to an
 * analysis tool that trusts the header.
 *
 * Default: rewrite the header line only. Every data row is left byte-identical.
 *
 * --backfill additionally fills the columns that can be derived from a row's own
 * cells (remote from location and title, seniority from title) and pads each row
 * to the full width. Cells that already hold a value are never overwritten.
 * Columns a past scan never recorded (salary_*, jd_file) stay empty: unrecorded,
 * not zero. Padding turns "absent" into "empty" for cells a row predates, which
 * scanHistoryLineHasColumn can tell apart, so this is opt-in.
 *
 * Usage:
 *   node migrate-scan-history.mjs                   # dry run (default)
 *   node migrate-scan-history.mjs --apply           # rewrite after saving <file>.bak
 *   node migrate-scan-history.mjs --apply --backfill
 *   node migrate-scan-history.mjs --file <path>     # a file other than the data root's
 *   node migrate-scan-history.mjs --json
 */

import { existsSync, readFileSync, writeFileSync } from 'fs';
import path from 'path';
import { isMainModule } from './lib/is-main-module.mjs';
import { getCareerOpsRoot } from './path-resolver.mjs';
import { SCAN_HISTORY_COLUMNS, parseScanHistoryLine } from './lib/scan-history-columns.mjs';
import { deriveSeniority, deriveWorkMode } from './lib/offer-fields.mjs';
import { escapeFormulaCell } from './lib/tsv-formula-escape.mjs';
import { atomicWriteFile } from './scan.mjs';
import { withPipelineLock } from './pipeline-lock.mjs';
import { flagValue, validateFlags } from './lib/cli-flags.mjs';

export const CURRENT_HEADER = SCAN_HISTORY_COLUMNS.join('\t');

const COL = Object.fromEntries(SCAN_HISTORY_COLUMNS.map((name, i) => [name, i]));

/**
 * Migrate scan-history.tsv text. Pure and idempotent.
 *
 * @param {string} text
 * @param {{backfill?: boolean}} [opts]
 * @returns {{text: string, changed: boolean, headerMigrated: boolean,
 *            backfilledRows: number, refused: string|null}}
 */
export function migrateScanHistory(text, { backfill = false } = {}) {
  const raw = String(text ?? '');
  const unchanged = (refused = null) => ({ text: raw, changed: false, headerMigrated: false, backfilledRows: 0, refused });
  if (!raw.trim()) return unchanged('empty file');

  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const endsWithNewline = lines[lines.length - 1] === '';
  if (endsWithNewline) lines.pop();

  // A first line that is not the header is a data row (headerless file).
  // Replacing it would destroy history.
  if (lines[0].split('\t')[0] !== 'url') return unchanged('first line is not a header');

  const out = [CURRENT_HEADER];
  let backfilledRows = 0;
  for (const line of lines.slice(1)) {
    if (!backfill || !line.trim()) { out.push(line); continue; }
    const cells = line.split('\t');
    while (cells.length < SCAN_HISTORY_COLUMNS.length) cells.push('');
    const record = parseScanHistoryLine(line);
    let touched = false;
    const fill = (name, value) => {
      if (cells[COL[name]] === '' && value) { cells[COL[name]] = escapeFormulaCell(value); touched = true; }
    };
    fill('remote', deriveWorkMode({ location: record.location, title: record.title }));
    fill('seniority', deriveSeniority(record.title));
    if (touched) backfilledRows++;
    out.push(cells.join('\t'));
  }

  const migrated = out.join('\n') + (endsWithNewline ? '\n' : '');
  return {
    text: migrated,
    changed: migrated !== raw,
    headerMigrated: lines[0] !== CURRENT_HEADER,
    backfilledRows,
    refused: null,
  };
}

/**
 * Replace the file only if it still holds the snapshot the migration was
 * computed from, under the same lock appendToScanHistory takes, so a scan
 * appending mid-migration cannot lose its rows.
 */
export async function writeMigrated(target, snapshot, text, lockOptions = {}) {
  return withPipelineLock(target, () => {
    if (readFileSync(target, 'utf-8') !== snapshot) {
      return { written: false, reason: 'file changed since it was read' };
    }
    writeFileSync(`${target}.bak`, snapshot, 'utf-8');
    atomicWriteFile(target, text);
    return { written: true, reason: null };
  }, lockOptions);
}

if (isMainModule(import.meta.url)) {
  const argv = process.argv.slice(2);
  const fileArg = flagValue(argv, '--file');
  if (fileArg !== undefined && !fileArg.trim()) {
    console.error('Error: --file requires a non-empty value');
    process.exit(1);
  }
  validateFlags(argv, ['--apply', '--backfill', '--file', '--json', '--help', '-h'], `Usage: node migrate-scan-history.mjs [options]

Preview migration of scan-history.tsv to the current column layout. Writes nothing by default.

Options:
  --apply        Apply after saving the original as <file>.bak
  --backfill     Also fill remote and seniority for existing rows
  --file <path>  Target a file other than the data root's data/scan-history.tsv
  --json         Print a machine-readable summary
  --help, -h     Show help without reading or modifying scan history
`, { valueFlags: ['--file'], requireOperand: true });

  const apply = argv.includes('--apply');
  const asJson = argv.includes('--json');
  const backfill = argv.includes('--backfill');
  const target = fileArg
    ? path.resolve(fileArg)
    : path.join(getCareerOpsRoot(), 'data/scan-history.tsv');

  if (!existsSync(target)) {
    console.error(`No scan-history file at ${target} — nothing to migrate.`);
    process.exit(1);
  }

  const before = readFileSync(target, 'utf-8');
  const result = migrateScanHistory(before, { backfill });

  if (asJson) {
    console.log(JSON.stringify({ file: target, applied: apply && result.changed, ...result, text: undefined }, null, 2));
  } else if (result.refused) {
    console.log(`Refused: ${result.refused} (${target})`);
  } else if (!result.changed) {
    console.log(`Already on the current layout: ${target}`);
  } else {
    console.log(`${target}`);
    console.log(`  header migrated: ${result.headerMigrated}`);
    console.log(`  rows backfilled: ${result.backfilledRows}${backfill ? '' : ' (pass --backfill to fill remote and seniority)'}`);
    console.log(apply ? `  applying — original saved to ${target}.bak` : '  dry run — nothing written. Re-run with --apply to write.');
  }

  if (apply && result.changed) {
    const { written, reason } = await writeMigrated(target, before, result.text);
    if (!written) {
      console.error(`Refused to write ${target}: ${reason}. A scan most likely appended rows `
        + 'while this was migrating. Nothing was changed — re-run the command.');
      process.exit(2);
    }
  }
}
