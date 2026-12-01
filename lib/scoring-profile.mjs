/**
 * scoring-profile.mjs — per-user scoring weights and comp-package constants.
 *
 * rescore.mjs, all-in-comp.mjs and shortlist.mjs read their tunables from
 * config/profile.yml (`scoring:` and `compensation:`). Every default below
 * is the value those scripts shipped with, so a profile with no override
 * scores exactly as before. A non-numeric or unknown override is ignored.
 */

import { readFileSync } from 'node:fs';
import { loadYaml } from './yaml-document.mjs';
import { getProfilePath } from '../path-resolver.mjs';

export const DEFAULT_WEIGHTS = Object.freeze({
  base_start: 2.5,
  apply_bar: 3.5,
  archetype: Object.freeze({ strong: 1.0, qualified: 0.3, excluded: -1.2, none: -0.6 }),
  seniority: Object.freeze({ seniorOrLead: 0.3, belowFloorGrind: -0.8, unknown: 0.0 }),
  comp: Object.freeze({ aboveTarget: 0.2, meetsFloor: 0.0, belowFloor: -0.5, unknown: -0.1, noTarget: 0.0 }),
  companyType: Object.freeze({
    credit_union: 0.6, bank: 0.3, us_bulge_bracket: -0.5, consulting: -0.2, vendor: -0.1,
    enterprise: -0.4, fintech: -0.7, crypto: -0.9, other: 0.0,
  }),
  is_canadian: 0.4,
  icVsMgmt: Object.freeze({ icTechnical: 0.3, ic: 0.0, mixed: 0.0, management: -0.8, unknown: 0.0 }),
  payments_ops: -0.4,
});

// profile.yml key (snake_case, as users write it) -> internal key
const GROUP_KEYS = {
  seniority: { senior_or_lead: 'seniorOrLead', below_floor_grind: 'belowFloorGrind' },
  comp: { above_target: 'aboveTarget', meets_floor: 'meetsFloor', below_floor: 'belowFloor', no_target: 'noTarget' },
  company_type: { _group: 'companyType' },
  ic_vs_mgmt: { _group: 'icVsMgmt', ic_technical: 'icTechnical' },
  archetype: {},
};

export const DEFAULT_CURRENT_PACKAGE = Object.freeze({ base: 162000, bonusPct: 24, matchPct: 6, ptoDays: 24, commuteDays: 3 });
export const DEFAULT_ESTIMATE = Object.freeze({ bonusPct: 10, matchPct: 4, health: 12000, ptoDays: 15, commuteMonthly: 0, equity: 0 });
export const DEFAULT_MATCH_BASELINE_PCT = 6;

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const finite = (v) => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '')) && Number.isFinite(Number(v));

function overlayGroup(base, over, keyMap) {
  const out = { ...base };
  if (!isObj(over)) return out;
  for (const [k, v] of Object.entries(over)) {
    const key = keyMap[k] ?? k;
    if (key === '_group') continue;
    if (key in base && finite(v)) out[key] = Number(v);
  }
  return out;
}

/** Merge a profile's `scoring:` block over DEFAULT_WEIGHTS. */
export function resolveWeights(scoring) {
  const s = isObj(scoring) ? scoring : {};
  const w = { ...DEFAULT_WEIGHTS };
  if (finite(s.base_start)) w.base_start = Number(s.base_start);
  if (finite(s.apply_bar)) w.apply_bar = Number(s.apply_bar);
  if (finite(s.is_canadian)) w.is_canadian = Number(s.is_canadian);
  if (finite(s.payments_ops)) w.payments_ops = Number(s.payments_ops);
  for (const [yamlKey, map] of Object.entries(GROUP_KEYS)) {
    const internal = map._group ?? yamlKey;
    w[internal] = overlayGroup(DEFAULT_WEIGHTS[internal], s[yamlKey], map);
  }
  return w;
}

function pick(over, keyMap, base) {
  const out = { ...base };
  if (!isObj(over)) return out;
  for (const [k, internal] of Object.entries(keyMap)) {
    if (finite(over[k])) out[internal] = Number(over[k]);
  }
  return out;
}

/** Package constants from `compensation:` (current_fallback, estimate_defaults, match_baseline_pct). */
export function resolvePackageConstants(compensation) {
  const c = isObj(compensation) ? compensation : {};
  return {
    currentFallback: pick(c.current_fallback,
      { base: 'base', bonus_pct: 'bonusPct', match_pct: 'matchPct', pto_days: 'ptoDays', commute_days: 'commuteDays' },
      DEFAULT_CURRENT_PACKAGE),
    estimate: pick(c.estimate_defaults,
      { bonus_pct: 'bonusPct', match_pct: 'matchPct', health: 'health', pto_days: 'ptoDays', commute_monthly: 'commuteMonthly', equity: 'equity' },
      DEFAULT_ESTIMATE),
    matchBaselinePct: finite(c.match_baseline_pct) ? Number(c.match_baseline_pct) : DEFAULT_MATCH_BASELINE_PCT,
  };
}

function readDoc(root) {
  try {
    const doc = loadYaml(readFileSync(getProfilePath(root), 'utf-8'));
    return isObj(doc) ? doc : {};
  } catch {
    return {};
  }
}

export function readScoringWeights(root) {
  return resolveWeights(readDoc(root).scoring);
}

export function readPackageConstants(root) {
  return resolvePackageConstants(readDoc(root).compensation);
}
