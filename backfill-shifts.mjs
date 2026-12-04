#!/usr/bin/env node
/**
 * backfill-shifts.mjs — add shift_* fields to existing reports.
 *
 * Reads each reports/*.md, finds the captured JD text for its URL in jds/ (.md or .txt), parses
 * the stated shift, hours, weekend and employment type (lib/shift-fields.mjs),
 * and writes the shift_* keys into the report's `## Machine Summary` fence.
 * Deterministic regex parsing, no LLM calls, no network. A report with no saved
 * JD is counted and left alone: nothing is guessed from the report prose.
 *
 * Dry-run is the default: it prints counts and writes nothing.
 *
 * Usage:
 *   node backfill-shifts.mjs [--root DIR] [--json]               # dry-run
 *   node backfill-shifts.mjs --apply --expect N [--root DIR]     # write
 *   node backfill-shifts.mjs --apply --file REPORT [--jd JDFILE]  # one report
 *       (JD from jds/ by the report's URL when --jd is absent)
 *
 * --apply needs --expect N, the would_write count from the dry run; the run
 * aborts before writing when the live count differs. After --apply, run
 * `node tracker.mjs sync` so applications.db picks up the new fields.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { getCareerOpsRoot } from './path-resolver.mjs';
import { findCaptureForUrl } from './jd-capture.mjs';
import { parseShiftFields, readShiftFields, writeShiftFields, SHIFT_FIELDS } from './lib/shift-fields.mjs';
import { writeFileAtomic } from './tracker-utils.mjs';
import { isMainModule } from './lib/is-main-module.mjs';

const REPORT_NAME_RE = /^\d{3,}-(?!\d{2}-\d{2}-).+\.md$/;

const TEXT_CAPTURES = { extensions: ['.md', '.txt'] };

/** The JD text of a saved capture: what follows its provenance header. */
export function jdBody(raw) {
  const yaml = /^---\r?\n[\s\S]*?\r?\n---\r?\n/.exec(raw);
  if (yaml) return raw.slice(yaml[0].length);
  const rule = /^# [^\n]*\n[\s\S]*?\n---\r?\n/.exec(raw);
  return rule ? raw.slice(rule[0].length) : raw;
}

const captureFor = (jdsDir, md) => {
  const url = /^\*\*URL:\*\*\s*(\S+)/m.exec(md)?.[1];
  return url ? findCaptureForUrl(jdsDir, url, TEXT_CAPTURES)?.path ?? null : null;
};

const same = (a, b) => SHIFT_FIELDS.every((k) => (a?.[k] ?? null) === (b?.[k] ?? null));

/** Plan (and with apply, write) the shift fields for every report under a data root. */
export function backfillShifts(root, { apply = false } = {}) {
  const dir = join(root, 'reports');
  const jdsDir = join(root, 'jds');
  const files = readdirSync(dir).filter((f) => REPORT_NAME_RE.test(f) && !/-RESERVED\.md$/.test(f)).sort();
  const counts = { total: files.length, would_write: 0, written: 0, unchanged: 0, no_jd: 0, no_machine_summary: 0, stated: 0, by_class: {} };
  for (const f of files) {
    const path = join(dir, f);
    const md = readFileSync(path, 'utf-8');
    const jdPath = captureFor(jdsDir, md);
    if (!jdPath) { counts.no_jd++; continue; }
    const fields = parseShiftFields(jdBody(readFileSync(jdPath, 'utf-8')));
    counts.by_class[fields.shift_class] = (counts.by_class[fields.shift_class] ?? 0) + 1;
    if (fields.shift_class !== 'not stated') counts.stated++;
    if (same(readShiftFields(md), fields)) { counts.unchanged++; continue; }
    const next = writeShiftFields(md, fields);
    if (next === null) { counts.no_machine_summary++; continue; }
    counts.would_write++;
    if (apply) { writeFileAtomic(path, next); counts.written++; }
  }
  return { counts };
}

function main() {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const val = (flag) => { const i = args.indexOf(flag); return i !== -1 ? args[i + 1] : undefined; };

  if (val('--file')) {
    const path = resolve(val('--file'));
    const md = readFileSync(path, 'utf-8');
    const jdPath = val('--jd') ? resolve(val('--jd')) : captureFor(join(getCareerOpsRoot(), 'jds'), md);
    if (!jdPath) { console.log(`shift no_jd ${path}`); return; }
    const fields = parseShiftFields(jdBody(readFileSync(jdPath, 'utf-8')));
    const next = writeShiftFields(md, fields);
    if (next === null) { console.log(`shift no_machine_summary ${path}`); return; }
    if (apply && next !== md) writeFileAtomic(path, next);
    console.log(`shift ${apply ? 'written' : 'would_write'} ${path}  ${fields.shift_class}`);
    return;
  }

  const root = val('--root') ? resolve(val('--root')) : getCareerOpsRoot();
  const expect = val('--expect') === undefined ? null : Number(val('--expect'));
  if (apply && !Number.isInteger(expect)) {
    console.error('--apply needs --expect N (the would_write count from the dry run).');
    process.exit(2);
  }
  const dry = backfillShifts(root);
  if (apply && dry.counts.would_write !== expect) {
    console.error(`--expect ${expect} but ${dry.counts.would_write} reports would change; nothing written. Re-run the dry run.`);
    process.exit(3);
  }
  const { counts } = apply ? backfillShifts(root, { apply: true }) : dry;
  if (args.includes('--json')) {
    process.stdout.write(JSON.stringify({ root, apply, counts }, null, 2) + '\n');
    return;
  }
  console.log(`${apply ? 'APPLY' : 'DRY-RUN'} ${root}`);
  console.log(`reports: ${counts.total}  with saved JD: ${counts.total - counts.no_jd}  shift stated: ${counts.stated}  would write: ${counts.would_write}  unchanged: ${counts.unchanged}  no JD: ${counts.no_jd}  no Machine Summary fence: ${counts.no_machine_summary}  written: ${counts.written}`);
  console.log(`by class: ${Object.entries(counts.by_class).map(([k, v]) => `${k} ${v}`).join(', ') || '(none)'}`);
  if (!apply) console.log(`dry-run: nothing written. Apply with: node backfill-shifts.mjs --apply --expect ${counts.would_write}`);
}

if (isMainModule(import.meta.url)) {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.log('Usage:\n  node backfill-shifts.mjs [--root DIR] [--json]            # dry-run\n  node backfill-shifts.mjs --apply --expect N [--root DIR]  # write\n  node backfill-shifts.mjs --apply --file REPORT [--jd JDFILE]');
  } else {
    main();
  }
}
