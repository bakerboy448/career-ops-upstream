#!/usr/bin/env node
/**
 * all-in-comp.mjs — true all-in compensation calculator
 *
 * Cash TC alone understates a package: employer 401k match, health
 * contribution, PTO time-value, and commute cost all move the real number.
 * This computes a role's all-in value and compares it to AJ's current
 * package so offers compare apples-to-apples.
 *
 * Formula:
 *   cashTC   = base + bonus$              (bonus$ = base * bonus%)
 *   allIn    = base + bonus$ + match$ + health + ptoValue + equity - commuteAnnual
 *   match$   = base * match%
 *   ptoValue = (ptoDays / 260) * cashTC
 *   commuteAnnual = commuteMonthly * 12   (commute-days is context only)
 *
 * AJ's current package is parsed live — config/profile.yml
 * compensation.current if structured fields exist there, else
 * modes/_profile.md's "## Your Comp Targets" text, else the hardcoded
 * fallback documented below. health/commute-monthly are never tracked in
 * either source, so they're always filled from DEFAULTS and flagged as
 * assumptions.
 *
 * Run: node all-in-comp.mjs --base 190000 --bonus 15 --match 4 --health 12000 --pto 15 --summary
 *      node all-in-comp.mjs --base 190000 --bonus 15 --match 4 --health 12000 --pto 15 --json
 *      node all-in-comp.mjs --range "$168,000 - $210,000" --summary
 */

import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { loadYaml } from './lib/yaml-document.mjs';
import { flagValue, hasFlag, validateFlags } from './lib/cli-flags.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { parseAmount } from './providers/_salary-text.mjs';
import { getCareerOpsRoot, getProfilePath } from './path-resolver.mjs';
import { readPackageConstants } from './lib/scoring-profile.mjs';

// Package constants (current-package fallback, estimate defaults, match
// baseline) default in lib/scoring-profile.mjs and are overridden by
// config/profile.yml `compensation.current_fallback`, `.estimate_defaults` and
// `.match_baseline_pct`. The fallback is used only when neither profile.yml nor
// modes/_profile.md parses; estimate defaults fill any component the caller
// didn't supply and are always surfaced as assumptions, never silently zeroed.
const PKG = readPackageConstants(getCareerOpsRoot());
const HARDCODED_CURRENT = PKG.currentFallback;
const DEFAULTS = PKG.estimate;
const MATCH_BASELINE_PCT = PKG.matchBaselinePct;

const USAGE = `Usage: node all-in-comp.mjs [options]

  --base <dollars>            Base salary. If omitted, --range midpoint is used.
  --bonus <percent>           Target bonus % of base. Default: ${DEFAULTS.bonusPct}
  --match <percent>           401k match % of base. Default: ${DEFAULTS.matchPct}
  --health <dollars>          Annual employer health contribution. Default: ${DEFAULTS.health}
  --pto <days>                PTO days/year. Default: ${DEFAULTS.ptoDays}
  --commute-days <n>          Office days/week (context only, not in $ math).
  --commute-monthly <dollars> Monthly commute cost. Default: ${DEFAULTS.commuteMonthly}
  --equity <dollars>          Annualized equity value. Default: ${DEFAULTS.equity}
  --range "$low - $high"      Advertised range; midpoint used as base if --base absent.
  --json                      Structured JSON output (default).
  --summary                   Human-readable breakdown.
  --self-test                 Run internal assertions and exit.
`;

const KNOWN_FLAGS = ['--base', '--bonus', '--match', '--health', '--pto', '--commute-days',
  '--commute-monthly', '--equity', '--range', '--json', '--summary', '--self-test', '--help', '-h'];
const VALUE_FLAGS = ['--base', '--bonus', '--match', '--health', '--pto', '--commute-days',
  '--commute-monthly', '--equity', '--range'];

function fail(msg) {
  console.error(`Error: ${msg}`);
  process.exit(1);
}

function parseDollarFlag(args, flag) {
  const raw = flagValue(args, flag);
  if (raw === undefined) return { value: undefined, provided: false };
  const parsed = parseAmount(raw);
  if (parsed === null) fail(`${flag} value "${raw}" is not a valid dollar amount`);
  return { value: parsed.mid, provided: true };
}

function parseNumberFlag(args, flag) {
  const raw = flagValue(args, flag);
  if (raw === undefined) return { value: undefined, provided: false };
  const n = Number(raw);
  if (!Number.isFinite(n)) fail(`${flag} value "${raw}" is not a valid number`);
  return { value: n, provided: true };
}

// --- AJ's current package: profile.yml > modes/_profile.md > hardcoded fallback ---
export function loadCurrentPackage(root = getCareerOpsRoot()) {
  let base = null, bonusPct = null, matchPct = null, ptoDays = null, commuteDays = null;
  let source = null;

  const profilePath = getProfilePath(root);
  if (existsSync(profilePath)) {
    try {
      const cur = loadYaml(readFileSync(profilePath, 'utf-8'))?.compensation?.current;
      if (cur && typeof cur === 'object') {
        base = Number(cur.base) || null;
        bonusPct = Number(cur.bonus_pct) || null;
        matchPct = Number(cur.match_pct) || null;
        ptoDays = Number(cur.pto_days) || null;
        commuteDays = Number(cur.commute_days) || null;
        if (base && bonusPct != null && matchPct != null && ptoDays) {
          source = 'config/profile.yml compensation.current';
        }
      }
    } catch {
      // unreadable/malformed profile.yml — fall through to the next source
    }
  }

  if (source === null) {
    const mdPath = join(root, 'modes/_profile.md');
    if (existsSync(mdPath)) {
      try {
        const text = readFileSync(mdPath, 'utf-8');
        const baseM = text.match(/\$(\d+)K base/);
        const bonusM = text.match(/\+\s*(\d+)%\s*annual bonus/);
        const matchM = text.match(/(\d+)%\s*401k match/);
        const ptoM = text.match(/(\d+)\s*vacation\s*\+\s*(\d+)\s*personal\s*\+\s*(\d+)\s*purpose days/);
        const commuteM = text.match(/(\d+)\s*days\/week in office/);
        if (baseM && bonusM && matchM && ptoM) {
          base = Number(baseM[1]) * 1000;
          bonusPct = Number(bonusM[1]);
          matchPct = Number(matchM[1]);
          ptoDays = Number(ptoM[1]) + Number(ptoM[2]) + Number(ptoM[3]);
          commuteDays = commuteM ? Number(commuteM[1]) : HARDCODED_CURRENT.commuteDays;
          source = 'modes/_profile.md "## Your Comp Targets"';
        }
      } catch {
        // unreadable modes/_profile.md — fall through to hardcoded fallback
      }
    }
  }

  if (source === null) {
    ({ base, bonusPct, matchPct, ptoDays, commuteDays } = HARDCODED_CURRENT);
    source = 'hardcoded fallback (documented in task spec; neither profile.yml nor modes/_profile.md parsed)';
  }

  return {
    base, bonusPct, matchPct, ptoDays, commuteDays: commuteDays ?? HARDCODED_CURRENT.commuteDays,
    health: DEFAULTS.health, commuteMonthly: DEFAULTS.commuteMonthly, equity: DEFAULTS.equity,
    source,
    assumptions: [
      `health: not tracked in profile data — assumed $${DEFAULTS.health.toLocaleString('en-US')} (midpoint of ~$8-16K typical)`,
      `commute cost: not tracked in profile data — assumed $0/mo`,
    ],
  };
}

// --- Core formula ---
export function computeAllIn({ base, bonusPct, matchPct, health, ptoDays, commuteMonthly = 0, equity = 0 }) {
  const bonusAmount = base * (bonusPct / 100);
  const cashTC = base + bonusAmount;
  const matchAmount = base * (matchPct / 100);
  const ptoValue = (ptoDays / 260) * cashTC;
  const commuteAnnual = commuteMonthly * 12;
  const allIn = base + bonusAmount + matchAmount + health + ptoValue + equity - commuteAnnual;
  return {
    base, bonusPct, bonusAmount, cashTC, matchPct, matchAmount, health,
    ptoDays, ptoValue, equity, commuteMonthly, commuteAnnual, allIn,
  };
}

function matchGap(matchPct, base) {
  if (matchPct >= MATCH_BASELINE_PCT) return null;
  const annualGap = ((MATCH_BASELINE_PCT - matchPct) / 100) * base;
  return { baselinePct: MATCH_BASELINE_PCT, roleMatchPct: matchPct, annualGap };
}

function verdictFor(deltaPct) {
  if (deltaPct >= 5) return 'clear raise once benefits are counted';
  if (deltaPct <= -5) return 'pay cut once benefits are counted';
  return 'roughly flat vs current package once benefits are counted';
}

// --- CLI ---
function parseRoleArgs(args) {
  const assumptions = [];
  const rangeRaw = flagValue(args, '--range');
  let range = null;
  if (rangeRaw !== undefined) {
    range = parseAmount(rangeRaw);
    if (range === null) fail(`--range value "${rangeRaw}" could not be parsed`);
  }

  const baseFlag = parseDollarFlag(args, '--base');
  let base = baseFlag.value;
  if (!baseFlag.provided) {
    if (range) {
      base = range.mid;
      assumptions.push(`base: not specified — using --range midpoint $${Math.round(base).toLocaleString('en-US')}`);
    } else {
      fail('--base or --range is required');
    }
  }

  const bonus = parseNumberFlag(args, '--bonus');
  if (!bonus.provided) assumptions.push(`bonus: not specified — assumed ${DEFAULTS.bonusPct}% target`);
  const match = parseNumberFlag(args, '--match');
  if (!match.provided) assumptions.push(`401k match: not specified — assumed ${DEFAULTS.matchPct}%`);
  const health = parseDollarFlag(args, '--health');
  if (!health.provided) assumptions.push(`health: not specified — assumed $${DEFAULTS.health.toLocaleString('en-US')}`);
  const pto = parseNumberFlag(args, '--pto');
  if (!pto.provided) assumptions.push(`PTO: not specified — assumed ${DEFAULTS.ptoDays} days`);
  const commuteMonthly = parseDollarFlag(args, '--commute-monthly');
  if (!commuteMonthly.provided) assumptions.push(`commute cost: not specified — assumed $0/mo`);
  const equity = parseDollarFlag(args, '--equity');
  if (!equity.provided) assumptions.push(`equity: not specified — assumed $0 (no equity)`);
  const commuteDays = parseNumberFlag(args, '--commute-days');

  return {
    base, bonusPct: bonus.value ?? DEFAULTS.bonusPct, matchPct: match.value ?? DEFAULTS.matchPct,
    health: health.value ?? DEFAULTS.health, ptoDays: pto.value ?? DEFAULTS.ptoDays,
    commuteMonthly: commuteMonthly.value ?? DEFAULTS.commuteMonthly, equity: equity.value ?? DEFAULTS.equity,
    commuteDays: commuteDays.value ?? null,
    range, assumptions,
  };
}

const fmtUSD = (n) => `$${Math.round(n).toLocaleString('en-US')}`;
const fmtPct = (p) => `${p >= 0 ? '+' : ''}${p.toFixed(1)}%`;

function buildResult(args) {
  const role = parseRoleArgs(args);
  const roleComp = computeAllIn(role);
  const current = loadCurrentPackage();
  const currentComp = computeAllIn(current);

  const deltaDollars = roleComp.allIn - currentComp.allIn;
  const deltaPct = (deltaDollars / currentComp.allIn) * 100;
  const gap = matchGap(role.matchPct, role.base);

  return {
    components: { ...roleComp, commuteDays: role.commuteDays },
    allIn: roleComp.allIn,
    current: {
      components: { ...currentComp, commuteDays: current.commuteDays },
      allIn: currentComp.allIn,
      source: current.source,
      assumptions: current.assumptions,
    },
    delta: { dollars: deltaDollars, percent: deltaPct },
    verdict: verdictFor(deltaPct),
    match401kGap: gap,
    assumptions: role.assumptions,
    range: role.range,
  };
}

function printSummary(result) {
  const c = result.components;
  console.log('\nALL-IN COMPENSATION\n');
  if (result.range) {
    console.log(`  Advertised range: ${fmtUSD(result.range.min)} - ${fmtUSD(result.range.max)} (midpoint ${fmtUSD(result.range.mid)})`);
  }
  console.log('  Role:');
  console.log(`      base                 ${fmtUSD(c.base)}`);
  console.log(`      bonus (${c.bonusPct}%)         ${fmtUSD(c.bonusAmount)}`);
  console.log(`      cash TC              ${fmtUSD(c.cashTC)}`);
  console.log(`      401k match (${c.matchPct}%)     ${fmtUSD(c.matchAmount)}`);
  console.log(`      health               ${fmtUSD(c.health)}`);
  console.log(`      PTO value (${c.ptoDays}d)      ${fmtUSD(c.ptoValue)}`);
  console.log(`      equity               ${fmtUSD(c.equity)}`);
  console.log(`      commute              -${fmtUSD(c.commuteAnnual)}${c.commuteDays !== null ? ` (${c.commuteDays}d/week)` : ''}`);
  console.log(`      ALL-IN               ${fmtUSD(c.allIn)}`);

  if (result.assumptions.length) {
    console.log('\n  Assumptions (not passed on CLI):');
    for (const a of result.assumptions) console.log(`      - ${a}`);
  }

  const cur = result.current.components;
  console.log(`\n  AJ's current package (source: ${result.current.source}):`);
  console.log(`      base ${fmtUSD(cur.base)}, bonus ${cur.bonusPct}%, match ${cur.matchPct}%, PTO ${cur.ptoDays}d`);
  console.log(`      ALL-IN               ${fmtUSD(cur.allIn)}`);
  if (result.current.assumptions.length) {
    for (const a of result.current.assumptions) console.log(`      - ${a}`);
  }

  console.log('\n  Comparison:');
  console.log(`      role all-in          ${fmtUSD(result.allIn)}`);
  console.log(`      current all-in       ${fmtUSD(result.current.allIn)}`);
  console.log(`      delta                ${fmtUSD(result.delta.dollars)} (${fmtPct(result.delta.percent)})`);
  console.log(`      verdict: ${result.verdict}`);

  if (result.match401kGap) {
    console.log(`\n  ⚠ 401k match ${result.match401kGap.roleMatchPct}% is below AJ's current ${result.match401kGap.baselinePct}% —`);
    console.log(`      annual gap: ${fmtUSD(result.match401kGap.annualGap)}`);
  }
  console.log('');
}

function selfTest() {
  const r = computeAllIn({ base: 100000, bonusPct: 10, matchPct: 5, health: 10000, ptoDays: 26, commuteMonthly: 100, equity: 5000 });
  const assert = (cond, msg) => { if (!cond) throw new Error(`self-test failed: ${msg}`); };
  assert(r.bonusAmount === 10000, 'bonus $');
  assert(r.cashTC === 110000, 'cash TC');
  assert(r.matchAmount === 5000, '401k match $');
  assert(Math.abs(r.ptoValue - 11000) < 1e-6, 'PTO value');
  assert(r.commuteAnnual === 1200, 'commute annual');
  const expectedAllIn = 100000 + 10000 + 5000 + 10000 + 11000 + 5000 - 1200;
  assert(Math.abs(r.allIn - expectedAllIn) < 1e-6, 'all-in total');

  const range = parseAmount('$201,200 - $278,500 USD');
  assert(range && range.min === 201200 && range.max === 278500, 'range parse');

  const gap = matchGap(4, 190000);
  assert(gap && Math.abs(gap.annualGap - 3800) < 1e-6, '401k gap calc');
  assert(matchGap(6, 190000) === null, 'no gap at baseline match');

  console.log('all-in-comp self-test OK (formula + range parse + match gap)');
}

function main() {
  const args = process.argv.slice(2);
  validateFlags(args, KNOWN_FLAGS, USAGE, { valueFlags: VALUE_FLAGS, requireOperand: true });
  if (hasFlag(args, '--self-test')) { selfTest(); return; }

  const result = buildResult(args);
  if (hasFlag(args, '--summary')) {
    printSummary(result);
  } else {
    console.log(JSON.stringify(result, null, 2));
  }
}

if (isMainModule(import.meta.url)) {
  main();
}
