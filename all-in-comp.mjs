#!/usr/bin/env node
/**
 * all-in-comp.mjs — true all-in compensation calculator
 *
 * Cash TC alone understates a package: employer 401k match, health
 * contribution, PTO time-value, and commute cost all move the real number.
 * This computes a role's all-in value and compares it to the current
 * package so offers compare apples-to-apples.
 *
 * Formula:
 *   cashTC   = base + bonus$              (bonus$ = base * bonus%)
 *   allIn    = base + bonus$ + match$ + health + ptoValue + equity - commuteAnnual
 *   match$   = base * match%
 *   ptoValue = (ptoDays / 260) * cashTC
 *   commuteAnnual = commuteMonthly * 12   (commute-days is context only)
 *
 * The current package is config/profile.yml `compensation.current`; with no
 * base there, the role is reported with no comparison. A component nobody gave
 * (bonus, match, health, PTO, commute, equity) is left out of the sum and
 * listed in `notGiven`; it is never filled with an assumed value.
 *
 * Run: node all-in-comp.mjs --base 190000 --bonus 15 --match 4 --health 12000 --pto 15 --summary
 *      node all-in-comp.mjs --base 190000 --bonus 15 --match 4 --health 12000 --pto 15 --json
 *      node all-in-comp.mjs --range "$168,000 - $210,000" --summary
 */

import { flagValue, hasFlag, validateFlags } from './lib/cli-flags.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { parseAmount } from './providers/_salary-text.mjs';
import { getCareerOpsRoot } from './path-resolver.mjs';
import { readPackageConstants } from './lib/scoring-profile.mjs';

const USAGE = `Usage: node all-in-comp.mjs [options]

  --base <dollars>            Base salary. If omitted, --range midpoint is used.
  --bonus <percent>           Target bonus % of base. Left out when not given.
  --match <percent>           401k match % of base. Left out when not given.
  --health <dollars>          Annual employer health contribution. Left out when not given.
  --pto <days>                PTO days/year. Left out when not given.
  --commute-days <n>          Office days/week (context only, not in $ math).
  --commute-monthly <dollars> Monthly commute cost. Left out when not given.
  --equity <dollars>          Annualized equity value. Left out when not given.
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

/** The current package from config/profile.yml, or null when it has no base. */
export function loadCurrentPackage(root = getCareerOpsRoot()) {
  const { current } = readPackageConstants(root);
  if (current.base == null) return null;
  const { base, bonusPct, matchPct, ptoDays, commuteDays } = current;
  const label = { bonusPct: 'bonus', matchPct: '401k match', ptoDays: 'PTO' };
  return {
    base, bonusPct: bonusPct ?? 0, matchPct: matchPct ?? 0, ptoDays: ptoDays ?? 0, commuteDays,
    health: 0, commuteMonthly: 0, equity: 0,
    source: 'config/profile.yml compensation.current',
    notGiven: [
      ...Object.keys(label).filter((k) => current[k] == null).map((k) => `${label[k]}: not in profile data, left out`),
      'health: not in profile data, left out', 'commute cost: not in profile data, left out',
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

function matchGap(matchPct, base, baselinePct) {
  if (matchPct == null || baselinePct == null || matchPct >= baselinePct) return null;
  const annualGap = ((baselinePct - matchPct) / 100) * base;
  return { baselinePct, roleMatchPct: matchPct, annualGap };
}

function verdictFor(deltaPct) {
  if (deltaPct >= 5) return 'clear raise once benefits are counted';
  if (deltaPct <= -5) return 'pay cut once benefits are counted';
  return 'roughly flat vs current package once benefits are counted';
}

// --- CLI ---
function parseRoleArgs(args) {
  const notGiven = [];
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
      notGiven.push(`base: not given, the --range midpoint $${Math.round(base).toLocaleString('en-US')} is used`);
    } else {
      fail('--base or --range is required');
    }
  }

  const bonus = parseNumberFlag(args, '--bonus');
  if (!bonus.provided) notGiven.push('bonus: not given, left out');
  const match = parseNumberFlag(args, '--match');
  if (!match.provided) notGiven.push('401k match: not given, left out');
  const health = parseDollarFlag(args, '--health');
  if (!health.provided) notGiven.push('health: not given, left out');
  const pto = parseNumberFlag(args, '--pto');
  if (!pto.provided) notGiven.push('PTO: not given, left out');
  const commuteMonthly = parseDollarFlag(args, '--commute-monthly');
  if (!commuteMonthly.provided) notGiven.push('commute cost: not given, left out');
  const equity = parseDollarFlag(args, '--equity');
  if (!equity.provided) notGiven.push('equity: not given, left out');
  const commuteDays = parseNumberFlag(args, '--commute-days');

  return {
    base, bonusPct: bonus.value ?? 0, matchPct: match.value ?? 0,
    health: health.value ?? 0, ptoDays: pto.value ?? 0,
    commuteMonthly: commuteMonthly.value ?? 0, equity: equity.value ?? 0,
    commuteDays: commuteDays.value ?? null,
    matchGiven: match.provided,
    range, notGiven,
  };
}

const fmtUSD = (n) => `$${Math.round(n).toLocaleString('en-US')}`;
const fmtPct = (p) => `${p >= 0 ? '+' : ''}${p.toFixed(1)}%`;

function buildResult(args) {
  const role = parseRoleArgs(args);
  const roleComp = computeAllIn(role);
  const current = loadCurrentPackage();
  const currentComp = current && computeAllIn(current);

  const deltaDollars = current ? roleComp.allIn - currentComp.allIn : null;
  const deltaPct = current ? (deltaDollars / currentComp.allIn) * 100 : null;
  const { matchBaselinePct } = readPackageConstants(getCareerOpsRoot());
  const gap = matchGap(role.matchGiven ? role.matchPct : null, role.base, matchBaselinePct);

  return {
    components: { ...roleComp, commuteDays: role.commuteDays },
    allIn: roleComp.allIn,
    current: current && {
      components: { ...currentComp, commuteDays: current.commuteDays },
      allIn: currentComp.allIn,
      source: current.source,
      notGiven: current.notGiven,
    },
    delta: current && { dollars: deltaDollars, percent: deltaPct },
    verdict: current ? verdictFor(deltaPct) : null,
    match401kGap: gap,
    notGiven: role.notGiven,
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

  if (result.notGiven.length) {
    console.log('\n  Not given (left out of the sum):');
    for (const a of result.notGiven) console.log(`      - ${a}`);
  }

  if (!result.current) {
    console.log('\n  No current package: set compensation.current.base in config/profile.yml to compare.');
  } else {
    printComparison(result);
  }

  if (result.match401kGap) {
    console.log(`\n  ⚠ 401k match ${result.match401kGap.roleMatchPct}% is below the ${result.match401kGap.baselinePct}% baseline —`);
    console.log(`      annual gap: ${fmtUSD(result.match401kGap.annualGap)}`);
  }
  console.log('');
}

function printComparison(result) {
  const cur = result.current.components;
  console.log(`\n  Current package (source: ${result.current.source}):`);
  console.log(`      base ${fmtUSD(cur.base)}, bonus ${cur.bonusPct}%, match ${cur.matchPct}%, PTO ${cur.ptoDays}d`);
  console.log(`      ALL-IN               ${fmtUSD(cur.allIn)}`);
  if (result.current.notGiven.length) {
    for (const a of result.current.notGiven) console.log(`      - ${a}`);
  }

  console.log('\n  Comparison:');
  console.log(`      role all-in          ${fmtUSD(result.allIn)}`);
  console.log(`      current all-in       ${fmtUSD(result.current.allIn)}`);
  console.log(`      delta                ${fmtUSD(result.delta.dollars)} (${fmtPct(result.delta.percent)})`);
  console.log(`      verdict: ${result.verdict}`);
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

  const gap = matchGap(4, 190000, 6);
  assert(gap && Math.abs(gap.annualGap - 3800) < 1e-6, '401k gap calc');
  assert(matchGap(6, 190000, 6) === null, 'no gap at baseline match');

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
