// tests/scoring-profile.test.mjs — rescore/all-in-comp/shortlist read weights
// and package constants from config/profile.yml. Defaults reproduce the values
// the scripts shipped with; an override changes the output.
//
// Run:  node --test tests/scoring-profile.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_WEIGHTS, resolveWeights, resolvePackageConstants,
  DEFAULT_CURRENT_PACKAGE, DEFAULT_ESTIMATE, DEFAULT_MATCH_BASELINE_PCT,
} from '../lib/scoring-profile.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

// The values the scripts hard-coded before this change.
const SHIPPED = {
  base_start: 2.5, apply_bar: 3.5, is_canadian: 0.4, payments_ops: -0.4,
  archetype: { strong: 1.0, qualified: 0.3, excluded: -1.2, none: -0.6 },
  seniority: { seniorOrLead: 0.3, belowFloorGrind: -0.8, unknown: 0.0 },
  comp: { aboveTarget: 0.2, meetsFloor: 0.0, belowFloor: -0.5, unknown: -0.1, noTarget: 0.0 },
  companyType: { credit_union: 0.6, bank: 0.3, us_bulge_bracket: -0.5, consulting: -0.2, vendor: -0.1, enterprise: -0.4, fintech: -0.7, crypto: -0.9, other: 0.0 },
  icVsMgmt: { icTechnical: 0.3, ic: 0.0, mixed: 0.0, management: -0.8, unknown: 0.0 },
};

test('defaults equal the previously hard-coded weights and package constants', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(resolveWeights(undefined))), SHIPPED);
  assert.deepEqual(JSON.parse(JSON.stringify(DEFAULT_WEIGHTS)), SHIPPED);
  assert.deepEqual({ ...DEFAULT_CURRENT_PACKAGE }, { base: 162000, bonusPct: 24, matchPct: 6, ptoDays: 24, commuteDays: 3 });
  assert.deepEqual({ ...DEFAULT_ESTIMATE }, { bonusPct: 10, matchPct: 4, health: 12000, ptoDays: 15, commuteMonthly: 0, equity: 0 });
  assert.equal(DEFAULT_MATCH_BASELINE_PCT, 6);
  assert.deepEqual(resolvePackageConstants(null).estimate, { ...DEFAULT_ESTIMATE });
});

test('overrides apply; non-numeric and unknown keys are ignored', () => {
  const w = resolveWeights({
    apply_bar: 4, company_type: { bank: 1.5, bogus: 9, fintech: 'x' },
    seniority: { senior_or_lead: 0.9 }, ic_vs_mgmt: { ic_technical: 0.1 },
  });
  assert.equal(w.apply_bar, 4);
  assert.equal(w.companyType.bank, 1.5);
  assert.equal(w.companyType.fintech, -0.7);
  assert.equal('bogus' in w.companyType, false);
  assert.equal(w.seniority.seniorOrLead, 0.9);
  assert.equal(w.icVsMgmt.icTechnical, 0.1);
  assert.equal(w.base_start, 2.5);
  const p = resolvePackageConstants({ estimate_defaults: { health: 5000 }, match_baseline_pct: 3 });
  assert.equal(p.estimate.health, 5000);
  assert.equal(p.estimate.bonusPct, 10);
  assert.equal(p.matchBaselinePct, 3);
});

function runWith(profileYaml, script, args, features) {
  const dataRoot = mkdtempSync(join(tmpdir(), 'career-ops-scoring-'));
  try {
    mkdirSync(join(dataRoot, 'config'), { recursive: true });
    mkdirSync(join(dataRoot, 'data'), { recursive: true });
    mkdirSync(join(dataRoot, 'modes'), { recursive: true });
    writeFileSync(join(dataRoot, 'config', 'profile.yml'), profileYaml);
    if (features) writeFileSync(join(dataRoot, 'data', 'features.json'), JSON.stringify(features));
    const r = spawnSync(process.execPath, [join(ROOT, script), ...args], {
      cwd: dataRoot, encoding: 'utf-8', timeout: 60_000,
      env: { ...process.env, CAREER_OPS_DATA_DIR: dataRoot, CAREER_OPS_ROOT: '' },
    });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
  }
}

const FEATURES = [{
  report_num: 1, company: 'Maple CU', role: 'Lead Analytics Engineer', archetype: 'TM Analytics',
  company_type: 'credit_union', is_canadian: true, ic_vs_mgmt: 'ic', comp_mid: 200000, comp_high: 220000, existing_score: 3,
}];

test('rescore: defaults score as shipped, a profile override changes the score', () => {
  // 2.5 + 1.0 (archetype) + 0.3 (seniority) + 0 (no comp target) + 0.6 (CU) + 0.4 (CA) + 0.3 (IC tech) = 5.1 -> clamp 5
  const base = runWith('name: x\n', 'rescore.mjs', ['--json'], FEATURES);
  assert.equal(base[0].new_score, 5);
  const lowered = runWith('scoring:\n  base_start: 1.0\n  company_type:\n    credit_union: 0.1\n', 'rescore.mjs', ['--json'], FEATURES);
  // 1.0 + 1.0 + 0.3 + 0.1 + 0.4 + 0.3 = 3.1
  assert.equal(lowered[0].new_score, 3.1);
  assert.equal(lowered[0].decision, 'SKIP');
  const bar = runWith('scoring:\n  base_start: 1.0\n  apply_bar: 3.0\n  company_type:\n    credit_union: 0.1\n', 'rescore.mjs', ['--json'], FEATURES);
  assert.equal(bar[0].decision, 'PURSUE');
});

test('all-in-comp: default estimate fill unchanged, override changes it', () => {
  const profile = 'compensation:\n  current:\n    base: 100000\n    bonus_pct: 10\n    match_pct: 6\n    pto_days: 20\n';
  const base = runWith(profile, 'all-in-comp.mjs', ['--base', '100000', '--json']);
  assert.equal(base.components.bonusPct, 10);
  assert.equal(base.components.matchPct, 4);
  assert.equal(base.components.health, 12000);
  assert.equal(base.components.ptoDays, 15);
  assert.equal(base.match401kGap.baselinePct, 6);
  const over = runWith(`${profile}  estimate_defaults:\n    bonus_pct: 20\n    health: 5000\n  match_baseline_pct: 5\n`,
    'all-in-comp.mjs', ['--base', '100000', '--json']);
  assert.equal(over.components.bonusPct, 20);
  assert.equal(over.components.health, 5000);
  assert.equal(over.match401kGap.baselinePct, 5);
});

test('all-in-comp: hardcoded current fallback follows the profile when nothing else parses', () => {
  const base = runWith('name: x\n', 'all-in-comp.mjs', ['--base', '100000', '--json']);
  assert.equal(base.current.components.base, 162000);
  assert.equal(base.current.components.bonusPct, 24);
  const over = runWith('compensation:\n  current_fallback:\n    base: 90000\n', 'all-in-comp.mjs', ['--base', '100000', '--json']);
  assert.equal(over.current.components.base, 90000);
  assert.equal(over.current.components.bonusPct, 24);
});

test('shortlist: --min defaults to scoring.apply_bar', () => {
  const rows = [{ ...FEATURES[0], comp_mid: null, comp_high: null }];
  const base = runWith('name: x\n', 'shortlist.mjs', ['--json'], rows);
  assert.equal(base.minFit, 3.5);
  const over = runWith('scoring:\n  apply_bar: 4.5\n', 'shortlist.mjs', ['--json'], rows);
  assert.equal(over.minFit, 4.5);
});
