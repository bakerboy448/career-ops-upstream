// careerOpsCodeRoot() is the CODE root (core scripts, modes/, templates/);
// careerOpsRoot()/careerOpsRoot() are the per-user DATA root (upstream semantics). The folder-mount image sets only
// CAREER_OPS_DATA_DIR, so a code root that follows it points rootScript() at a
// data dir with no scripts (tracker.mjs missing, /analytics shows 0 of 0).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import "../helpers/web-ts-alias-loader.mjs";

const { careerOpsCodeRoot, careerOpsRoot, rootScript } = await import("../../src/lib/career-ops.ts");

function withEnv(vars, fn) {
  const prev = {};
  for (const k of Object.keys(vars)) {
    prev[k] = process.env[k];
    if (vars[k] === undefined) delete process.env[k];
    else process.env[k] = vars[k];
  }
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

const checkout = path.resolve(process.cwd(), "..");

test("CAREER_OPS_DATA_DIR set, no CAREER_OPS_ROOT: scripts resolve at the code root, data at the data dir", () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "code-root-data-"));
  withEnv({ CAREER_OPS_DATA_DIR: data, CAREER_OPS_ROOT: undefined }, () => {
    assert.equal(careerOpsCodeRoot(), checkout);
    assert.equal(rootScript("tracker"), path.join(checkout, "tracker.mjs"));
    assert.equal(careerOpsRoot(), data);
  });
});

test("neither variable set: code and data roots are the same checkout", () => {
  withEnv({ CAREER_OPS_DATA_DIR: undefined, CAREER_OPS_ROOT: undefined }, () => {
    assert.equal(careerOpsCodeRoot(), checkout);
    assert.equal(careerOpsRoot(), checkout);
  });
});

test("CAREER_OPS_ROOT only: the data root follows it", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "code-root-dev-"));
  withEnv({ CAREER_OPS_DATA_DIR: undefined, CAREER_OPS_ROOT: root }, () => {
    assert.equal(careerOpsRoot(), root);
  });
});
