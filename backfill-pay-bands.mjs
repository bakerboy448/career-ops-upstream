#!/usr/bin/env node
/**
 * backfill-pay-bands.mjs — re-parse every report's posted pay per location.
 *
 * Reports scored before lib/pay-bands.mjs stored a per-location posting as the
 * lowest minimum to the highest maximum across all locations. This re-parses
 * each report's Machine Summary `advertised_comp` into location bands and sets
 * comp_min / comp_max to the band for the profile location (candidate.location,
 * else location.city). Reports with one range, per-level bands only, or no
 * posted pay are left alone. Deterministic, no LLM, no network.
 *
 * Dry-run is the default: counts plus each change, nothing written.
 *
 * Usage:
 *   node backfill-pay-bands.mjs [--reports DIR] [--json]            # dry-run
 *   node backfill-pay-bands.mjs --apply --expect N [--reports DIR]  # write
 *
 * --apply needs --expect N, the number of reports the dry run said would
 * change; the run aborts before writing anything when the live count differs.
 * After --apply, run `node tracker.mjs sync` so applications.db picks it up
 * (the index already applies the same band on its own sync).
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { getCareerOpsRoot } from './path-resolver.mjs';
import { normalizeCompFields, writeCompFields } from './lib/comp-fields.mjs';
import { loadMachineSummary } from './lib/machine-summary.mjs';
import { homePlace, localizeComp, readHomeLocation } from './lib/pay-bands.mjs';
import { writeFileAtomic } from './tracker-utils.mjs';
import { isMainModule } from './lib/is-main-module.mjs';

const REPORT_NAME_RE = /^\d{3,}-(?!\d{2}-\d{2}-).+\.md$/;

/**
 * Plan (and with apply, write) the band change for every report in dir.
 * @returns {{home:string|null, counts:object, changes:object[]}}
 */
export function planPayBands(dir, { homeLocation = null, apply = false } = {}) {
  const home = homePlace(homeLocation);
  const files = readdirSync(dir).filter((f) => REPORT_NAME_RE.test(f) && !/-RESERVED\.md$/.test(f)).sort();
  const counts = { total: files.length, multi_location: 0, change: 0, unchanged: 0, varies: 0, written: 0 };
  const changes = [];
  for (const f of files) {
    const path = join(dir, f);
    const md = readFileSync(path, 'utf-8');
    const ms = loadMachineSummary(md);
    const stated = normalizeCompFields(ms);
    const local = localizeComp(stated, typeof ms?.advertised_comp === 'string' ? ms.advertised_comp : '', home);
    if (!local) continue;
    counts.multi_location++;
    if (local.matchedBy === 'varies') counts.varies++;
    if (local.fields.comp_min === stated.comp_min && local.fields.comp_max === stated.comp_max) {
      counts.unchanged++;
      continue;
    }
    const next = writeCompFields(md, local.fields);
    if (next === null || next === md) {
      counts.unchanged++;
      continue;
    }
    counts.change++;
    changes.push({
      file: f,
      company: typeof ms.company === 'string' ? ms.company : null,
      role: typeof ms.role === 'string' ? ms.role : null,
      old: [stated.comp_min, stated.comp_max],
      new: [local.fields.comp_min, local.fields.comp_max],
      location: local.label,
      matchedBy: local.matchedBy,
      next,
      path,
    });
  }
  if (apply) {
    for (const c of changes) {
      writeFileAtomic(c.path, c.next);
      counts.written++;
    }
  }
  for (const c of changes) {
    delete c.next;
    delete c.path;
  }
  return { home: homeLocation, counts, changes };
}

const money = (n) => (n == null ? '?' : `$${Math.round(n / 100) / 10}K`);

function main() {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const ri = args.indexOf('--reports');
  const root = getCareerOpsRoot();
  const dir = ri !== -1 && args[ri + 1] ? resolve(args[ri + 1]) : join(root, 'reports');
  const ei = args.indexOf('--expect');
  const expect = ei !== -1 ? Number(args[ei + 1]) : null;
  if (apply && !Number.isInteger(expect)) {
    console.error('--apply needs --expect N (the change count from the dry run).');
    process.exit(2);
  }
  const homeLocation = readHomeLocation(root);
  const dry = planPayBands(dir, { homeLocation });
  if (apply && dry.counts.change !== expect) {
    console.error(`--expect ${expect} but ${dry.counts.change} reports would change; nothing written. Re-run the dry run.`);
    process.exit(3);
  }
  const result = apply ? planPayBands(dir, { homeLocation, apply: true }) : dry;

  if (args.includes('--json')) {
    process.stdout.write(JSON.stringify({ dir, apply, ...result }, null, 2) + '\n');
    return;
  }
  console.log(`${apply ? 'APPLY' : 'DRY-RUN'} ${dir}  home: ${homeLocation ?? '(none set)'}`);
  for (const c of result.changes) {
    console.log(`  ${c.file}  ${c.company ?? '?'} | ${c.role ?? '?'}  ${money(c.old[0])}-${money(c.old[1])} -> ${money(c.new[0])}-${money(c.new[1])}  [${c.location}, ${c.matchedBy}]`);
  }
  const k = result.counts;
  console.log(`\nreports: ${k.total}  multi-location pay: ${k.multi_location}  would change: ${k.change}  already right: ${k.unchanged}  no band for home (varies): ${k.varies}  written: ${k.written}`);
  if (!apply) console.log(`dry-run: nothing written. Apply with: node backfill-pay-bands.mjs --apply --expect ${k.change}`);
}

if (isMainModule(import.meta.url)) {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.log('Usage:\n  node backfill-pay-bands.mjs [--reports DIR] [--json]            # dry-run\n  node backfill-pay-bands.mjs --apply --expect N [--reports DIR]  # write');
  } else {
    main();
  }
}
