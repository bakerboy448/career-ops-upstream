#!/usr/bin/env node
// rescore.mjs — deterministic, LLM-free decision-tree re-scorer.
//
// Reads data/features.json (produced by build-features.mjs) and computes a fresh
// fit score for each role by encoding AJ's scoring calibration (modes/_profile.md
// "## Scoring calibration", items 1-10) as a transparent decision tree in code.
// The profile rules are HARDCODED here, not LLM-interpreted at runtime. Each
// branch cites the profile rule it implements.
//
// No network, no LLM. Deterministic: same features -> same score.
//
// Usage:
//   node rescore.mjs --summary [--top N]   # ranked table (new score, delta, company, role, top reason)
//   node rescore.mjs --json    [--top N]   # structured JSON
//   node rescore.mjs           [--top N]   # same as --summary

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getCareerOpsRoot } from './path-resolver.mjs';
import { readProfileTarget } from './lib/comp-fields.mjs';
import { clearsFloor } from './lib/pay-record.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { readScoringWeights } from './lib/scoring-profile.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// features.json is USER-layer derived data (data/*): resolve at the DATA root
// (== code root when CAREER_OPS_DATA_DIR is unset, so unchanged single-user).
const FEATURES_PATH = path.join(getCareerOpsRoot(), 'data', 'features.json');

// ---------------------------------------------------------------------------
// WEIGHTS — every tunable magnitude lives in lib/scoring-profile.mjs
// (DEFAULT_WEIGHTS) and is overridden per user by config/profile.yml
// `scoring:`. Each carries the profile rule it implements
// (modes/_profile.md "## Scoring calibration"): rule 1 apply bar, rule 2 comp
// band reach, rule 4 seniority floor, rules 6 payments-ops, 8 IC vs
// management, 9/10 company type and Canadian-owned.
// ---------------------------------------------------------------------------
let weightsCache = null;
function loadWeights() {
  if (!weightsCache) weightsCache = readScoringWeights(getCareerOpsRoot());
  return weightsCache;
}

// Titles that count as genuine IC-technical seniority for the +0.3 rule-8 bonus.
const IC_TECHNICAL_RE = /\b(Staff|Principal|Lead|Architect|Engineer|Strategist|Scientist)\b/i;
const SENIOR_OR_LEAD_RE = /\b(Staff|Principal|Lead|Architect|Manager|Director|Head|VP|Vice President|Chief|Strategist|Senior Manager)\b/i;
const GRIND_TITLE_RE = /\b(Analyst|Investigator|Specialist)\b/i;

// Target archetype names (AJ's 6 FinCrime archetypes from _profile.md).
const TARGET_ARCHETYPE_RE = /TM Analytics|Model Development|Model Validation|Sanctions|Screening|Technology ?\/ ?Platform|Platform Leader|Advisory|Consulting Delivery|Vendor ?\/ ?Solutions|Solutions SME/i;
const ARCHETYPE_EXCLUDED_RE = /excluded|off-archetype|off-table|no archetype|not a target|outside .*archetype|no clean archetype|no exact|no archetype-table match|no archetype match|internal-lateral/i;
const ARCHETYPE_WEAK_RE = /partial|stretch|weak|loose|adjacent|imperfect|support-analyst|IC tier|IC\/QC|domain mismatch|off-target|non-AML|secondary|closest/i;

// ---------------------------------------------------------------------------
// Classifiers
// ---------------------------------------------------------------------------

function classifyArchetype(archetype = '') {
  const a = archetype || '';
  if (ARCHETYPE_EXCLUDED_RE.test(a)) return 'excluded';
  if (TARGET_ARCHETYPE_RE.test(a)) {
    return ARCHETYPE_WEAK_RE.test(a) ? 'qualified' : 'strong';
  }
  return 'none';
}

function classifySeniority(row) {
  const title = row.role || '';
  const discard = (row.discard_reasons || []).join(' ');
  const hardStops = (row.hard_stops || []).join(' \n ');
  const grindSignal = /seniority_mismatch|downlevel/i.test(discard)
    || /individual-contributor|IC .*analyst|analyst role|investigator role|below.*floor|below the candidate'?s floor/i.test(hardStops);

  if (grindSignal) return 'belowFloorGrind';
  if (SENIOR_OR_LEAD_RE.test(title)) return 'seniorOrLead';
  if (GRIND_TITLE_RE.test(title)) return 'belowFloorGrind';
  return 'unknown';
}

let profileCache = null;
function loadProfile() {
  if (!profileCache) profileCache = readProfileTarget(getCareerOpsRoot());
  return profileCache;
}

/** Midpoint the "above target" bucket asks for: middle of the target range, else floor x 1.2. */
export function compTargetLine(profile) {
  if (profile?.targetMin != null && profile?.targetMax != null && profile.targetMax > profile.targetMin) {
    return (profile.targetMin + profile.targetMax) / 2;
  }
  return profile?.floor != null ? profile.floor * 1.2 : null;
}

// Comp bucket vs the profile floor. Uses band reach (rule 2): only dock when
// the top of band cannot reach the floor; reward only when the midpoint
// reaches the target line. comp_* here is already annual, in the profile
// currency (build-features.mjs normalises it).
export function classifyComp(row, profile = loadProfile()) {
  if (profile?.floor == null) return 'noTarget';
  if (row.comp_mid == null || row.comp_high == null) return 'unknown';
  // Posted pay is judged on its top (pay_max), anything else on pay_mid (lib/pay-record.mjs).
  const clears = row.pay_source ? clearsFloor(row, profile.floor) : row.comp_high >= profile.floor;
  if (clears === false) return 'belowFloor';
  const line = compTargetLine(profile);
  if (line != null && row.comp_mid >= line) return 'aboveTarget';
  return 'meetsFloor';
}

/**
 * Score delta for a comp bucket. Only posted pay reaches a bucket other than
 * unknown/noTarget: an estimate is no pay value (lib/comp-fields.mjs), so it
 * scores as unknown.
 */
export function compDeltaFor(bucket, row, WEIGHTS = loadWeights()) {
  if (row?.comp_source === 'estimate') return WEIGHTS.comp.unknown;
  return WEIGHTS.comp[bucket];
}

// IC-technical bonus only for genuine technical-IC titles (rule 8).
function classifyIcMgmt(row) {
  const icm = row.ic_vs_mgmt;
  if (icm === 'management') return 'management';
  if (icm === 'ic' && IC_TECHNICAL_RE.test(row.role || '')) return 'icTechnical';
  if (icm === 'ic') return 'ic';
  if (icm === 'mixed') return 'mixed';
  return 'unknown';
}

// rule 7: CIBC's current "AML TDI Reporting & Visualization" team scores a hard 0.
function isExcludedCibcTeam(row) {
  const c = (row.company || '').toLowerCase();
  const r = (row.role || '').toLowerCase();
  const a = (row.archetype || '').toLowerCase();
  if (!/cibc/.test(c)) return false;
  return /aml tdi reporting|tdi reporting & visualization|tdi reporting and visualization/.test(r)
    || /excluded internal-lateral/.test(a);
}

// rule 6: payments OPERATIONS (not payments-compliance).
function isPaymentsOps(row) {
  const r = (row.role || '').toLowerCase();
  if (!/payment/.test(r)) return false;
  // payments-compliance stays in scope; only dock pure ops/engineering.
  if (/complian|sanction|\baml\b|screening|bsa/.test(r)) return false;
  return /operations|\bops\b|processing/.test(r);
}

// ---------------------------------------------------------------------------
// Scorer
// ---------------------------------------------------------------------------

export function scoreRow(row, WEIGHTS = loadWeights()) {
  const reasons = [];

  // rule 7 hard override.
  if (isExcludedCibcTeam(row)) {
    return {
      ...row,
      new_score: 0.0,
      decision: 'SKIP',
      delta: row.existing_score != null ? +(0.0 - row.existing_score).toFixed(1) : null,
      reasons: ['rule7: CIBC AML-TDI-Reporting current team -> hard 0'],
    };
  }

  let score = WEIGHTS.base_start;

  // Base: archetype fit.
  const arch = classifyArchetype(row.archetype);
  const archDelta = WEIGHTS.archetype[arch];
  score += archDelta;
  if (archDelta !== 0) reasons.push(`archetype ${arch} ${fmt(archDelta)}`);

  // Base: seniority floor (rule 4).
  const sen = classifySeniority(row);
  const senDelta = WEIGHTS.seniority[sen];
  score += senDelta;
  if (senDelta !== 0) reasons.push(`seniority ${sen} ${fmt(senDelta)} [rule4]`);

  // Comp fit (rule 2).
  const compBucket = classifyComp(row);
  const compDelta = compDeltaFor(compBucket, row, WEIGHTS);
  score += compDelta;
  if (compDelta !== 0) reasons.push(`comp ${compBucket} ${fmt(compDelta)} [rule2]`);

  // Company type (rules 9, 10).
  const ctDelta = WEIGHTS.companyType[row.company_type] ?? 0;
  score += ctDelta;
  if (ctDelta !== 0) reasons.push(`${row.company_type} ${fmt(ctDelta)} [rule9/10]`);

  // Canadian-owned (rule 10).
  if (row.is_canadian) {
    score += WEIGHTS.is_canadian;
    reasons.push(`canadian ${fmt(WEIGHTS.is_canadian)} [rule10]`);
  }

  // People-mgmt vs IC-technical (rule 8).
  const icm = classifyIcMgmt(row);
  const icmDelta = WEIGHTS.icVsMgmt[icm] ?? 0;
  score += icmDelta;
  if (icmDelta !== 0) reasons.push(`${icm} ${fmt(icmDelta)} [rule8]`);

  // Payments-ops (rule 6).
  if (isPaymentsOps(row)) {
    score += WEIGHTS.payments_ops;
    reasons.push(`payments-ops ${fmt(WEIGHTS.payments_ops)} [rule6]`);
  }

  // Clamp + round.
  score = Math.max(0, Math.min(5, score));
  const new_score = +score.toFixed(1);

  // Sort reasons by absolute magnitude so the "top reason" is the largest mover.
  reasons.sort((a, b) => Math.abs(parseFloat(b.match(/-?\d+\.\d+/)?.[0] || 0)) - Math.abs(parseFloat(a.match(/-?\d+\.\d+/)?.[0] || 0)));

  return {
    ...row,
    new_score,
    decision: new_score >= WEIGHTS.apply_bar ? 'PURSUE' : 'SKIP', // rule 1
    delta: row.existing_score != null ? +(new_score - row.existing_score).toFixed(1) : null,
    reasons,
  };
}

function fmt(n) {
  return (n >= 0 ? '+' : '') + n.toFixed(1);
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

function loadFeatures() {
  if (!fs.existsSync(FEATURES_PATH)) {
    console.error(`Missing ${FEATURES_PATH}. Run: node build-features.mjs`);
    process.exit(1);
  }
  return JSON.parse(fs.readFileSync(FEATURES_PATH, 'utf8'));
}

function printSummary(rows) {
  const header = [
    'new'.padStart(4),
    'Δexist'.padStart(6),
    'dec'.padEnd(7),
    '#'.padStart(4),
    'company'.padEnd(24),
    'role'.slice(0, 34).padEnd(34),
    'top reason',
  ].join('  ');
  console.log(header);
  console.log('-'.repeat(header.length));
  for (const r of rows) {
    console.log([
      r.new_score.toFixed(1).padStart(4),
      (r.delta == null ? ' - ' : fmt(r.delta)).padStart(6),
      r.decision.padEnd(7),
      String(r.report_num ?? '?').padStart(4),
      String(r.company ?? '?').slice(0, 24).padEnd(24),
      String(r.role ?? '?').slice(0, 34).padEnd(34),
      r.reasons[0] || '',
    ].join('  '));
  }
}

function main() {
  const args = process.argv.slice(2);
  const asJson = args.includes('--json');
  const topIdx = args.indexOf('--top');
  const topN = topIdx !== -1 ? parseInt(args[topIdx + 1], 10) : null;

  const features = loadFeatures();
  let scored = features.map((r) => scoreRow(r));
  scored.sort((a, b) => b.new_score - a.new_score || (b.delta ?? 0) - (a.delta ?? 0));
  if (topN && Number.isFinite(topN)) scored = scored.slice(0, topN);

  if (asJson) {
    const out = scored.map((r) => ({
      report_num: r.report_num,
      company: r.company,
      role: r.role,
      company_type: r.company_type,
      is_canadian: r.is_canadian,
      ic_vs_mgmt: r.ic_vs_mgmt,
      comp_mid: r.comp_mid,
      existing_score: r.existing_score,
      new_score: r.new_score,
      delta: r.delta,
      decision: r.decision,
      reasons: r.reasons,
    }));
    console.log(JSON.stringify(out, null, 2));
  } else {
    printSummary(scored);
  }
}

if (isMainModule(import.meta.url)) {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.log('Usage:\n  node rescore.mjs --summary [--top N]   # ranked table\n  node rescore.mjs --json    [--top N]   # structured JSON\n  node rescore.mjs           [--top N]   # same as --summary');
  } else {
    main();
  }
}
