#!/usr/bin/env node
/**
 * shortlist.mjs — "here are your top N to actually apply to."
 *
 * Combines three signals per role into one ranked apply-list:
 *   1. fit score   — rescore.mjs's deterministic decision-tree re-scorer
 *   2. comp value  — all-in-comp.mjs's all-in calculator vs AJ's current package
 *   3. culture/stability — company_type + is_canadian + ic_vs_mgmt, already
 *      folded into the fit score by rescore.mjs (rules 8-10), surfaced here
 *      as flags so the "why apply" line is self-explanatory.
 *
 * rescore.mjs has no exports (it calls main() unconditionally at module
 * scope), so its score is consumed by spawning `node rescore.mjs --json` and
 * parsing stdout rather than importing it. all-in-comp.mjs DOES export
 * loadCurrentPackage/computeAllIn — those are imported and reused directly
 * for all comp math; this script never re-derives the all-in formula.
 *
 * A role's advertised_comp only ever yields a midpoint (comp_mid) with no
 * disclosed 401k match / health / PTO, so every all-in figure here is
 * necessarily an ESTIMATE built from all-in-comp.mjs's own documented
 * defaults (10% bonus, 4% match, $12K health, 15 PTO days — see its USAGE
 * text). That estimate is always labeled "(est.)" in output.
 *
 * Usage:
 *   node shortlist.mjs --summary [--min 3.5] [--top N]
 *   node shortlist.mjs --json    [--min 3.5] [--top N]
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { flagValue, hasFlag, validateFlags } from './lib/cli-flags.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { loadCurrentPackage, computeAllIn } from './all-in-comp.mjs';
import { getCareerOpsRoot } from './path-resolver.mjs';
import { recentlyAppliedLabel } from './lib/recently-applied.mjs';
import { readScoringWeights, readPackageConstants } from './lib/scoring-profile.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// features.json is USER-layer derived data: resolve at the DATA root (== code
// root when CAREER_OPS_DATA_DIR is unset, so unchanged single-user).
const FEATURES_PATH = path.join(getCareerOpsRoot(), 'data', 'features.json');

const DEFAULT_MIN_FIT = readScoringWeights(getCareerOpsRoot()).apply_bar; // rescore's PURSUE cutoff

// Role estimates use the same defaults all-in-comp.mjs fills in (profile.yml compensation.estimate_defaults).
const COMP_ESTIMATE_DEFAULTS = readPackageConstants(getCareerOpsRoot()).estimate;

const USAGE = `Usage: node shortlist.mjs [options]

  --min <score>    Minimum fit score to include. Default: ${DEFAULT_MIN_FIT} (rescore's PURSUE bar)
  --top <n>        Cap the number of rows shown.
  --include-skipped  Keep roles whose evaluation report decided Skip.
  --summary        Human-readable ranked table (default).
  --json           Structured JSON output.
`;

const KNOWN_FLAGS = ['--min', '--top', '--include-skipped', '--summary', '--json', '--help', '-h'];
const VALUE_FLAGS = ['--min', '--top'];

function fail(msg) {
  console.error(`Error: ${msg}`);
  process.exit(1);
}

// --- consume rescore.mjs's fit score by spawning it (no clean export exists) ---
function runRescore() {
  let out;
  try {
    out = execFileSync('node', ['rescore.mjs', '--json'], {
      cwd: __dirname,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
    });
  } catch (err) {
    fail(`failed to run rescore.mjs --json: ${err.message}`);
  }
  try {
    return JSON.parse(out);
  } catch {
    fail('rescore.mjs --json did not print valid JSON');
  }
}

// rescore.mjs's own --json output omits comp_low/comp_high/advertised_comp
// (only comp_mid). Join back to features.json by report_num, purely to
// surface the advertised range in output — not to recompute anything rescore
// already decided.
function loadFeaturesByReportNum() {
  if (!fs.existsSync(FEATURES_PATH)) {
    fail(`Missing ${FEATURES_PATH}. Run: node build-features.mjs`);
  }
  const rows = JSON.parse(fs.readFileSync(FEATURES_PATH, 'utf8'));
  const byNum = new Map();
  for (const r of rows) byNum.set(r.report_num, r);
  return byNum;
}

// --- comp verdict for one role, reusing all-in-comp.mjs's computeAllIn ---
function compVerdict(row, currentAllIn) {
  if (row.comp_mid == null) {
    return { status: 'unknown', label: 'comp unknown', allIn: null, delta: null };
  }
  const est = computeAllIn({ base: row.comp_mid, ...COMP_ESTIMATE_DEFAULTS });
  const delta = est.allIn - currentAllIn;
  const reachesFloor = delta >= 0;
  return {
    status: reachesFloor ? 'meets' : 'below',
    label: `${fmtUSD(est.allIn)} (est.), ${fmtDeltaUSD(delta)} vs current`,
    allIn: est.allIn,
    delta,
  };
}

function fmtUSD(n) {
  return `$${Math.round(n).toLocaleString('en-US')}`;
}

function fmtDeltaUSD(n) {
  const sign = n >= 0 ? '+' : '-';
  return `${sign}${fmtUSD(Math.abs(n))}`;
}

function flagsFor(row) {
  const ct = row.company_type ?? '?';
  const ca = row.is_canadian ? 'CA' : 'US';
  const icm = row.ic_vs_mgmt ?? '?';
  return `${ct}/${ca}/${icm}`;
}

// "why apply" — top rescore reason (already magnitude-sorted) + comp verdict.
function whyApply(row, comp) {
  const topReason = row.reasons?.[0] || 'fit score above bar';
  const compPart = comp.status === 'unknown' ? 'comp unknown' : comp.label;
  return `${topReason}; ${compPart}`;
}

// The evaluation report's final_decision carries hard stops (travel, location,
// missing must-haves) that rescore's formula does not see.
export function reportSkipped(feat) {
  return String(feat?.final_decision ?? '').trim().toLowerCase() === 'skip';
}

function buildShortlist({ minFit, topN, includeSkipped = false }) {
  const scored = runRescore();
  const featuresByNum = loadFeaturesByReportNum();
  const current = loadCurrentPackage();
  const currentComp = computeAllIn(current);
  const currentAllIn = currentComp.allIn;

  // Filter on the score threshold alone: rescore.mjs's own PURSUE/SKIP label
  // is fixed at its internal 3.5 bar, so gating on it too would make --min
  // below 3.5 a no-op. --min is this script's own, independent cutoff.
  const aboveBar = scored.filter((r) => r.new_score >= minFit);
  const kept = includeSkipped ? aboveBar : aboveBar.filter((r) => !reportSkipped(featuresByNum.get(r.report_num)));
  const skippedByReport = aboveBar.length - kept.length;
  let rows = kept
    .map((r) => {
      const feat = featuresByNum.get(r.report_num) || {};
      const comp = compVerdict(r, currentAllIn);
      const fitYesCompNo = comp.status === 'below' || comp.status === 'unknown';
      return {
        report_num: r.report_num,
        company: r.company,
        role: r.role,
        fit_score: r.new_score,
        decision: r.decision,
        company_type: r.company_type,
        is_canadian: r.is_canadian,
        ic_vs_mgmt: r.ic_vs_mgmt,
        flags: flagsFor(r),
        recently_applied: feat.recently_applied ?? null,
        advertised_comp: feat.advertised_comp ?? null,
        comp_mid: r.comp_mid ?? null,
        all_in_estimate: comp.allIn,
        all_in_delta_vs_current: comp.delta,
        comp_status: comp.status, // 'meets' | 'below' | 'unknown'
        fit_yes_comp_no: fitYesCompNo,
        why_apply: whyApply(r, comp),
        reasons: r.reasons,
      };
    });

  // rescore.mjs already sorts by new_score desc, delta desc; re-sort here to
  // keep the contract explicit and independent of upstream ordering changes.
  rows.sort((a, b) => b.fit_score - a.fit_score || (b.all_in_delta_vs_current ?? -Infinity) - (a.all_in_delta_vs_current ?? -Infinity));

  if (topN && Number.isFinite(topN)) rows = rows.slice(0, topN);

  return { rows, currentAllIn, currentSource: current.source, minFit, topN: topN ?? null, skippedByReport };
}

function printSummary({ rows, currentAllIn, currentSource, minFit, topN, skippedByReport = 0 }) {
  const title = topN ? `APPLY SHORTLIST — top ${Math.min(topN, rows.length)}` : `APPLY SHORTLIST — ${rows.length} role(s)`;
  console.log(`\n${title} (fit >= ${minFit})`);
  console.log(`Current all-in package (est.): ${fmtUSD(currentAllIn)} [source: ${currentSource}]`);
  if (skippedByReport) console.log(`Excluded ${skippedByReport} role(s) whose report decided Skip (--include-skipped to show).`);
  console.log('');

  if (rows.length === 0) {
    console.log('  (no roles meet the cutoff)\n');
    return;
  }

  rows.forEach((r, i) => {
    const rank = `${i + 1}.`.padEnd(4);
    const compLabel = r.comp_status === 'unknown' ? 'comp unknown' : `${fmtUSD(r.all_in_estimate)} (est., ${fmtDeltaUSD(r.all_in_delta_vs_current)})`;
    const warn = r.fit_yes_comp_no ? '  [!] fit-yes / comp-no' : '';
    console.log(`${rank}${r.fit_score.toFixed(1)}  #${r.report_num}  ${r.company} — ${r.role}${warn}`);
    console.log(`     ${r.flags}  |  ${compLabel}`);
    if (r.recently_applied) console.log(`     [!] recently applied: ${recentlyAppliedLabel(r.recently_applied)}`);
    console.log(`     why: ${r.why_apply}`);
  });
  console.log('');
}

function printJson(result) {
  console.log(JSON.stringify(result, null, 2));
}

function main() {
  const args = process.argv.slice(2);
  validateFlags(args, KNOWN_FLAGS, USAGE, { valueFlags: VALUE_FLAGS, requireOperand: true });
  if (hasFlag(args, '--help') || hasFlag(args, '-h')) {
    console.log(USAGE);
    return;
  }

  const minRaw = flagValue(args, '--min');
  const minFit = minRaw !== undefined ? Number(minRaw) : DEFAULT_MIN_FIT;
  if (!Number.isFinite(minFit)) fail(`--min value "${minRaw}" is not a valid number`);

  const topRaw = flagValue(args, '--top');
  let topN = null;
  if (topRaw !== undefined) {
    topN = Number(topRaw);
    if (!Number.isFinite(topN) || topN <= 0) fail(`--top value "${topRaw}" is not a valid positive number`);
  }

  const result = buildShortlist({ minFit, topN, includeSkipped: hasFlag(args, '--include-skipped') });

  if (hasFlag(args, '--json')) {
    printJson(result);
  } else {
    printSummary(result);
  }
}

if (isMainModule(import.meta.url)) {
  main();
}
