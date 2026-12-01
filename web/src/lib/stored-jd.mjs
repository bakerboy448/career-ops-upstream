import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function readStoredJdEntries(jdsDir) {
  try {
    return fs.readdirSync(jdsDir);
  } catch {
    return [];
  }
}

/**
 * Find the saved copy of a posting's description in the data root's jds/.
 *
 * Same identity as lib/jd-store.mjs and archive-posting.mjs: the file name ends
 * in `_{sha256(url)[0:16]}.md|.pdf`, with numbered repeats for PDFs. Older text
 * captures carry a shorter hash, so a `.md` whose `url:` header equals the
 * posting URL also matches. Text wins unless PDF is explicitly selected.
 * Only names read from the directory are returned,
 * never a caller-supplied name.
 *
 * @param {string} jdsDir
 * @param {string|null|undefined} url
 * @param {{kind?: "pdf", entries?: string[], accept?: (filename: string) => boolean}} [options]
 * @returns {{filename: string, kind: "md"|"pdf"}|null}
 */
export function findStoredJd(jdsDir, url, { kind, entries, accept = () => true } = {}) {
  const wanted = String(url ?? "").trim();
  if (!/^https?:\/\//i.test(wanted)) return null;
  const hash = createHash("sha256").update(wanted).digest("hex").slice(0, 16);
  const names = entries ?? readStoredJdEntries(jdsDir);
  if (kind !== "pdf") {
    const md = names.find((n) => n.endsWith(`_${hash}.md`));
    if (md) return { filename: md, kind: "md" };
    for (const n of names) {
      if (!n.endsWith(".md")) continue;
      if (headerUrl(path.join(jdsDir, n)) === wanted) return { filename: n, kind: "md" };
    }
  }
  const pdfPattern = new RegExp(`_${hash}(?:-[2-9][0-9]*|-1[0-9]+)?\\.pdf$`);
  let pdf = null;
  let newest = -Infinity;
  for (const name of names) {
    if (!pdfPattern.test(name) || !accept(name)) continue;
    try {
      const stat = fs.statSync(path.join(jdsDir, name));
      if (!stat.isFile()) continue;
      if (stat.mtimeMs > newest || (stat.mtimeMs === newest && name.localeCompare(pdf ?? "", "en", { numeric: true }) > 0)) {
        pdf = name;
        newest = stat.mtimeMs;
      }
    } catch {
      // A removed capture must not hide another saved copy.
    }
  }
  return pdf ? { filename: pdf, kind: "pdf" } : null;
}

function headerUrl(file) {
  try {
    const fd = fs.openSync(file, "r");
    try {
      const buf = Buffer.alloc(2048);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      const m = buf.toString("utf8", 0, n).match(/^url:\s*(.+)$/m);
      if (!m) return null;
      try {
        return String(JSON.parse(m[1].trim()));
      } catch {
        return m[1].trim().replace(/^"|"$/g, "");
      }
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

/**
 * Split a saved text capture into its YAML-ish header fields and the JD text.
 * @param {string} text
 * @returns {{fields: Record<string, string>, body: string}}
 */
export function parseStoredJd(text) {
  const m = String(text).match(/^---\n([\s\S]*?)\n---\n?/);
  if (!m) return { fields: {}, body: String(text).trim() };
  const fields = {};
  for (const line of m[1].split("\n")) {
    const kv = line.match(/^([a-z_]+):\s*(.*)$/);
    if (!kv || kv[2] === '""' || kv[2] === "") continue;
    try {
      fields[kv[1]] = String(JSON.parse(kv[2]));
    } catch {
      fields[kv[1]] = kv[2];
    }
  }
  return { fields, body: String(text).slice(m[0].length).trim() };
}
