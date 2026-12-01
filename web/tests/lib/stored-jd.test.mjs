import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync, rmSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { findStoredJd, parseStoredJd } from "../../src/lib/stored-jd.mjs";

const hash = (u) => createHash("sha256").update(u).digest("hex").slice(0, 16);
const URL1 = "https://boards.example.com/acme/jobs/1";

function dir(files) {
  const d = mkdtempSync(join(tmpdir(), "jd-"));
  for (const [n, c] of Object.entries(files)) writeFileSync(join(d, n), c);
  return d;
}

test("matches a text capture by url hash", () => {
  const d = dir({ [`2026-01-01_acme_role_${hash(URL1)}.md`]: "x" });
  assert.deepEqual(findStoredJd(d, URL1), { filename: `2026-01-01_acme_role_${hash(URL1)}.md`, kind: "md" });
  rmSync(d, { recursive: true });
});

test("matches an older capture by its url header", () => {
  const d = dir({ "acme-role-2eee5c4f58.md": `---\nurl: ${JSON.stringify(URL1)}\n---\ntext` });
  assert.equal(findStoredJd(d, URL1)?.filename, "acme-role-2eee5c4f58.md");
  rmSync(d, { recursive: true });
});

test("text capture beats a PDF; a PDF alone matches", () => {
  const pdf = `2026-01-01_acme_role_${hash(URL1)}.pdf`;
  const md = `2026-01-02_acme_role_${hash(URL1)}.md`;
  const d = dir({ [pdf]: "p", [md]: "m" });
  assert.equal(findStoredJd(d, URL1)?.kind, "md");
  rmSync(d, { recursive: true });
  const d2 = dir({ [pdf]: "p" });
  assert.deepEqual(findStoredJd(d2, URL1), { filename: pdf, kind: "pdf" });
  rmSync(d2, { recursive: true });
});

test("no match, bad url, missing dir all return null", () => {
  const d = dir({ "other_deadbeefdeadbeef.md": "x" });
  assert.equal(findStoredJd(d, URL1), null);
  assert.equal(findStoredJd(d, "local:jds/x.pdf"), null);
  assert.equal(findStoredJd(null, URL1), null);
  assert.equal(findStoredJd(join(d, "nope"), URL1), null);
  rmSync(d, { recursive: true });
});

test("matches numbered repeat PDFs by the exact posting URL", () => {
  const pdf = `2026-01-01_acme_role_${hash(URL1)}-12.pdf`;
  const d = dir({ [pdf]: "p" });
  try {
    assert.deepEqual(findStoredJd(d, URL1), { filename: pdf, kind: "pdf" });
    assert.equal(findStoredJd(d, `${URL1}?different=1`), null);
    writeFileSync(join(d, `2026-01-02_acme_role_${hash(URL1)}.md`), "m");
    assert.equal(findStoredJd(d, URL1)?.kind, "md");
  } finally {
    rmSync(d, { recursive: true });
  }
});

test("explicit PDF selection finds the newest capture while the default prefers text", () => {
  const old = `2026-01-01_role_${hash(URL1)}-2.pdf`;
  const newest = `2026-01-01_role_${hash(URL1)}-12.pdf`;
  const md = `2026-01-01_role_${hash(URL1)}.md`;
  const d = dir({ [old]: "old", [newest]: "new", [md]: "text" });
  try {
    utimesSync(join(d, old), 1000, 1000);
    utimesSync(join(d, newest), 2000, 2000);
    assert.deepEqual(findStoredJd(d, URL1), { filename: md, kind: "md" });
    assert.deepEqual(findStoredJd(d, URL1, { kind: "pdf" }), { filename: newest, kind: "pdf" });
    assert.equal(findStoredJd(d, `${URL1}?other=1`, { kind: "pdf" }), null);
  } finally {
    rmSync(d, { recursive: true });
  }
});

test("a url that only shares a hash suffix pattern cannot escape the dir", () => {
  const d = dir({});
  assert.equal(findStoredJd(d, "https://x/../../etc/passwd"), null);
  rmSync(d, { recursive: true });
});

test("parseStoredJd splits header from body", () => {
  const { fields, body } = parseStoredJd(`---\nurl: "https://a/b"\ntitle: "T <b>"\nlocation: ""\n---\n\nLine one\nLine two\n`);
  assert.equal(fields.url, "https://a/b");
  assert.equal(fields.title, "T <b>");
  assert.equal("location" in fields, false);
  assert.equal(body, "Line one\nLine two");
});
