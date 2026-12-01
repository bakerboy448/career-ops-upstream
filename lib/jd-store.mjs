/**
 * jd-store.mjs — save a posting's full JD text to `jds/` in the data root.
 *
 * The archive in `jds/` used to fill only when someone ran archive-posting.mjs
 * by hand (a PDF per pending URL). Nothing in the scan or the batch path wrote
 * to it, so it stopped growing the day the manual runs stopped. This module is
 * the automatic writer: scan.mjs calls it for every added offer whose provider
 * shipped a description, and batch-runner.sh calls it (through jd-store.mjs's
 * CLI) with the JD file it already fetched for the worker, which is otherwise
 * deleted after the run.
 *
 * File: jds/{date}_{company}_{role}_{sha256(url)[0:16]}.md
 *   Same stem grammar as archive-posting.mjs, so a PDF and a text capture of one
 *   posting share the hash. One text capture per URL: a second call for the same
 *   URL keeps the first file.
 * Content: a YAML header (url, company, title, captured, posted_at, location,
 *   remote, seniority, salary_min, salary_max, salary_currency, source), then the
 *   JD text. Header strings are JSON-quoted, so the header is valid YAML whatever
 *   the posting contains.
 *
 * The JD text is untrusted third-party content stored as data. Nothing here
 * evaluates it.
 */

import { createHash } from 'crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, unlinkSync } from 'fs';
import { join } from 'path';
import { captureSlug } from '../jd-capture.mjs';
import { localToday } from './local-today.mjs';
import { detectNonContentMarker } from '../check-jd-archive.mjs';
import { parseScanHistoryLine } from './scan-history-columns.mjs';
import { renameSyncWithRetry } from './rename-retry.mjs';

/** Shorter text is a page shell, not a posting. */
export const MIN_JD_CHARS = 300;
/** Upper bound on one capture; real postings are well under this. */
export const MAX_JD_CHARS = 100_000;

export function urlIdentity(url) {
  return createHash('sha256').update(String(url)).digest('hex').slice(0, 16);
}

const HTML_HINT = /<\s*(?:html|body|div|p|br|li|ul|h[1-6]|span|section|article)\b/i;

/** Plain text from a fetched JD that may still be HTML, keeping line breaks. */
export function toPlainText(raw) {
  const text = String(raw ?? '').replace(/\r\n?/g, '\n');
  if (!HTML_HINT.test(text)) return text.trim();
  return text
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, ' ')
    .replace(/<\s*(?:br|\/p|\/div|\/ul|\/ol|\/h[1-6]|\/tr|\/section|\/article)\b[^>]*>/gi, '\n')
    .replace(/<\s*li\b[^>]*>/gi, '\n- ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&amp;/gi, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function yamlScalar(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  const s = String(value ?? '').replace(/[\r\n\t]+/g, ' ').trim();
  return s === '' ? '""' : JSON.stringify(s);
}

function renderHeader(fields) {
  const keys = ['url', 'company', 'title', 'captured', 'posted_at', 'location', 'metro', 'remote', 'seniority', 'title_level',
    'salary_min', 'salary_max', 'salary_currency', 'pay_mid', 'period_original', 'pay_source', 'pay_confidence', 'source'];
  const lines = keys.map((k) => `${k}: ${yamlScalar(fields[k])}`);
  return `---\n${lines.join('\n')}\n---\n`;
}

/** Existing text capture for this URL, or null. Matches on the hash, not the date. */
export function findTextCapture(jdsDir, url) {
  const suffix = `_${urlIdentity(url)}.md`;
  let names;
  try { names = readdirSync(jdsDir); } catch { return null; }
  return names.find((n) => n.endsWith(suffix)) ?? null;
}

/**
 * Save one JD.
 *
 * @param {object} args
 * @param {string} args.jdsDir  Target directory (created when missing).
 * @param {string} args.url     Posting URL; identity of the capture.
 * @param {string} args.text    JD text or HTML.
 * @param {object} [args.fields] Header values: company, title, posted_at, location,
 *   remote, seniority, salary_min, salary_max, salary_currency, source.
 * @param {string} [args.date]  Capture date (YYYY-MM-DD); defaults to local today.
 * @returns {{status: 'saved'|'exists'|'skipped', filename?: string, reason?: string}}
 */
export function saveJdText({ jdsDir, url, text, fields = {}, date }) {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url.trim())) {
    return { status: 'skipped', reason: 'no http(s) url' };
  }
  const cleanUrl = url.trim();

  const existing = findTextCapture(jdsDir, cleanUrl);
  if (existing) return { status: 'exists', filename: existing };

  const body = toPlainText(text).slice(0, MAX_JD_CHARS);
  if (body.length < MIN_JD_CHARS) return { status: 'skipped', reason: `text too short (${body.length} chars)` };
  const marker = detectNonContentMarker(body);
  if (marker) return { status: 'skipped', reason: marker.reason };

  const captured = date || localToday();
  const company = fields.company || '';
  const role = fields.title || '';
  const filename = `${captured}_${captureSlug(company) || 'unknown'}_${captureSlug(role) || 'job'}_${urlIdentity(cleanUrl)}.md`;

  mkdirSync(jdsDir, { recursive: true });
  const target = join(jdsDir, filename);
  const tmp = `${target}.tmp-${process.pid}`;
  try {
    writeFileSync(tmp, `${renderHeader({ ...fields, url: cleanUrl, captured })}\n${body}\n`, { flag: 'wx' });
    renameSyncWithRetry(tmp, target);
  } catch (err) {
    try { unlinkSync(tmp); } catch { /* nothing to clean */ }
    throw err;
  }
  return { status: 'saved', filename };
}

/**
 * The scan-history row for a URL, as a record keyed by SCAN_HISTORY_COLUMNS,
 * or null. Takes the last row that names the URL (the freshest status). Used by
 * the batch path, which only knows the URL.
 */
export function lookupScanHistory(historyPath, url) {
  if (!existsSync(historyPath)) return null;
  const wanted = String(url).trim();
  let found = null;
  for (const line of readFileSync(historyPath, 'utf8').split('\n')) {
    if (!line.startsWith(wanted)) continue;
    const record = parseScanHistoryLine(line);
    if (record.url === wanted) found = record;
  }
  return found;
}
