/**
 * pay-bands.mjs — per-location pay bands in a posting's pay text.
 *
 * Many US postings list one range per city, state or zone ("Riverwoods, IL:
 * $182,500 - $208,300; New York, NY: $219,000 - $249,900"). The lowest
 * minimum to the highest maximum across all of them is no location's pay, so
 * the range shown is the band for the user's own location:
 *
 *   exact city -> metro -> state -> an "all other" / national / remote tier
 *   -> the full span of every band, labelled "varies by location".
 *
 * Text with fewer than two bands, or bands with no location label (per-level
 * bands), is not touched: callers keep the comp_* fields as they are.
 * Deterministic, no LLM. US places only (states, metros, cities).
 */

import { readFileSync } from 'node:fs';
import { loadYaml } from './yaml-document.mjs';
import { getProfilePath } from '../path-resolver.mjs';
import { RANGE_SRC, isPosted, parseCompText } from './comp-fields.mjs';
import { USPS_STATES, normalizeLocation } from './location-normalize.mjs';
import { metroOfLocation } from './offer-fields.mjs';

export const VARIES_LABEL = 'varies by location';

const RANGE_RE = new RegExp(RANGE_SRC, 'g');
const MONEY_START_RE = /(?:[A-Z]{1,2})?\$|€|£|\d/;
const OTHER_RE = /\ball other\b|\ball (?:u\.?s\.?\s*)?(?:locations|states)\b|\bother (?:u\.?s\.?\s*)?(?:locations?|states|metros|markets|areas|cities|regions)\b|\bothers\b|\brest of\b|\bnational(?:ly|wide)?\b|\bremote\b|\banywhere\b/i;
// "Remote (California)" is limited to the place it names; "Springfield, IL and others" is not.
const LIMITED_RE = /\bremote\b|\banywhere\b/gi;
const EXCEPT_RE = /\b(?:except(?:ing)?(?: for)?|exclud(?:ing|es)|outside(?: of)?|other than|not including)\b/i;
const ZONE_RE = /\b(?:(?:geo(?:graphic)?|location|pay|market)\s+)?(?:zone|tier)\s*[A-Z0-9]{1,3}\b/i;
const NOISE_RE = /\b(?:northern|southern|eastern|western|upstate|downstate|residents?|based|located|candidates?|hired|usa|u\.s\.a?\.?|base|pay|salary|compensation|range|in [A-Z]{3} per (?:year|hour) is|per (?:year|hour)|greater)\b/gi;
// Upper-case IN and OR are Indiana and Oregon.
const WORD_RE = /\b(?:[Ff]or|[Ii]n|[Ii]s|[Tt]he)\b/g;
// Cities that share a name with a state.
const CITY_LIKE_STATE = { 'new york': 'NY', washington: 'DC' };

const US_STATES = Object.fromEntries([...USPS_STATES, ['district of columbia', 'dc']].map(([name, code]) => [code.toUpperCase(), name]));
const STATE_BY_NAME = new Map(Object.entries(US_STATES).map(([code, name]) => [name.toLowerCase(), code]));

const fold = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[.']/g, '').replace(/\s+/g, ' ').trim();

function stateCode(s) {
  const t = String(s).trim();
  if (/^[A-Z]{2}$/.test(t) && US_STATES[t]) return t;
  return STATE_BY_NAME.get(t.toLowerCase()) ?? null;
}

// Short names a band label uses for a metro's principal city.
const PLACE_ALIAS = new Map([
  ['nyc', 'New York, NY'], ['new york city', 'New York, NY'], ['manhattan', 'New York, NY'],
  ['sf', 'San Francisco, CA'], ['bay area', 'San Francisco, CA'], ['san francisco bay area', 'San Francisco, CA'],
  ['chicagoland', 'Chicago, IL'],
]);

/** One place fragment -> {city?, state, metro?}, or null when it is not a US place. */
function placeOf(fragment) {
  const code = stateCode(fragment);
  if (code) return { state: code };
  const { location } = normalizeLocation(PLACE_ALIAS.get(fragment.trim().toLowerCase()) ?? fragment);
  const first = String(location || '').split('; ')[0];
  const cityState = /^(.+), ([A-Z]{2})$/.exec(first);
  if (cityState && US_STATES[cityState[2]]) {
    return { city: cityState[1], state: cityState[2], metro: metroOfLocation(first) || null };
  }
  const stateOnly = /^(.+), United States$/.exec(first);
  if (stateOnly && STATE_BY_NAME.has(stateOnly[1].toLowerCase())) return { state: STATE_BY_NAME.get(stateOnly[1].toLowerCase()) };
  // A bare metro city ("Santa Monica"): accept it only when one state has it.
  const hits = Object.keys(US_STATES).map((st) => [st, metroOfLocation(`${fragment}, ${st}`)]).filter(([, m]) => m);
  if (hits.length === 1) return { city: fragment, state: hits[0][0], metro: hits[0][1] };
  return null;
}

/** US places named in a label: "Richmond, VA and Riverwoods, IL", "CA, WA, NY", "SF/Bay Area, NYC". */
function placesIn(label) {
  const parts = label.replace(/\bD\.\s?C\.?/g, 'DC').replace(NOISE_RE, ' ').replace(WORD_RE, ' ')
    .split(/\s*(?:;|\/|&|\b(?:[Aa]nd|AND|[Oo]r)\b|,|\(|\))\s*/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  // "Chicago", "IL" -> "Chicago, IL"; "CA", "WA" stay two states.
  const frags = [];
  for (const p of parts) {
    const prev = frags[frags.length - 1];
    const cityOf = prev && CITY_LIKE_STATE[prev.toLowerCase()];
    if (prev && /^[A-Z]{2}$/.test(p) && US_STATES[p] && (!stateCode(prev) || cityOf === p)) frags[frags.length - 1] = `${prev}, ${p}`;
    else frags.push(p);
  }
  const out = [];
  for (const f of frags) {
    if (!/[A-Za-z]/.test(f)) continue;
    const place = placeOf(f);
    if (place) out.push(place);
  }
  return out;
}

function classify(label) {
  const text = String(label || '').trim();
  if (!text) return null;
  const zone = ZONE_RE.exec(text)?.[0] ?? null;
  const cut = EXCEPT_RE.exec(text);
  const named = cut ? text.slice(0, cut.index) : text;
  const excluded = cut ? placesIn(text.slice(cut.index + cut[0].length)) : [];
  const places = placesIn(named.replace(ZONE_RE, ' ').replace(OTHER_RE, ' '));
  const other = OTHER_RE.test(text) || excluded.length > 0;
  const limited = places.length > 0 && !OTHER_RE.test(named.replace(LIMITED_RE, ' '));
  if (!zone && !other && places.length === 0) return null;
  return { zone, other: other && !limited, places, excluded };
}

function cleanLabel(s) {
  return s.replace(/\s+/g, ' ').replace(/^[\s:;,/|\-–—)]+|[\s:;,/|\-–—(]+$/g, '').trim();
}

// Text before a range, back to the previous band or separator.
function labelBefore(seg) {
  let cut = -1;
  for (const sep of [';', '\n', '|']) cut = Math.max(cut, seg.lastIndexOf(sep));
  // An open "(" ("annually (IL $149,100 ...") starts this label; a closed one is part of it.
  const open = seg.lastIndexOf('(');
  if (open > cut && !seg.includes(')', open)) cut = open;
  for (const m of seg.matchAll(/\.\s+(?=[A-Z])/g)) {
    // "Sr. Mgr" and "U.S. states" are not sentence ends.
    if (!/\b(?:[A-Z][a-z]{0,2}|[A-Z]\.[A-Z])$/.test(seg.slice(0, m.index))) cut = Math.max(cut, m.index);
  }
  let label = cleanLabel(seg.slice(cut + 1));
  label = label.replace(/\b(?:(?:usa?|u\.s\.?)\s+)?(?:base\s+)?(?:pay|salary)\s+range\b/gi, ' ')
    .replace(/\bin [A-Z]{3} per (?:year|hour) is\b/g, ' ');
  const colon = label.lastIndexOf(':');
  if (colon !== -1) label = label.slice(colon + 1);
  label = cleanLabel(label.replace(/\bper (?:year|annum|hour)\b/gi, ' '))
    .replace(/^(?:[Ff]or|[Ii]n)\s+/, '').replace(/\s+(?:is|are)$/i, '');
  const wrapped = /^\(([^()]*)\)$/.exec(label);
  return cleanLabel(wrapped ? wrapped[1] : label);
}

// "(Chicago and others)" right after a range. A parenthesis that runs into an
// amount ("(IL $149,100 - ...") labels that amount, not this range.
function labelAfter(text, end) {
  const m = /^[^\d$€£;()\n]{0,25}?\(/.exec(text.slice(end));
  if (!m) {
    // "$72,700 to $118,100 national; ...": a short bare label up to the band's end.
    const bare = /^([^\d$€£;:()\n.]{1,40})(?=;|\.\s|\.?$)/.exec(text.slice(end));
    return bare ? { label: cleanLabel(bare[1]), consumedTo: end + bare[0].length } : null;
  }
  const start = end + m[0].length;
  const rest = text.slice(start);
  const stop = /[;)]/.exec(rest);
  const money = MONEY_START_RE.exec(rest);
  if (!stop || (money && money.index < stop.index)) return null;
  return { label: cleanLabel(rest.slice(0, stop.index)), consumedTo: start + stop.index + (rest[stop.index] === ')' ? 1 : 0) };
}

/**
 * Every pay range in the text with the location label attached to it.
 *
 * @param {string|null|undefined} text advertised_comp or the JD's pay section
 * @returns {{label:string|null, min:number|null, max:number|null, period:string, currency:string|null, places:object[], excluded:object[], zone:string|null, other:boolean}[]}
 */
export function parsePayBands(text) {
  if (!text || typeof text !== 'string') return [];
  const src = text.replace(/[‒-―−]/g, '-').replace(/[  ]/g, ' ');
  const bands = [];
  let from = 0;
  for (const m of src.matchAll(RANGE_RE)) {
    const end = m.index + m[0].length;
    const tail = src.slice(end, end + 30).split(/[\d(;]/)[0];
    const parsed = parseCompText(m[0] + tail);
    if (!parsed || parsed.single) continue;
    const before = labelBefore(src.slice(from, m.index));
    const after = labelAfter(src, end);
    from = after ? after.consumedTo : end;
    const parts = [before, after?.label].filter(Boolean).map((l) => ({ l, c: classify(l) })).filter((p) => p.c);
    bands.push({
      label: parts.length === 2 ? `${parts[0].l} (${parts[1].l})` : (parts[0]?.l ?? null),
      min: parsed.min,
      max: parsed.max,
      period: parsed.period,
      currency: parsed.currency,
      places: parts.flatMap((p) => p.c.places),
      excluded: parts.flatMap((p) => p.c.excluded),
      zone: parts.find((p) => p.c.zone)?.c.zone ?? null,
      other: parts.some((p) => p.c.other),
    });
  }
  return bands;
}

/** True when the text has two or more bands and at least one names a location, zone, or "other" tier. */
export function locationBanded(bands) {
  return Array.isArray(bands) && bands.length >= 2 && bands.some((b) => b.places.length || b.zone || b.other);
}

/** Home location string ("Chicago, IL") -> {city, state, metro}, or null. */
export function homePlace(location) {
  if (!location || typeof location !== 'string') return null;
  return placesIn(location)[0] ?? null;
}

const sameCity = (p, h) => p.city && h.city && fold(p.city) === fold(h.city) && p.state === h.state;
const inMetro = (p, h) => p.metro && h.metro && p.metro.split('; ').includes(h.metro);

/**
 * The band to show for a home location. Null when the text has fewer than two
 * bands or none carries a location label (nothing to choose).
 *
 * @returns {null|{min:number|null, max:number|null, period:string, currency:string|null, label:string, matchedBy:'city'|'metro'|'state'|'other'|'varies', bands:object[]}}
 */
export function pickPayBand(bands, home) {
  if (!Array.isArray(bands) || bands.length < 2) return null;
  if (!bands.some((b) => b.places.length || b.zone || b.other)) return null;
  const h = home && typeof home === 'object' ? home : null;
  const unlabelled = (b) => !b.places.length && !b.zone && !b.other;
  const open = (b) => b.other && !(h && b.excluded.some((p) => (p.city ? sameCity(p, h) : p.state === h.state)));
  const steps = [
    ['city', (b) => h && b.places.some((p) => sameCity(p, h))],
    ['metro', (b) => h && b.places.some((p) => inMetro(p, h))],
    ['state', (b) => h && b.places.some((p) => !p.city && p.state === h.state)],
    ['state', (b) => h && b.places.some((p) => p.state === h.state)],
    ['other', (b) => open(b) && !b.places.length],
    ['other', (b) => open(b) || unlabelled(b)],
  ];
  for (const [matchedBy, test] of steps) {
    const hit = bands.find(test);
    if (hit) return { min: hit.min, max: hit.max, period: hit.period, currency: hit.currency, label: hit.label ?? 'all other locations', matchedBy, bands };
  }
  const same = bands.filter((b) => b.period === bands[0].period);
  const los = same.map((b) => b.min).filter((v) => v != null);
  const his = same.map((b) => b.max).filter((v) => v != null);
  return {
    min: los.length ? Math.min(...los) : null,
    max: his.length ? Math.max(...his) : null,
    period: bands[0].period,
    currency: bands[0].currency,
    label: VARIES_LABEL,
    matchedBy: 'varies',
    bands,
  };
}

/**
 * comp_* fields with the range replaced by the home band, for a posted figure
 * whose text lists location bands. Null when nothing changes hands (single
 * range, level bands, or pay not posted): keep the fields as they are.
 */
export function localizeComp(fields, text, home) {
  if (!fields || !isPosted(fields.comp_source)) return null;
  const pick = pickPayBand(parsePayBands(text), home);
  if (!pick) return null;
  return {
    fields: {
      ...fields,
      comp_min: pick.min,
      comp_max: pick.max,
      comp_period: pick.period || fields.comp_period,
      comp_currency: pick.currency || fields.comp_currency,
    },
    label: pick.label,
    matchedBy: pick.matchedBy,
    bands: pick.bands.map((b) => ({ label: b.label, min: b.min, max: b.max, period: b.period, currency: b.currency })),
  };
}

/** The user's home location from config/profile.yml: candidate.location, then location.city. */
export function readHomeLocation(root) {
  try {
    const doc = loadYaml(readFileSync(getProfilePath(root), 'utf-8'));
    const cand = doc?.candidate?.location;
    if (typeof cand === 'string' && cand.trim()) return cand.trim();
    const city = doc?.location?.city;
    return typeof city === 'string' && city.trim() ? city.trim() : null;
  } catch {
    return null;
  }
}
