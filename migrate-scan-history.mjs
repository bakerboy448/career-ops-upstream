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
 * One-time layout move: before upstream added `normalized_location`,
 * `work_mode` and `metro` (columns 18-20), this fork carried its own 31-column
 * layout. A file whose header is that old layout, whole or cut short after
 * `listing_key`'s successor, is re-laid out cell by cell onto the current
 * order, by column name: `remote` becomes `work_mode`, `retired_28` is dropped,
 * and `normalized_location` takes the old `location` cell (the fork wrote the
 * canonical form there). The header is what tells the two layouts apart; a file
 * already on the current header is never touched, so a second run changes
 * nothing.
 *
 * Second layout move (2026-12-17): the 31-column layout dropped jd_file,
 * pay_mid and pay_type. Under that header a 31-cell row loses those three
 * cells, and a row already at the current width is left as it is.
 *
 * Default: rewrite the header line only. Every data row is left byte-identical.
 *
 * --backfill additionally fills the columns that can be derived from a row's own
 * cells (work_mode from location and title, seniority from title) and pads each row
 * to the full width. Cells that already hold a value are never overwritten.
 * Columns a past scan never recorded (salary_*) stay empty: unrecorded,
 * not zero. Padding turns "absent" into "empty" for cells a row predates, which
 * scanHistoryLineHasColumn can tell apart, so this is opt-in.
 *
 * Usage:
 *   node migrate-scan-history.mjs                   # dry run (default)
 *   node migrate-scan-history.mjs --apply           # rewrite after saving <file>.bak
 *   node migrate-scan-history.mjs --apply --backup-suffix .bak-20261217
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

// The fork's layout before upstream's columns 18-21: salary_min sat where
// closes_at now does, so the header alone says which layout the rows follow.
export const FORK_V1_COLUMNS = Object.freeze([
  'url', 'first_seen', 'portal', 'title', 'company', 'status', 'location', 'fingerprint',
  'posted_at', 'trust_score', 'trust_flags', 'normalized_company', 'requisition_id', 'language',
  'listing_key', 'salary_min', 'salary_max', 'salary_currency', 'remote', 'seniority', 'jd_file',
  'metro', 'title_level', 'pay_mid', 'period_original', 'pay_type', 'pay_source', 'retired_28',
  'pay_raw', 'closes_at', 'employment_type',
]);
const FORK_V1_RENAMED = Object.freeze({ remote: 'work_mode' });

// The 31-column layout before jd_file, pay_mid and pay_type were dropped
// (2026-12-17): no reader used them, and pay_mid is the midpoint of
// salary_min and salary_max.
export const FORK_V2_COLUMNS = Object.freeze([
  'url', 'first_seen', 'portal', 'title', 'company', 'status', 'location', 'fingerprint',
  'posted_at', 'trust_score', 'trust_flags', 'normalized_company', 'requisition_id', 'language',
  'listing_key', 'closes_at', 'employment_type', 'normalized_location', 'work_mode', 'metro',
  'jd_file', 'salary_min', 'salary_max', 'salary_currency', 'seniority', 'title_level',
  'pay_mid', 'period_original', 'pay_type', 'pay_source', 'pay_raw',
]);

/** True when the header's cells are the first n cells of the fork's old layout, n past `listing_key`. */
function isForkV1Header(cells) {
  return cells.length > 15 && cells.length <= FORK_V1_COLUMNS.length
    && cells.every((name, i) => name === FORK_V1_COLUMNS[i]);
}

function relayoutForkV1Row(line) {
  const old = line.split('\t');
  const cells = new Array(SCAN_HISTORY_COLUMNS.length).fill('');
  FORK_V1_COLUMNS.forEach((name, i) => {
    const target = SCAN_HISTORY_COLUMNS.indexOf(FORK_V1_RENAMED[name] ?? name);
    if (target >= 0 && i < old.length) cells[target] = old[i];
  });
  if (old.length > FORK_V1_COLUMNS.length) return null;
  // A scan on the new code that appended before this ran leaves a new-layout
  // row under the old header: its salary cells would hold a date or a place.
  const numeric = (v) => v === undefined || v === '' || /^\d+(\.\d+)?$/.test(v);
  if (!numeric(old[15]) || !numeric(old[16]) || !(old[17] === undefined || old[17] === '' || /^[A-Z]{3}$/.test(old[17]))) return null;
  if (cells[COL.normalized_location] === '') cells[COL.normalized_location] = cells[COL.location];
  return cells.join('\t');
}

const COL = Object.fromEntries(SCAN_HISTORY_COLUMNS.map((name, i) => [name, i]));

/** True when the header is the 31-column layout, whole or cut short past `metro`. */
function isForkV2Header(cells) {
  return cells.length > 20 && cells.length <= FORK_V2_COLUMNS.length
    && cells.every((name, i) => name === FORK_V2_COLUMNS[i]);
}

const FORK_V2_KEEP = FORK_V2_COLUMNS.map((name) => SCAN_HISTORY_COLUMNS.includes(name));

/**
 * One row under the 31-column header. Every scanner wrote full-width rows, so
 * width says the layout: 31 cells drop the three columns, the current width is
 * a row the new scanner appended before this ran, and a row that stops at
 * `metro` or before is the same in both. Any other width returns null.
 */
function relayoutForkV2Row(line) {
  const cells = line.split('\t');
  if (cells.length === FORK_V2_COLUMNS.length) return { line: cells.filter((_, i) => FORK_V2_KEEP[i]).join('\t'), moved: true };
  if (cells.length === SCAN_HISTORY_COLUMNS.length || cells.length <= COL.metro + 1) return { line, moved: false };
  return null;
}

/**
 * Migrate scan-history.tsv text. Pure and idempotent.
 *
 * @param {string} text
 * @param {{backfill?: boolean}} [opts]
 * @returns {{text: string, changed: boolean, headerMigrated: boolean,
 *            relaidRows: number, backfilledRows: number, refused: string|null}}
 */
export function migrateScanHistory(text, { backfill = false } = {}) {
  const raw = String(text ?? '');
  const unchanged = (refused = null) => ({ text: raw, changed: false, headerMigrated: false, relaidRows: 0, backfilledRows: 0, refused });
  if (!raw.trim()) return unchanged('empty file');

  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const endsWithNewline = lines[lines.length - 1] === '';
  if (endsWithNewline) lines.pop();

  // A first line that is not the header is a data row (headerless file).
  // Replacing it would destroy history.
  if (lines[0].split('\t')[0] !== 'url') return unchanged('first line is not a header');

  const forkV1 = isForkV1Header(lines[0].split('\t'));
  const forkV2 = isForkV2Header(lines[0].split('\t'));
  const out = [CURRENT_HEADER];
  let backfilledRows = 0;
  let relaidRows = 0;
  for (let line of lines.slice(1)) {
    if (forkV1 && line.trim()) {
      const moved = relayoutForkV1Row(line);
      if (moved === null) return unchanged('a row is wider than the old layout, or already in the new one under the old header');
      line = moved;
      relaidRows++;
    } else if (forkV2 && line.trim()) {
      const moved = relayoutForkV2Row(line);
      if (moved === null) return unchanged('a row is neither the 31-column layout nor the current one');
      line = moved.line;
      if (moved.moved) relaidRows++;
    }
    if (!backfill || !line.trim()) { out.push(line); continue; }
    const cells = line.split('\t');
    while (cells.length < SCAN_HISTORY_COLUMNS.length) cells.push('');
    const record = parseScanHistoryLine(line);
    let touched = false;
    const fill = (name, value) => {
      if (cells[COL[name]] === '' && value) { cells[COL[name]] = escapeFormulaCell(value); touched = true; }
    };
    fill('work_mode', deriveWorkMode({ location: record.location, title: record.title }));
    fill('seniority', deriveSeniority(record.title));
    if (touched) backfilledRows++;
    out.push(cells.join('\t'));
  }

  const migrated = out.join('\n') + (endsWithNewline ? '\n' : '');
  return {
    text: migrated,
    changed: migrated !== raw,
    headerMigrated: lines[0] !== CURRENT_HEADER,
    relaidRows,
    backfilledRows,
    refused: null,
  };
}

/**
 * Replace the file only if it still holds the snapshot the migration was
 * computed from, under the same lock appendToScanHistory takes, so a scan
 * appending mid-migration cannot lose its rows.
 */
export async function writeMigrated(target, snapshot, text, lockOptions = {}, backupSuffix = '.bak') {
  return withPipelineLock(target, () => {
    if (readFileSync(target, 'utf-8') !== snapshot) {
      return { written: false, reason: 'file changed since it was read' };
    }
    writeFileSync(`${target}${backupSuffix}`, snapshot, 'utf-8');
    atomicWriteFile(target, text);
    return { written: true, reason: null };
  }, lockOptions);
}

if (isMainModule(import.meta.url)) {
  const argv = process.argv.slice(2);
  const fileArg = flagValue(argv, '--file');
  const backupSuffix = flagValue(argv, '--backup-suffix') ?? '.bak';
  if (!/^\.[\w.-]+$/.test(backupSuffix)) {
    console.error('Error: --backup-suffix must start with a dot and hold only letters, digits, dots, dashes, and underscores');
    process.exit(1);
  }
  if (fileArg !== undefined && !fileArg.trim()) {
    console.error('Error: --file requires a non-empty value');
    process.exit(1);
  }
  validateFlags(argv, ['--apply', '--backfill', '--file', '--backup-suffix', '--json', '--help', '-h'], `Usage: node migrate-scan-history.mjs [options]

Preview migration of scan-history.tsv to the current column layout. Writes nothing by default.

Options:
  --apply        Apply after saving the original as <file>.bak
  --backup-suffix <s>  Save the original as <file><s> instead (default .bak)
  --backfill     Also fill work_mode and seniority for existing rows
  --file <path>  Target a file other than the data root's data/scan-history.tsv
  --json         Print a machine-readable summary
  --help, -h     Show help without reading or modifying scan history
`, { valueFlags: ['--file', '--backup-suffix'], requireOperand: true });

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
    console.log(`  rows moved to the current layout: ${result.relaidRows}`);
    console.log(`  rows backfilled: ${result.backfilledRows}${backfill ? '' : ' (pass --backfill to fill work_mode and seniority)'}`);
    console.log(apply ? `  applying — original saved to ${target}${backupSuffix}` : '  dry run — nothing written. Re-run with --apply to write.');
  }

  if (apply && result.changed) {
    const { written, reason } = await writeMigrated(target, before, result.text, {}, backupSuffix);
    if (!written) {
      console.error(`Refused to write ${target}: ${reason}. A scan most likely appended rows `
        + 'while this was migrating. Nothing was changed — re-run the command.');
      process.exit(2);
    }
  }
}
