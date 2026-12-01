/**
 * company-canon.mjs — one canonical display name per employer.
 *
 * Providers and parsers record the same employer under several spellings
 * ("Acme, Inc.", "acme", a Workday slug). canonicalCompany() maps any of them to
 * one name through the user's portals.yml `company_aliases`
 * ({ CanonicalName: [alias, ...] }, an empty list is fine), so counts, dedup keys
 * and the tracker agree on who the employer is.
 *
 * A name no entry knows keeps its text with a trailing parenthetical and trailing
 * legal suffixes (Inc., LLC, N.A., ...) removed only when something is left, so
 * "Acme, Inc. (Widgets)" becomes "Acme" but "Acme Holdings" stays as written.
 *
 * Idempotent: canonicalCompany(canonicalCompany(x)) === canonicalCompany(x).
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadYaml } from './yaml-document.mjs';
import { getCareerOpsRoot } from '../path-resolver.mjs';

const LEGAL_SUFFIX = /[\s,]+(?:inc|incorporated|llc|l\.l\.c|llp|lp|corp|corporation|n\.?a|ltd|limited|plc|co|gmbh|s\.?a)\.?$/i;

const fold = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Spelling-insensitive key: no case, accents, parentheticals, legal suffixes or punctuation. */
export function companyKey(name) {
  let s = fold(name).replace(/\([^)]*\)/g, ' ').replace(/&/g, ' and ').trim();
  for (let i = 0; i < 3; i++) s = s.replace(LEGAL_SUFFIX, '').trim();
  s = s.replace(/^the\s+/, '');
  return s.replace(/[^a-z0-9]+/g, '');
}

/** Spelling key -> canonical name, from a `company_aliases` map. */
export function buildCompanyTable(aliases) {
  const table = new Map();
  if (!aliases || typeof aliases !== 'object' || Array.isArray(aliases)) return table;
  const entries = Object.entries(aliases);
  for (const [name] of entries) table.set(companyKey(name), name);
  for (const [name, list] of entries) {
    for (const alias of Array.isArray(list) ? list : [list]) {
      const key = companyKey(alias ?? '');
      if (key) table.set(key, name);
    }
  }
  return table;
}

let table = null;

/** Read the aliases of one data root. Only a missing portals.yml means "none". */
export function useCompanyAliases(root = getCareerOpsRoot()) {
  let text = '';
  try {
    text = readFileSync(process.env.CAREER_OPS_PORTALS || join(root, 'portals.yml'), 'utf-8');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  table = buildCompanyTable(loadYaml(text)?.company_aliases);
}

function lookup() {
  if (!table) useCompanyAliases();
  return table;
}

/**
 * @param {unknown} name raw employer name
 * @returns {string} canonical employer name ('' for empty input)
 */
export function canonicalCompany(name) {
  if (typeof name !== 'string') return '';
  const text = name.replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const key = companyKey(text);
  const hit = key ? lookup().get(key) : undefined;
  if (hit) return hit;
  let cleaned = text.replace(/\s*\([^)]*\)\s*$/, '').trim();
  for (let i = 0; i < 3; i++) {
    const next = cleaned.replace(LEGAL_SUFFIX, '').trim();
    if (!next) break;
    cleaned = next;
  }
  cleaned = cleaned.replace(/[\s,]+$/, '');
  return cleaned || text;
}
