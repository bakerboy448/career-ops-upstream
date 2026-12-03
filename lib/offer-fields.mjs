/**
 * offer-fields.mjs — richer per-offer fields derived from what a scan already
 * holds, for scan-history.tsv and the JD capture header.
 *
 * Posting date and location come straight off the provider's Job. The rest is
 * derived here, deterministically and without a request: pay range columns,
 * a work-mode flag, and a seniority tier. A field the source does not support
 * stays '' (unrecorded), never a guess.
 */

import { classifyTier } from '../classify-tier.mjs';
import { parseCompText } from './comp-fields.mjs';
import { paySourceOf, periodOriginal } from './pay-record.mjs';
import { normalizeLocation } from './location-normalize.mjs';

export const WORK_MODES = Object.freeze(['remote', 'hybrid', 'onsite']);

const MODE_ALIASES = new Map([
  ['remote', 'remote'], ['fully remote', 'remote'], ['telecommute', 'remote'], ['work from home', 'remote'],
  ['hybrid', 'hybrid'], ['flexible', 'hybrid'],
  ['onsite', 'onsite'], ['on-site', 'onsite'], ['on site', 'onsite'], ['on_site', 'onsite'],
  ['office', 'onsite'], ['in office', 'onsite'], ['in-office', 'onsite'],
]);

// "Not remote", "non-remote", "no remote": a negation before the word.
const REMOTE_NEGATED = /\b(?:non|not|no)[^a-z]*remote/i;
const REMOTE_WORD = /(?<![a-z])remote(?![a-z])/i;
// In a title, "remote" must end the word group ("Analyst (Remote)", "Remote - US",
// "Remote in Texas"); "Remote Sensing Engineer" and "Remote Monitoring Analyst"
// are compounds, not a work arrangement. Same rule as scan.mjs's REMOTE_TITLE_RE.
const REMOTE_TITLE = /(?<![a-z])remote(?=$|\s*[^a-z\s]|\s+in\b)/i;
const HYBRID_WORD = /(?<![a-z])hybrid(?![a-z])/i;
const ONSITE_WORD = /\bon[\s-]?site\b|\bin[\s-]office\b/i;

const DESC_REMOTE = /\b(?:fully|100%)[\s-]remote\b|\bremote[\s-]first\b|\bthis (?:is a )?remote (?:position|role|job)\b/i;
const DESC_HYBRID = /\bhybrid (?:work|schedule|role|position|model|arrangement)\b/i;
const DESC_ONSITE = /\b(?:on[\s-]?site|in[\s-]office) (?:only|required|position|role)\b/i;

/**
 * Work mode of an offer: 'remote', 'hybrid', 'onsite', or '' when nothing says.
 *
 * Order of evidence: a provider-stated `workplaceType`, then the location and
 * title text, then explicit work-arrangement phrases in the description. Hybrid
 * outranks remote because office-anchored roles often carry both words.
 *
 * @param {{workplaceType?: string, location?: string, title?: string, description?: string}} offer
 * @returns {'remote'|'hybrid'|'onsite'|''}
 */
export function deriveWorkMode(offer) {
  if (!offer || typeof offer !== 'object') return '';

  const stated = typeof offer.workplaceType === 'string'
    ? MODE_ALIASES.get(offer.workplaceType.trim().toLowerCase().replace(/\s+/g, ' '))
    : undefined;
  if (stated) return stated;

  const location = typeof offer.location === 'string' ? offer.location : '';
  const title = typeof offer.title === 'string' ? offer.title : '';
  const text = `${location} | ${title}`;
  if (HYBRID_WORD.test(text)) return 'hybrid';
  if ((REMOTE_WORD.test(location) || REMOTE_TITLE.test(title)) && !REMOTE_NEGATED.test(text)) return 'remote';
  if (ONSITE_WORD.test(text)) return 'onsite';

  const description = typeof offer.description === 'string' ? offer.description : '';
  if (description) {
    if (DESC_HYBRID.test(description)) return 'hybrid';
    if (DESC_REMOTE.test(description)) return 'remote';
    if (DESC_ONSITE.test(description)) return 'onsite';
  }
  return '';
}

/**
 * scan-history pay cells for a provider salary (employer careers API): the
 * salaryCells min/max/currency as the provider gave them, plus the first-class
 * pay fields. The provider states no period, so period_original stays ''.
 *
 * @param {{min?: number, max?: number, currency?: string}|undefined|null} salary
 */
export function payCells(salary) {
  const cells = salaryCells(salary);
  const empty = { ...cells, pay_mid: '', period_original: '', pay_type: '', pay_source: '', pay_raw: '' };
  if (!cells.salary_min && !cells.salary_max) return empty;
  const lo = Number(cells.salary_min || 0);
  const hi = Number(cells.salary_max || 0);
  return {
    ...cells,
    pay_mid: lo && hi ? cellNumber((lo + hi) / 2) : '',
    period_original: '',
    pay_type: '',
    pay_source: 'employer careers API',
    pay_raw: [cells.salary_min, cells.salary_max].filter(Boolean).join('-') + (cells.salary_currency ? ` ${cells.salary_currency}` : ''),
  };
}

// A money range the posting itself states: a currency symbol on the first figure
// is required, so "2020-2024" or "5-10 years" never reads as pay.
const STATED_RANGE_RE = /[$£€]\s?\d[\d,]*(?:\.\d+)?\s?[kK]?\s*(?:-|–|—|to)\s*[$£€]?\s?\d[\d,]*(?:\.\d+)?\s?[kK]?(?:\s*(?:\/|per|a|an)\s*(?:hr|hour|year|yr|annum|month|week|day)\b)?/;

/**
 * Pay cells for an offer: the provider's structured salary when it has one,
 * otherwise the range its description states verbatim. Never an estimate; the
 * matched text is kept in pay_raw.
 *
 * @param {{salary?: object, description?: string}|null|undefined} offer
 */
export function payCellsForOffer(offer) {
  const structured = payCells(offer?.salary);
  if (structured.salary_min || structured.salary_max) return structured;
  const description = typeof offer?.description === 'string' ? offer.description : '';
  const raw = description.match(STATED_RANGE_RE)?.[0]?.trim();
  if (!raw) return structured;
  const parsed = parseCompText(raw);
  if (!parsed || !parsed.min || !parsed.max || parsed.max < parsed.min) return structured;
  const cells = salaryCells({ min: parsed.min, max: parsed.max, currency: parsed.currency || undefined });
  if (!cells.salary_min || !cells.salary_max) return structured;
  const lo = Number(cells.salary_min);
  const hi = Number(cells.salary_max);
  return {
    ...cells,
    pay_mid: cellNumber((lo + hi) / 2),
    period_original: periodOriginal(raw, parsed.period),
    pay_type: '',
    pay_source: paySourceOf('jd_stated', description),
    pay_raw: raw,
  };
}

/**
 * Seniority tier from the title: 'intern' | 'entry' | 'mid' | 'senior', or ''
 * for an empty title. classifyTier files every unmarked title under 'mid', so
 * 'mid' means "no level word", not a measured mid-level role.
 *
 * @param {unknown} title
 * @returns {'intern'|'entry'|'mid'|'senior'|''}
 */
export function deriveSeniority(title) {
  if (typeof title !== 'string' || title.trim() === '') return '';
  return classifyTier(title);
}

// A figure as posted, to the cent: "45.50" stays 45.5, never rounded to 46.
function cellNumber(n) {
  return String(Math.round(n * 100) / 100);
}

/**
 * Pay range as three scan-history cells, as given. Bounds must be positive finite numbers
 * (a 0 is missing data, not "$0"); a one-sided range fills only its own bound.
 *
 * @param {{min?: number, max?: number, currency?: string}|undefined|null} salary
 * @returns {{salary_min: string, salary_max: string, salary_currency: string}}
 */
export function salaryCells(salary) {
  const empty = { salary_min: '', salary_max: '', salary_currency: '' };
  if (!salary || typeof salary !== 'object') return empty;
  const num = (n) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? cellNumber(n) : '');
  // Stored as given: a small figure is not read as hourly and multiplied.
  const salary_min = num(salary.min);
  const salary_max = num(salary.max);
  if (!salary_min && !salary_max) return empty;
  const salary_currency = typeof salary.currency === 'string' ? salary.currency.trim().toUpperCase().slice(0, 8) : '';
  return { salary_min, salary_max, salary_currency };
}

/** Metro area of a canonical location string, '' when none is known. */
export function metroOfLocation(location) {
  return typeof location === 'string' && location ? normalizeLocation(location).metro : '';
}

/**
 * Canonical location, work mode and metro of a provider offer, for the scan
 * writers. The mode comes from the offer's own signals first (workplaceType,
 * title, description) via deriveWorkMode, then from the location text.
 */
export function canonicalOfferLocation(offer) {
  const norm = normalizeLocation(typeof offer?.location === 'string' ? offer.location : '');
  return { location: norm.location, workMode: deriveWorkMode(offer || {}) || norm.workMode, metro: norm.metro };
}
