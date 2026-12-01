#!/usr/bin/env node
// build-features.mjs — deterministic feature extractor for the LLM-free re-scoring engine.
//
// Reads every reports/*.md, parses the ```yaml block under "## Machine Summary",
// and emits one neutral feature row per report to data/features.json.
// No network, no LLM. reports/ is treated as READ-ONLY (a background LLM batch
// may be rewriting files while this runs, so reads are snapshot + tolerant).
//
// Usage:
//   node build-features.mjs            # write data/features.json, print a count
//   node build-features.mjs --summary  # also print a small table (no write unless combined)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getCareerOpsRoot } from './path-resolver.mjs';
import { loadYaml } from './lib/yaml-document.mjs';
import { canonicalCompany } from './lib/company-canon.mjs';
import { normalizeUrl } from './url-key.mjs';
import { payRecord, NO_PAY } from './lib/pay-record.mjs';
import { localToday } from './lib/local-today.mjs';
import { parseScanHistoryLine } from './lib/scan-history-columns.mjs';
import { deriveTitleLevel } from './lib/title-level.mjs';
import { loadAppliedRows, recentlyApplied } from './lib/recently-applied.mjs';
import { COMP_FIELDS, normalizeCompFields, normalizeSalary, readProfileTarget } from './lib/comp-fields.mjs';
import { homePlace, localizeComp, readHomeLocation } from './lib/pay-bands.mjs';


const __dirname = path.dirname(fileURLToPath(import.meta.url));
// reports/ and data/features.json are USER layer: resolve at the DATA root
// (== code root when CAREER_OPS_DATA_DIR is unset, so unchanged single-user).
const DATA_ROOT = getCareerOpsRoot();
const REPORTS_DIR = path.join(DATA_ROOT, 'reports');
const OUT_PATH = path.join(DATA_ROOT, 'data', 'features.json');
// The profile currency every salary_* figure is normalised into.
const PROFILE = readProfileTarget(DATA_ROOT);
// Per-location pay bands resolve to the band for this location.
const HOME = homePlace(readHomeLocation(DATA_ROOT));
const APPLIED_ROWS = loadAppliedRows(DATA_ROOT);

// ---------------------------------------------------------------------------
// Machine Summary extraction
// ---------------------------------------------------------------------------

// Pull the yaml fenced block that sits under the "## Machine Summary" heading.
function extractMachineSummary(md) {
  const idx = md.indexOf('## Machine Summary');
  if (idx === -1) return null;
  const after = md.slice(idx);
  // First ```yaml ... ``` fence after the heading.
  const m = after.match(/```ya?ml\s*\n([\s\S]*?)\n```/);
  if (!m) return null;
  try {
    const obj = loadYaml(m[1]);
    return obj && typeof obj === 'object' ? obj : null;
  } catch {
    return null;
  }
}

function extractUrl(md) {
  const m = md.match(/^\*\*URL:\*\*\s*(\S+)/m);
  return m ? m[1].trim() : null;
}

// ---------------------------------------------------------------------------
// Comp parsing
// ---------------------------------------------------------------------------

// Parse advertised_comp into {low, high, mid}. Handles $, commas, K notation,
// multiple dash glyphs, "to"/"and", decimals, "USD"/"per year"/"base", and
// multi-state / multi-band strings (take the widest low and high seen).
// "/month" or "per month" values are annualised (x12).
function parseComp(raw) {
  if (!raw || typeof raw !== 'string') return { low: null, high: null, mid: null };
  const text = raw.replace(/[–—]/g, '-'); // en/em dash -> hyphen
  const monthly = /\/\s*mo(nth)?\b|per month/i.test(text);

  // Match numbers, optionally with K/k suffix. Captures 33,770 | 112000.00 | 123K | 2,000
  const numRe = /\$?\s*([0-9][0-9,]*(?:\.[0-9]+)?)\s*([Kk])?/g;
  const values = [];
  let m;
  while ((m = numRe.exec(text)) !== null) {
    let n = parseFloat(m[1].replace(/,/g, ''));
    if (Number.isNaN(n)) continue;
    if (m[2]) n *= 1000;               // K suffix
    else if (n < 1000 && /[Kk]/.test(text)) {
      // bare small number in a K-context (e.g. "$123K – $228K" second token already handled)
    }
    if (monthly) n *= 12;
    // Ignore obviously non-salary small integers (percentages, "20022", state counts)
    if (n < 1000) continue;
    values.push(n);
  }
  if (values.length === 0) return { low: null, high: null, mid: null };
  const low = Math.min(...values);
  const high = Math.max(...values);
  const mid = Math.round((low + high) / 2);
  return { low, high, mid };
}

// ---------------------------------------------------------------------------
// Categorical derivations
// ---------------------------------------------------------------------------

const CANADIAN_RE = /\bCIBC\b|\bRBC\b|Royal Bank of Canada|\bBMO\b|Bank of Montreal|\bTD\b|Toronto[- ]Dominion|Scotiabank|\bBNS\b|Bank of Nova Scotia|National Bank of Canada|Manulife|Sun Life|Canadian Imperial/i;

let historyPlaces = null;
// url-key -> {location, metro} from data/scan-history.tsv, read once.
function placeFor(url) {
  if (!historyPlaces) {
    historyPlaces = new Map();
    try {
      for (const line of fs.readFileSync(path.join(DATA_ROOT, 'data', 'scan-history.tsv'), 'utf8').split('\n').slice(1)) {
        if (!line) continue;
        const r = parseScanHistoryLine(line);
        if (!r.location) continue;
        let k; try { k = normalizeUrl(r.url); } catch { k = r.url; }
        if (!historyPlaces.has(k)) historyPlaces.set(k, { location: r.location, metro: r.metro });
      }
    } catch { /* no scan history */ }
  }
  let k; try { k = normalizeUrl(url || ''); } catch { k = url; }
  return historyPlaces.get(k) || { location: '', metro: '' };
}

function isCanadian(company = '') {
  return CANADIAN_RE.test(company);
}

// company_type: one of bank | credit_union | fintech | crypto | enterprise |
// consulting | vendor | other. Ordered checks: most-specific first.
function companyType(company = '', archetype = '') {
  const c = company || '';
  if (/coinbase|crypto|blockchain|\bweb3\b|digital asset exchange/i.test(c)) return 'crypto';
  if (/credit union|\bCU\b/i.test(c)) return 'credit_union';
  if (/\bramp\b|stripe|\bblock\b|affirm|\bsofi\b|circle|airwallex|remitly|socure|upstart|chime|m1 finance|\baddi\b|gofundme|brex|plaid|marqeta|\bdave\b|varo|nubank|revolut|wise\b/i.test(c)) return 'fintech';
  if (/crowe|\bRSM\b|guidehouse|deloitte|huron|accenture|\bPwC\b|\bKPMG\b|\bEY\b|mckinsey|\bbain\b|\bBCG\b|protiviti|amentum|booz allen/i.test(c)) return 'consulting';
  if (/bankers association/i.test(c)) return 'other';
  if (/\bFIS\b|fiserv|actimize|\bNICE\b|\bSAS\b|oracle|verafin|nasdaq|epiq|equifax|experian|transunion|lexisnexis|thomson reuters|\bNCR\b|jack henry|temenos/i.test(c)) return 'vendor';
  // rule 10: US bulge-bracket = the butt-in-seat grind culture AJ is avoiding; dock, don't boost like a stable regional bank.
  if (/morgan stanley|goldman|jpmorgan|jp morgan|\bciti\b|citigroup|wells fargo|bank of america|\bBofA\b|merrill/i.test(c)) return 'us_bulge_bracket';
  if (/\bbank\b|bancorp|bancshares|financial group|\btrust\b|capital one|raymond james|wintrust|northern trust|pathward|associated bank|southstate|\bBMO\b|\bCIBC\b|\bRBC\b|scotiabank|national bank|\bTD\b|\bPNC\b|\bUSAA\b|synchrony|discover financial|american express|\bamex\b/i.test(c)) return 'bank';
  if (/disney|\bMGM\b|genuine parts|\bNAPA\b|analog devices|\bbp\b|roblox|neurocrine|exelixis|reinsurance|\bRGA\b|\bvisa\b|mastercard|poshmark|brown & brown|inizio|equinix|paypal/i.test(c)) return 'enterprise';
  return 'other';
}

// ic_vs_mgmt: ic | management | mixed | unknown.
const IC_TITLE_RE = /\b(Staff|Principal|Lead|Architect|Engineer|Strategist|Analyst|Scientist|Consultant|Specialist|Investigator|Advisor)\b/i;
const MGMT_TITLE_RE = /\b(Manager|Director|Head of|Head,|Head\b|VP\b|Vice President|Chief|Officer)\b/i;
const MGMT_SIGNAL_RE = /people[- ]manag|direct report|manage a team|managing a team|manage the team|lead(?:s|ing)? (?:a|the) team|headcount|hiring and (?:firing|performance)|performance review|team of \d|people leader|manage(?:s|d)? (?:analyst|investigator|staff|associates)|line manage|supervis/i;

function icVsMgmt(role = '', hardStops = [], softGaps = [], riskSummary = {}) {
  const title = role || '';
  const blob = [
    ...(Array.isArray(hardStops) ? hardStops : []),
    ...(Array.isArray(softGaps) ? softGaps : []),
    ...Object.values(riskSummary || {}),
  ].join(' \n ');
  const hasIc = IC_TITLE_RE.test(title);
  const hasMgmt = MGMT_TITLE_RE.test(title);
  const mgmtSignal = MGMT_SIGNAL_RE.test(blob) || MGMT_SIGNAL_RE.test(title);

  if (hasMgmt && mgmtSignal) return 'management';
  if (hasMgmt && hasIc) return 'mixed';
  if (hasIc && !hasMgmt) return 'ic';
  if (hasMgmt && !mgmtSignal) return 'mixed'; // mgmt title but no people-mgmt evidence -> hands-on ambiguous
  return 'unknown';
}

// ---------------------------------------------------------------------------
// Row builder
// ---------------------------------------------------------------------------

function buildRow(file, md) {
  const ms = extractMachineSummary(md);
  if (!ms) return { skipped: true, file };

  const numMatch = path.basename(file).match(/^(\d+)/);
  const report_num = numMatch ? parseInt(numMatch[1], 10) : null;

  const company = ms.company ? canonicalCompany(ms.company) : null;
  const role = ms.role ?? null;
  const stated = normalizeCompFields(ms);
  const local = localizeComp(stated, typeof ms.advertised_comp === 'string' ? ms.advertised_comp : '', HOME);
  const structured = local ? local.fields : stated;
  const compFields = Object.fromEntries(COMP_FIELDS.map((k) => [k, structured ? structured[k] : null]));
  const salary = normalizeSalary(structured, {
    currency: PROFILE.currency,
    fxRates: PROFILE.fxRates,
    text: typeof ms.advertised_comp === 'string' ? ms.advertised_comp : '',
  });
  // comp_low/high/mid feed rescore.mjs and shortlist.mjs. The normalised range
  // (annual, profile currency, base where the split is known) wins; a comp_*
  // block that says `none` means no figure; the raw advertised_comp parse is
  // the fallback only for reports scored before comp_* existed.
  const comp = salary
    ? { low: salary.min, high: salary.max, mid: salary.mid }
    : structured
      ? { low: null, high: null, mid: null }
      : parseComp(ms.advertised_comp);
  const pay = (structured && payRecord(structured, { text: typeof ms.advertised_comp === 'string' ? ms.advertised_comp : '', derivedOn: localToday() })) || NO_PAY;
  const archetype = ms.archetype ?? null;
  const url = extractUrl(md);
  const place = placeFor(url);

  return {
    report_num,
    file: path.basename(file),
    company,
    role,
    title_level: role ? deriveTitleLevel(role) : '',
    location: place.location,
    metro: place.metro,
    ...pay,
    url,
    // raw carried fields
    existing_score: typeof ms.score === 'number' ? ms.score : (ms.score != null ? parseFloat(ms.score) : null),
    legitimacy_tier: ms.legitimacy_tier ?? null,
    archetype,
    final_decision: ms.final_decision ?? null,
    hard_stops: Array.isArray(ms.hard_stops) ? ms.hard_stops : [],
    soft_gaps: Array.isArray(ms.soft_gaps) ? ms.soft_gaps : [],
    top_strengths: Array.isArray(ms.top_strengths) ? ms.top_strengths : [],
    advertised_comp: ms.advertised_comp ?? null,
    work_auth: ms.work_auth ?? null,
    discard_reasons: Array.isArray(ms.discard_reasons) ? ms.discard_reasons : [],
    reports_to: ms.reports_to ?? null,
    company_confidential: ms.company_confidential ?? null,
    via: ms.via ?? null,
    risk_summary: ms.risk_summary && typeof ms.risk_summary === 'object' ? ms.risk_summary : {},
    // structured pay range from the Machine Summary (null until scored or backfilled)
    ...compFields,
    // derived neutral features
    salary_min: salary ? salary.min : null,
    salary_max: salary ? salary.max : null,
    salary_mid: salary ? salary.mid : null,
    salary_currency: salary ? salary.currency : null,
    salary_basis: salary ? salary.basis : null,
    salary_confidence: salary ? salary.confidence : null,
    salary_posted: salary ? salary.posted : false,
    salary_label: salary ? salary.label : null,
    salary_cited: salary ? salary.cited : null,
    salary_flags: salary ? salary.flags : [],
    pay_location: local ? local.label : null,
    comp_low: comp.low,
    comp_high: comp.high,
    comp_mid: comp.mid,
    company_type: companyType(company || '', archetype || ''),
    is_canadian: isCanadian(company || ''),
    ic_vs_mgmt: icVsMgmt(role || '', ms.hard_stops, ms.soft_gaps, ms.risk_summary),
    // Advisory only: applied to this company in the last 90 days. Never skips or re-scores.
    recently_applied: recentlyApplied(company, APPLIED_ROWS),
  };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function loadRows() {
  let files;
  try {
    files = fs.readdirSync(REPORTS_DIR).filter((f) => f.endsWith('.md'));
  } catch (e) {
    console.error(`Cannot read reports dir ${REPORTS_DIR}: ${e.message}`);
    process.exit(1);
  }
  files.sort();
  const rows = [];
  const skipped = [];
  for (const f of files) {
    const full = path.join(REPORTS_DIR, f);
    let md;
    try {
      md = fs.readFileSync(full, 'utf8'); // snapshot read; tolerate concurrent writes
    } catch (e) {
      console.warn(`WARN: could not read ${f} (${e.message}); skipping`);
      skipped.push(f);
      continue;
    }
    const row = buildRow(full, md);
    if (row.skipped) {
      skipped.push(f);
      continue;
    }
    rows.push(row);
  }
  return { rows, skipped };
}

function printSummary(rows) {
  const head = ['#', 'company', 'type', 'CA', 'ic/mgmt', 'comp_mid', 'score'];
  const lines = rows.map((r) => [
    String(r.report_num ?? '?').padStart(3),
    String(r.company ?? '?').slice(0, 26).padEnd(26),
    String(r.company_type).padEnd(12),
    r.is_canadian ? 'Y' : ' ',
    String(r.ic_vs_mgmt).padEnd(10),
    r.comp_mid != null ? String(r.comp_mid).padStart(8) : '       ?',
    r.existing_score != null ? r.existing_score.toFixed(1) : ' - ',
  ].join('  '));
  console.log(head.join('  '));
  console.log(lines.join('\n'));
}

function main() {
  const args = process.argv.slice(2);
  const summary = args.includes('--summary');
  const { rows, skipped } = loadRows();

  if (summary) {
    printSummary(rows);
    console.log('');
  }
  for (const f of skipped) console.warn(`skipped (no Machine Summary): ${f}`);

  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, JSON.stringify(rows, null, 2) + '\n');
  console.log(`Wrote ${rows.length} feature rows to ${OUT_PATH} (${skipped.length} skipped).`);
}

main();
