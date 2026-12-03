// tests/all-in-comp-data-root.test.mjs — all-in-comp.mjs reads the current
// package from the USER's data root, not the code root it lives in.
//
// It defaulted loadCurrentPackage() to dirname(import.meta.url), so in a
// multi-user container (code at /app, data at /app/userdata) it never found
// config/profile.yml and silently used HARDCODED_CURRENT.
//
// Run:  node --test tests/all-in-comp-data-root.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

test('all-in-comp reads compensation.current from CAREER_OPS_DATA_DIR', () => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'career-ops-allin-root-'));
  const decoyCwd = mkdtempSync(join(tmpdir(), 'career-ops-allin-cwd-'));
  try {
    mkdirSync(join(dataRoot, 'config'), { recursive: true });
    writeFileSync(join(dataRoot, 'config', 'profile.yml'), [
      'compensation:',
      '  current:',
      '    base: 123000',
      '    bonus_pct: 7',
      '    match_pct: 3',
      '    pto_days: 18',
      '',
    ].join('\n'));
    const r = spawnSync(process.execPath, [join(ROOT, 'all-in-comp.mjs'), '--base', '100000', '--json'], {
      cwd: decoyCwd,
      encoding: 'utf-8',
      timeout: 60_000,
      env: { ...process.env, CAREER_OPS_DATA_DIR: dataRoot, CAREER_OPS_ROOT: '' },
    });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.current.source, 'config/profile.yml compensation.current');
    assert.equal(out.current.components.base, 123000);
    assert.equal(out.current.components.bonusPct, 7);
    assert.equal(out.current.components.matchPct, 3);
    assert.equal(out.current.components.ptoDays, 18);
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
    rmSync(decoyCwd, { recursive: true, force: true });
  }
});
