import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import "../helpers/web-ts-alias-loader.mjs";

const { readInbox, readApplications, findStoredJdFor } = await import("../../src/lib/career-ops.ts");
const { GET } = await import("../../src/app/api/jd/[id]/route.ts");
const posting = "https://example.com/jobs/7?source=board&team=platform";
const hash = createHash("sha256").update(posting).digest("hex").slice(0, 16);
const savedPdf = fs.readFileSync(new URL("../fixtures/saved-posting.pdf", import.meta.url));

async function fixture(run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "saved-posting-"));
  const previous = process.env.CAREER_OPS_ROOT;
  const previousCodeRoot = process.env.CAREER_OPS_CODE_ROOT;
  process.env.CAREER_OPS_ROOT = root;
  process.env.CAREER_OPS_CODE_ROOT = path.resolve(import.meta.dirname, '../../..');
  for (const folder of ["jds", "data", "reports"]) fs.mkdirSync(path.join(root, folder));
  fs.copyFileSync(new URL("../../../tracker-aliases.json", import.meta.url), path.join(root, "tracker-aliases.json"));
  fs.writeFileSync(path.join(root, "jds", `capture_${hash}-12.pdf`), savedPdf);
  fs.writeFileSync(path.join(root, "jds", `capture_${hash}.md`), `---\nurl: ${JSON.stringify(posting)}\n---\nSaved text`);
  fs.writeFileSync(path.join(root, "data", "pipeline.md"), `## Pending\n\n- [ ] ${posting} | Example | Platform Engineer\n`);
  fs.writeFileSync(path.join(root, "data", "applications.md"), [
    "| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |",
    "|---|---|---|---|---|---|---|---|---|---|",
    `| 7 | 2026-01-01 | Example | Platform Engineer | 4 | Evaluated | | | | ${posting} |`,
  ].join("\n"));
  try { await run(root); } finally {
    if (previous === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = previous;
    if (previousCodeRoot === undefined) delete process.env.CAREER_OPS_CODE_ROOT;
    else process.env.CAREER_OPS_CODE_ROOT = previousCodeRoot;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const get = (id, params = {}) => GET(new Request(`http://localhost/api/jd/${id}?${new URLSearchParams(params)}`), { params: Promise.resolve({ id }) });

for (const kind of ["empty", "outage"]) {
  test(`the JD route rejects a preserved ${kind} PDF instead of serving it as a posting`, async () => {
    await fixture(async (root) => {
      const file = path.join(root, "jds", `capture_${hash}-12.pdf`);
      const original = fs.readFileSync(new URL(`../fixtures/${kind}-posting.pdf`, import.meta.url));
      fs.writeFileSync(file, original);
      const response = await get("by-url", { url: posting, kind: "pdf" });
      assert.equal(response.status, 422);
      assert.match(await response.text(), /original file is preserved/);
      assert.deepEqual(fs.readFileSync(file), original);
    });
  });
}

test("inbox and tracker rows expose a saved PDF without a report file", async () => {
  await fixture(async () => {
    for (const row of [readInbox([])[0], readApplications()[0]]) {
      assert.ok(row.savedPostingHref);
      const url = new URL(row.savedPostingHref, "http://localhost");
      assert.equal(url.pathname, "/api/jd/by-url");
      assert.equal(url.searchParams.get("url"), posting);
      assert.equal(url.searchParams.get("kind"), "pdf");
    }
  });
});

test("the existing JD route supports URL lookup and explicit PDF preference", async () => {
  await fixture(async () => {
    const response = await get("by-url", { url: posting, kind: "pdf" });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "application/pdf");
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), savedPdf);
    assert.equal(findStoredJdFor(posting)?.kind, "md");
    assert.equal(findStoredJdFor(posting, { kind: "pdf" })?.kind, "pdf");
    assert.equal((await get("by-url", { url: `${posting}&other=1`, kind: "pdf" })).status, 404);
    assert.equal((await get("by-url", { url: "file:///etc/passwd", kind: "pdf" })).status, 400);
    assert.equal((await get("by-url", { filename: "../private.pdf" })).status, 400);
    assert.equal((await get("by-url", { url: posting, kind: "html" })).status, 400);
    for (const invalid of [`${posting} WRONG`, ` ${posting}`, `${posting}\n`, "https://"]) {
      assert.equal((await get("by-url", { url: invalid, kind: "pdf" })).status, 400);
    }
  });
});

test("a newer outside symlink does not hide an older contained PDF", async () => {
  await fixture(async (root) => {
    const saved = path.join(root, "jds", `capture_${hash}-12.pdf`);
    const outside = path.join(root, "private.pdf");
    fs.utimesSync(saved, 1000, 1000);
    fs.writeFileSync(outside, "private");
    fs.utimesSync(outside, 2000, 2000);
    fs.symlinkSync(outside, path.join(root, "jds", `newer_${hash}.pdf`));
    const response = await get("by-url", { url: posting, kind: "pdf" });
    assert.equal(response.status, 200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), savedPdf);
  });
});

test("batch row reads list jds once per call and refresh on the next call", async () => {
  await fixture(async (root) => {
    const urls = [posting, "https://example.com/jobs/8", "https://example.com/jobs/9"];
    for (const url of urls.slice(1)) {
      const key = createHash("sha256").update(url).digest("hex").slice(0, 16);
      fs.writeFileSync(path.join(root, "jds", `capture_${key}.pdf`), "%PDF-row");
    }
    fs.writeFileSync(path.join(root, "data", "pipeline.md"), urls.map((url) => `- [ ] ${url} | Example | Engineer`).join("\n"));
    fs.writeFileSync(path.join(root, "data", "applications.md"), [
      "| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |",
      "|---|---|---|---|---|---|---|---|---|---|",
      ...urls.map((url, i) => `| ${i + 7} | 2026-01-01 | Example | Engineer | 4 | Evaluated | | | | ${url} |`),
    ].join("\n"));
    const original = fs.readdirSync;
    let listings = 0;
    fs.readdirSync = (dir, ...args) => {
      if (String(dir) === path.join(root, "jds")) listings++;
      return original(dir, ...args);
    };
    try {
      assert.equal(readApplications().filter((row) => row.savedPostingHref).length, 3);
      assert.equal(listings, 1);
      listings = 0;
      assert.equal(readInbox([]).filter((row) => row.savedPostingHref).length, 3);
      assert.equal(listings, 1);
      fs.unlinkSync(path.join(root, "jds", `capture_${hash}-12.pdf`));
      listings = 0;
      assert.equal(readApplications().filter((row) => row.savedPostingHref).length, 2);
      assert.equal(listings, 1);
    } finally {
      fs.readdirSync = original;
    }
  });
});

test("URL lookup preserves percent-escape spelling in posting identity", async () => {
  await fixture(async (root) => {
    const url = "https://example.com/jobs/encoded?team=%2F";
    const key = createHash("sha256").update(url).digest("hex").slice(0, 16);
    fs.writeFileSync(path.join(root, "jds", `capture_${key}.pdf`), savedPdf);
    assert.equal((await get("by-url", { url, kind: "pdf" })).status, 200);
    assert.equal((await get("by-url", { url: url.replace("%2F", "%2f"), kind: "pdf" })).status, 404);
  });
});

test("URL-based lookup preserves the existing regular-file and realpath containment checks", async () => {
  await fixture(async (root) => {
    fs.unlinkSync(path.join(root, "jds", `capture_${hash}-12.pdf`));
    fs.writeFileSync(path.join(root, "private.pdf"), "private");
    fs.symlinkSync(path.join(root, "private.pdf"), path.join(root, "jds", `escape_${hash}.pdf`));
    assert.equal((await get("by-url", { url: posting, kind: "pdf" })).status, 404);
    fs.unlinkSync(path.join(root, "jds", `escape_${hash}.pdf`));
    fs.mkdirSync(path.join(root, "jds", `directory_${hash}.pdf`));
    assert.equal((await get("by-url", { url: posting, kind: "pdf" })).status, 404);
  });
});

test("numeric report lookups retain text by default and ignore a conflicting URL parameter", async () => {
  await fixture(async (root) => {
    fs.writeFileSync(path.join(root, "reports", "7-example.md"), `# Example\n\n**URL:** ${posting}\n`);
    const normal = await get("7");
    assert.equal(normal.status, 200);
    assert.equal(normal.headers.get("content-type"), "text/plain; charset=utf-8");
    assert.match(await normal.text(), /Saved text/);
    const pdf = await get("7", { kind: "pdf", url: "https://different.example/job" });
    assert.equal(pdf.status, 200);
    assert.deepEqual(Buffer.from(await pdf.arrayBuffer()), savedPdf);
  });
});
