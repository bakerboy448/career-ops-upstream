#!/usr/bin/env node

/**
 * migrate-records.mjs — bring every stored record onto the standard fields.
 *
 * Standardizes, in one idempotent pass over a data root:
 *   - location   -> canonical "City, ST" / "City, Country" / "Remote (US)" (lib/location-normalize.mjs)
 *   - metro      -> US metro of the location (new)
 *   - remote     -> work mode, filled from the raw location text when empty
 *   - company    -> one canonical employer name (lib/company-canon.mjs); normalized_company follows
 *   - salary     -> the posted figures as given: a range an older run multiplied by HOURS_PER_YEAR
 *                   is restored from pay_raw, and a period the source never stated is cleared
 *   - title_level-> level word of the title (lib/title-level.mjs); the title text is untouched
 *
 * Stores: data/scan-history.tsv, data/pipeline.md, jds/*.md headers, data/applications.md and
 * applications.db, data/features.json, data/portal-health.tsv, the `company:` line of each report's
 * Machine Summary, and config/profile.yml location.city. Backups (*.bak*, *.bak-*) and report prose
 * are never touched.
 *
 * Usage:
 *   node migrate-records.mjs                 # dry run: counts only
 *   node migrate-records.mjs --apply         # write (back up the data dir first)
 *   node migrate-records.mjs --root <dir> --json
 * Re-running after --apply changes nothing.
 */

import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { getCareerOpsRoot, getProfilePath } from './path-resolver.mjs';
import { validateFlags } from './lib/cli-flags.mjs';
import { SCAN_HISTORY_COLUMNS } from './lib/scan-history-columns.mjs';
import { escapeFormulaCell, unescapeFormulaCell } from './lib/tsv-formula-escape.mjs';
import { normalizeLocation } from './lib/location-normalize.mjs';
import { canonicalCompany, useCompanyAliases } from './lib/company-canon.mjs';
import { deriveTitleLevel } from './lib/title-level.mjs';
import { deriveWorkMode, payCellsForOffer } from './lib/offer-fields.mjs';
import { parseCompText } from './lib/comp-fields.mjs';
import { normalizeCompanyName } from './invite-match.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { renameSyncWithRetry } from './lib/rename-retry.mjs';

const COL = Object.fromEntries(SCAN_HISTORY_COLUMNS.map((n, i) => [n, i]));
const HEADER = SCAN_HISTORY_COLUMNS.join('\t');

/** Distinct-value counters, before and after, per field. */
class Tally {
  constructor() { this.before = {}; this.after = {}; this.changed = {}; }
  see(field, before, after) {
    (this.before[field] ??= new Set()).add(before);
    (this.after[field] ??= new Set()).add(after);
    if (before !== after) this.changed[field] = (this.changed[field] || 0) + 1;
  }
  summary() {
    const out = {};
    for (const f of Object.keys(this.before)) {
      out[f] = { distinctBefore: this.before[f].size, distinctAfter: this.after[f].size, recordsChanged: this.changed[f] || 0 };
    }
    return out;
  }
}

const CAREERS_API = 'employer careers API';
const cell = (n) => (n == null ? '' : String(Math.round(n * 100) / 100));

/**
 * The posted figures for a stored pay row. Older runs multiplied a small
 * figure by HOURS_PER_YEAR and guessed a period; the figures as given survive
 * in pay_raw ("22-33 USD" from a careers API, the posting's text otherwise).
 *
 * A lone careers-API figure goes back on the side the row already filled
 * (`maxOnly`), since pay_raw does not say which side it was.
 *
 * @returns {{min:string,max:string,period:string}|null} null when pay_raw gives nothing to restore from
 */
export function postedFromRaw(paySource, payRaw, period, { maxOnly = false } = {}) {
  if (!payRaw) return null;
  if (paySource === CAREERS_API) {
    const m = /^(\d+(?:\.\d+)?)(?:-(\d+(?:\.\d+)?))?(?: [A-Z]{3})?$/.exec(payRaw.trim());
    if (!m) return null;
    // A careers-API figure states no period: a stored one was inferred.
    if (m[2] == null) return maxOnly ? { min: '', max: m[1], period: '' } : { min: m[1], max: '', period: '' };
    return { min: m[1], max: m[2], period: '' };
  }
  const p = parseCompText(payRaw);
  if (!p || (p.min == null && p.max == null)) return null;
  return { min: cell(p.min), max: cell(p.max), period: p.period == null ? '' : period };
}

/** Restore one row's salary cells and period from pay_raw; true when anything changed. */
function restorePosted(get, set, fields) {
  const maxOnly = !get(fields.min) && Boolean(get(fields.max));
  const posted = postedFromRaw(get(fields.source), get(fields.raw), get(fields.period), { maxOnly });
  if (!posted) return false;
  const before = [get(fields.min), get(fields.max), get(fields.period)].join('|');
  set(fields.min, posted.min);
  set(fields.max, posted.max);
  set(fields.period, posted.period);
  if (fields.mid) set(fields.mid, posted.min && posted.max ? cell((Number(posted.min) + Number(posted.max)) / 2) : '');
  return before !== [posted.min, posted.max, posted.period].join('|');
}

/** @returns {{text:string, rows:number, tally:Tally, salaryRestored:number}} */
export function migrateScanHistoryText(raw, tally = new Tally(), readJd = null) {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const endsWithNewline = lines[lines.length - 1] === '';
  if (endsWithNewline) lines.pop();
  if (!lines.length || lines[0].split('\t')[0] !== 'url') return { text: raw, rows: 0, tally, salaryRestored: 0, refused: 'no header' };
  const out = [HEADER];
  let rows = 0; let salaryRestored = 0; let payBackfilled = 0;
  for (const line of lines.slice(1)) {
    if (!line.trim()) { out.push(line); continue; }
    const cells = line.split('\t');
    while (cells.length < SCAN_HISTORY_COLUMNS.length) cells.push('');
    const get = (n) => unescapeFormulaCell(cells[COL[n]]);
    const set = (n, v) => { cells[COL[n]] = escapeFormulaCell(v); };
    const title = get('title');
    const locRaw = get('location');
    const norm = normalizeLocation(locRaw);
    const company = canonicalCompany(get('company'));
    tally.see('location', locRaw, norm.location);
    tally.see('company', get('company'), company);
    set('normalized_location', norm.location);
    if (!get('work_mode')) set('work_mode', deriveWorkMode({ location: locRaw, title }) || norm.workMode);
    set('metro', norm.metro);
    set('company', company);
    set('normalized_company', normalizeCompanyName(company));
    const smin = get('salary_min'); const smax = get('salary_max');
    if ((smin || smax) && !get('pay_source')) {
      set('pay_mid', smin && smax ? cell((Number(smin) + Number(smax)) / 2) : '');
      set('period_original', '');
      set('pay_source', CAREERS_API);
      set('pay_raw', [smin, smax].filter(Boolean).join('-') + (get('salary_currency') ? ` ${get('salary_currency')}` : ''));
      tally.see('pay_source', '', CAREERS_API);
    } else if (restorePosted(get, set, { min: 'salary_min', max: 'salary_max', period: 'period_original', mid: 'pay_mid', source: 'pay_source', raw: 'pay_raw' })) {
      salaryRestored++;
    }
    if (readJd && !get('pay_raw') && !get('salary_min') && !get('salary_max')) {
      const stated = payCellsForOffer({ description: readJd(get('jd_file'), get('url')) ?? '' });
      if (stated.pay_raw) {
        for (const [k, v] of Object.entries(stated)) set(k, v);
        payBackfilled++;
        tally.see('pay_source', '', stated.pay_source);
      }
    }
    const level = deriveTitleLevel(title);
    tally.see('title_level', get('title_level'), level);
    set('title_level', level);
    rows++;
    out.push(cells.join('\t'));
  }
  return { text: out.join('\n') + (endsWithNewline ? '\n' : ''), rows, tally, salaryRestored, payBackfilled };
}

const LABELED = /^(?:posted|note|trust\w*|mode):/i;

export function migratePipelineText(raw, tally = new Tally()) {
  let rows = 0;
  const lines = raw.split('\n').map((line) => {
    if (!/^- \[[ xX]\] https?:\/\//.test(line)) return line;
    const parts = line.split(' | ');
    if (parts.length < 2) return line;
    const company = canonicalCompany(parts[1]);
    tally.see('company', parts[1], company);
    parts[1] = company;
    if (parts.length >= 4 && !LABELED.test(parts[3])) {
      const norm = normalizeLocation(parts[3]);
      tally.see('location', parts[3], norm.location);
      parts[3] = norm.location;
    }
    rows++;
    return parts.join(' | ');
  });
  return { text: lines.join('\n'), rows, tally };
}

const yaml = (v) => (v === '' ? '""' : JSON.stringify(String(v)));

/** Update (or insert after `anchor`) one `key: value` line of a jds front matter. */
function setKey(header, key, value, anchor) {
  const re = new RegExp(`^${key}:.*$`, 'm');
  const line = `${key}: ${yaml(value)}`;
  if (re.test(header)) return header.replace(re, () => line);
  const a = new RegExp(`^${anchor}:.*$`, 'm');
  return a.test(header) ? header.replace(a, (m) => `${m}\n${line}`) : header;
}

export function migrateJdText(raw, tally = new Tally(), readRaw = null) {
  const m = raw.match(/^---\n([\s\S]*?)\n---\n/);
  if (!m) return { text: raw, changed: false };
  let h = m[1];
  const val = (k) => {
    const x = h.match(new RegExp(`^${k}: (.*)$`, 'm'));
    if (!x) return '';
    try { return JSON.parse(x[1]); } catch { return x[1].replace(/^"|"$/g, ''); }
  };
  const locRaw = val('location');
  const norm = normalizeLocation(locRaw);
  const company = canonicalCompany(val('company'));
  tally.see('location', locRaw, norm.location);
  tally.see('company', val('company'), company);
  h = setKey(h, 'company', company, 'url');
  h = setKey(h, 'location', norm.location, 'posted_at');
  h = setKey(h, 'metro', norm.metro, 'location');
  if (!val('remote')) h = setKey(h, 'remote', deriveWorkMode({ location: locRaw, title: val('title') }) || norm.workMode, 'metro');
  h = setKey(h, 'title_level', deriveTitleLevel(val('title')), 'seniority');
  const smin = val('salary_min'); const smax = val('salary_max');
  if ((smin || smax) && !val('pay_source')) {
    h = setKey(h, 'pay_mid', smin && smax ? cell((Number(smin) + Number(smax)) / 2) : '', 'salary_currency');
    h = setKey(h, 'period_original', '', 'pay_mid');
    h = setKey(h, 'pay_source', CAREERS_API, 'period_original');
  } else if (val('pay_source') === CAREERS_API && val('period_original')) {
    // JD headers carry no pay_raw: restore the careers-API figures from the scan-history row.
    const posted = postedFromRaw(CAREERS_API, readRaw ? readRaw(val('url')) : '', '', { maxOnly: !val('salary_min') && Boolean(val('salary_max')) });
    if (posted) {
      h = setKey(h, 'salary_min', posted.min, 'seniority');
      h = setKey(h, 'salary_max', posted.max, 'salary_min');
      h = setKey(h, 'pay_mid', posted.min && posted.max ? cell((Number(posted.min) + Number(posted.max)) / 2) : '', 'salary_currency');
    }
    h = setKey(h, 'period_original', '', 'pay_mid');
  }
  h = h.replace(/^pay_confidence:.*\n?/m, '');
  const text = raw.replace(m[0], `---\n${h}\n---\n`);
  return { text, changed: text !== raw };
}

/** Rewrite the Company column of the markdown tracker. */
export function migrateTrackerMd(raw, tally = new Tally()) {
  const lines = raw.split('\n');
  const head = lines.findIndex((l) => /^\|\s*#\s*\|/.test(l));
  if (head === -1) return { text: raw, rows: 0 };
  const cols = lines[head].split('|').map((c) => c.trim().toLowerCase());
  const ci = cols.indexOf('company');
  if (ci === -1) return { text: raw, rows: 0 };
  let rows = 0;
  for (let i = head + 2; i < lines.length; i++) {
    if (!lines[i].startsWith('|')) continue;
    const cells = lines[i].split('|');
    const old = (cells[ci] || '').trim();
    if (!old) continue;
    const next = canonicalCompany(old);
    tally.see('company', old, next);
    if (next !== old) cells[ci] = ` ${next} `;
    lines[i] = cells.join('|');
    rows++;
  }
  return { text: lines.join('\n'), rows };
}

export function migratePortalHealthText(raw, tally = new Tally()) {
  const lines = raw.split('\n');
  const ci = (lines[0] || '').split('\t').indexOf('company');
  if (ci === -1) return { text: raw, rows: 0 };
  let rows = 0;
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i]) continue;
    const cells = lines[i].split('\t');
    const next = canonicalCompany(cells[ci] || '');
    tally.see('company', cells[ci] || '', next);
    cells[ci] = next;
    lines[i] = cells.join('\t');
    rows++;
  }
  return { text: lines.join('\n'), rows };
}

export function migrateReportText(raw, tally = new Tally()) {
  const m = raw.match(/(##\s*Machine Summary\s*\n+```(?:yaml|yml)?[ \t]*\n)([\s\S]*?)(\n```)/i);
  if (!m) return { text: raw, changed: false };
  let reclassified = 0;
  const body0 = m[2].replace(/^(comp_source:\s*["']?)jd_transparency_law(["']?)/m, (all, k, q) => { reclassified++; return `${k}jd_stated${q}`; });
  tally.see('comp_source', reclassified ? 'jd_transparency_law' : '', reclassified ? 'jd_stated' : '');
  const body = body0.replace(/^(company:\s*)(.*)$/m, (all, k, v) => {
    const unq = v.replace(/^["']|["']$/g, '');
    if (!unq || unq === 'null') return all;
    const next = canonicalCompany(unq);
    tally.see('company', unq, next);
    return next === unq ? all : `${k}${/[:#]|^\s|\s$/.test(next) ? JSON.stringify(next) : next}`;
  });
  const text = raw.replace(m[0], `${m[1]}${body}${m[3]}`);
  return { text, changed: text !== raw };
}

const atomic = (file, text) => {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text);
  renameSyncWithRetry(tmp, file);
};

export async function migrateRoot(root, { apply = false, rebuild = true } = {}) {
  useCompanyAliases(root);
  const report = { root, apply, stores: {} };
  const t = new Tally();
  const doText = (rel, fn) => {
    const file = path.join(root, rel);
    if (!fs.existsSync(file)) return;
    const raw = fs.readFileSync(file, 'utf8');
    const r = fn(raw);
    report.stores[rel] = { rows: r.rows ?? undefined, changed: r.text !== raw, ...(r.salaryRestored !== undefined ? { salaryRestored: r.salaryRestored } : {}), ...(r.payBackfilled !== undefined ? { payBackfilled: r.payBackfilled } : {}) };
    if (apply && r.text !== raw) atomic(file, r.text);
  };

  let jdByUrl = null;
  const readInRoot = (rel) => {
    const f = path.resolve(root, rel);
    if (!f.startsWith(path.resolve(root) + path.sep)) return null;
    try { return fs.readFileSync(f, 'utf8'); } catch { return null; }
  };
  const readJd = (rel, url) => {
    if (rel) return readInRoot(rel);
    if (!jdByUrl) {
      jdByUrl = new Map();
      const dir = path.join(root, 'jds');
      for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
        if (!name.endsWith('.md')) continue;
        const m = (readInRoot(path.join('jds', name)) ?? '').match(/^url:\s*["']?([^"'\n]+?)["']?\s*$/m);
        if (m) jdByUrl.set(m[1], path.join('jds', name));
      }
    }
    return jdByUrl.has(url) ? readInRoot(jdByUrl.get(url)) : null;
  };
  doText('data/scan-history.tsv', (raw) => migrateScanHistoryText(raw, t, readJd));
  doText('data/pipeline.md', (raw) => migratePipelineText(raw, t));
  doText('data/applications.md', (raw) => migrateTrackerMd(raw, t));
  doText('data/portal-health.tsv', (raw) => migratePortalHealthText(raw, t));

  // url -> careers-API pay_raw, for JD headers written before pay_raw existed there.
  let rawByUrl = null;
  const readRaw = (url) => {
    if (!rawByUrl) {
      rawByUrl = new Map();
      const text = readInRoot('data/scan-history.tsv') ?? '';
      for (const line of text.split('\n').slice(1)) {
        const cells = line.split('\t');
        if (unescapeFormulaCell(cells[COL.pay_source] ?? '') !== CAREERS_API) continue;
        const raw = unescapeFormulaCell(cells[COL.pay_raw] ?? '');
        if (raw && !rawByUrl.has(cells[COL.url])) rawByUrl.set(cells[COL.url], raw);
      }
    }
    return rawByUrl.get(url) ?? '';
  };
  const jdsDir = path.join(root, 'jds');
  if (fs.existsSync(jdsDir)) {
    let n = 0; let c = 0;
    for (const f of fs.readdirSync(jdsDir).filter((x) => x.endsWith('.md'))) {
      const file = path.join(jdsDir, f);
      const raw = fs.readFileSync(file, 'utf8');
      const r = migrateJdText(raw, t, readRaw);
      n++;
      if (r.changed) { c++; if (apply) atomic(file, r.text); }
    }
    report.stores['jds/*.md'] = { rows: n, filesChanged: c };
  }

  const repDir = path.join(root, 'reports');
  if (fs.existsSync(repDir)) {
    let n = 0; let c = 0;
    for (const f of fs.readdirSync(repDir).filter((x) => /\.md$/.test(x))) {
      const file = path.join(repDir, f);
      const raw = fs.readFileSync(file, 'utf8');
      const r = migrateReportText(raw, t);
      n++;
      if (r.changed) { c++; if (apply) atomic(file, r.text); }
    }
    report.stores['reports/*.md (Machine Summary company line)'] = { rows: n, filesChanged: c };
  }

  // features.json and applications.db are derived indexes: rebuild them from the migrated
  // reports and tracker with the app's own commands (the same chain the daily refresh runs).
  if (apply && rebuild) {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const env = { ...process.env, CAREER_OPS_DATA_DIR: root };
    const steps = [['build-features.mjs'], ['rescore.mjs', '--summary'], ['shortlist.mjs', '--summary'], ['tracker.mjs', 'sync']];
    report.stores['derived indexes (features.json, applications.db)'] = steps.map(([script, ...args]) => {
      const r = spawnSync(process.execPath, [path.join(here, script), ...args], { env, encoding: 'utf8' });
      return { script, exit: r.status };
    });
  }

  const profFile = getProfilePath(root);
  if (fs.existsSync(profFile)) {
    const raw = fs.readFileSync(profFile, 'utf8');
    const text = raw.replace(/^(location:\s*\n(?:[ \t]+.*\n)*?[ \t]+city:\s*)(["']?)([^"'\n#]+?)\2(\s*(?:#.*)?)$/m, (all, pre, q, city, post) => {
      const norm = normalizeLocation(city);
      const next = norm.location || city;
      t.see('profile.location.city', city, next);
      return next === city ? all : `${pre}${q}${next}${q}${post}`;
    });
    report.stores['config/profile.yml'] = { changed: text !== raw };
    if (apply && text !== raw) atomic(profFile, text);
  }

  report.fields = t.summary();
  return report;
}

if (isMainModule(import.meta.url)) {
  const argv = process.argv.slice(2);
  validateFlags(argv, ['--root', '--apply', '--json', '--no-rebuild', '--help', '-h'], `Usage: node migrate-records.mjs [options]

Standardize stored records (location, metro, company, salary, title level). Dry run by default.

Options:
  --apply        Write the migration (back up the data dir first)
  --root <dir>   Data root to migrate (default: the resolved career-ops root)
  --no-rebuild   Skip rebuilding features.json and applications.db after --apply
  --json         Print a machine-readable summary
  --help, -h     Show help without reading or modifying records
`, { valueFlags: ['--root'] });
  const rootArg = argv.indexOf('--root') >= 0 ? argv[argv.indexOf('--root') + 1] : null;
  const root = rootArg ? path.resolve(rootArg) : getCareerOpsRoot();
  const apply = argv.includes('--apply');
  const result = await migrateRoot(root, { apply, rebuild: !argv.includes('--no-rebuild') });
  if (argv.includes('--json')) console.log(JSON.stringify(result, null, 2));
  else {
    console.log(`${root}${apply ? '  (applied)' : '  (dry run)'}`);
    for (const [k, v] of Object.entries(result.stores)) console.log(`  ${k}: ${JSON.stringify(v)}`);
    for (const [k, v] of Object.entries(result.fields)) console.log(`  ${k}: distinct ${v.distinctBefore} -> ${v.distinctAfter}, ${v.recordsChanged} records changed`);
  }
}
