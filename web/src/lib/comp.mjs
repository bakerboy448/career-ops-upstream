// Structured pay (comp_* fields) for the web UI: annualize, format, and
// aggregate for the pipeline table, the report page and /analytics.
//
// Pure JS with no I/O so the pages and `node --test` share one implementation
// (same pattern as funnel-tiles.mjs). The comp_* values come from the tracker
// index (tracker.mjs query --json), never from a model call.

/** Working hours per year used to annualize hourly pay (40 h x 52 weeks). */
export const HOURS_PER_YEAR = 2080;

/**
 * Minimum fit score for "fit yes". Mirrors rescore.mjs WEIGHTS.APPLY_BAR and
 * shortlist.mjs DEFAULT_MIN_FIT (the PURSUE cutoff).
 */
export const FIT_THRESHOLD = 3.5;

/**
 * comp_source values that mean the posting states the pay. Mirrors
 * POSTED_SOURCES in lib/comp-fields.mjs: under pay-transparency laws a posted
 * range is the norm and the primary figure, so both values are one "posted"
 * source everywhere in the UI.
 */
export const POSTED_SOURCES = ["jd_stated", "jd_transparency_law"];
export const isPosted = (source) => POSTED_SOURCES.includes(source);

const POSTED_BADGE = { label: "posted", tone: "good", title: "Posted range (pay-transparency): the employer's own figure" };

/** Short badge label + Badge tone per comp_source. */
export const SOURCE_BADGES = {
  jd_stated: POSTED_BADGE,
  jd_transparency_law: POSTED_BADGE,
};

/** Full label per comp_source. */
export const SOURCE_LABELS = {
  jd_stated: "posted (pay-transparency)",
  jd_transparency_law: "posted (pay-transparency)",
  estimate: "not posted",
  none: "not posted",
};

/** Filter keys used in the ?src= URL param, mapped to the comp_source values they match. */
export const SOURCE_FILTERS = {
  posted: POSTED_SOURCES,
  none: ["none", "estimate"],
};

/** ?src= value -> SOURCE_FILTERS key; the retired "stated"/"law" keys mean posted. */
export function sourceFilterKey(raw) {
  const k = String(raw ?? "").toLowerCase();
  if (k === "stated" || k === "law") return "posted";
  return Object.prototype.hasOwnProperty.call(SOURCE_FILTERS, k) ? k : null;
}

const CURRENCY_PREFIX = { USD: "$", CAD: "C$", AUD: "A$", NZD: "NZ$", EUR: "€", GBP: "£" };

function posNum(v) {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** One pay figure as a yearly amount. Hourly values are x HOURS_PER_YEAR. */
export function annualize(value, period) {
  const n = posNum(value);
  if (n == null) return null;
  return period === "hour" ? n * HOURS_PER_YEAR : n;
}

/**
 * Annualized range for a row carrying comp_* fields, or null when the row has
 * no posted figure. Pay is only what the posting states: a market `estimate`,
 * `none` or a missing comp_source is no pay value.
 *
 * When the tracker index carries the core's normalised salary_* columns
 * (tracker.mjs payForReport -> lib/comp-fields.mjs normalizeSalary: annual,
 * profile currency, base where an OTE split is stated) those win, so every
 * page compares the same numbers the scorer used. Otherwise the raw comp_*
 * figures are annualised here (older index, or a row with no profile).
 *
 * @returns {{min:number,max:number,mid:number,currency:string|null,hourly:boolean,source:string,basis:string|null,confidence:number|null,converted:boolean,normalized:boolean,posted:boolean,flags:string[],cited:string|null,paySource?:string|null,payConfidence?:string|null,periodOriginal?:string|null,location?:string|null,bands?:{label:string|null,min:number|null,max:number|null,period:string,currency:string|null}[]}|null}
 */
export function payRange(row) {
  if (!row || !isPosted(row.comp_source)) return null;
  const sMin = posNum(row.salary_min);
  const sMax = posNum(row.salary_max);
  if (sMin != null || sMax != null) {
    let lo = sMin ?? sMax;
    let hi = sMax ?? sMin;
    if (lo > hi) [lo, hi] = [hi, lo];
    const cur = row.salary_currency || row.comp_currency || null;
    return {
      min: lo,
      max: hi,
      mid: posNum(row.salary_mid) ?? (lo + hi) / 2,
      currency: cur,
      hourly: row.comp_period === "hour",
      source: row.comp_source,
      basis: row.salary_basis || row.comp_type || null,
      confidence: typeof row.salary_confidence === "number" ? row.salary_confidence : null,
      converted: Boolean(row.comp_currency && cur && row.comp_currency !== cur),
      normalized: true,
      posted: isPosted(row.comp_source),
      flags: row.salary_flags ? String(row.salary_flags).split(",").filter(Boolean) : [],
      cited: row.comp_cited || null,
      paySource: row.pay_source || null,
      payConfidence: row.pay_confidence || null,
      periodOriginal: row.period_original || null,
      location: row.pay_location || null,
      bands: payBands(row.pay_bands),
    };
  }
  let min = annualize(row.comp_min, row.comp_period);
  let max = annualize(row.comp_max, row.comp_period);
  if (min == null && max == null) return null;
  if (min == null) min = max;
  if (max == null) max = min;
  if (min > max) [min, max] = [max, min];
  return {
    min,
    max,
    mid: (min + max) / 2,
    currency: row.comp_currency || null,
    hourly: row.comp_period === "hour",
    source: row.comp_source,
    basis: row.comp_type || null,
    confidence: isPosted(row.comp_source) ? 1 : null,
    converted: false,
    normalized: false,
    posted: isPosted(row.comp_source),
    flags: max / min >= 1.5 ? ["wide_range"] : [],
    cited: null,
    paySource: row.pay_source || null,
    payConfidence: row.pay_confidence || null,
    periodOriginal: row.period_original || null,
    location: row.pay_location || null,
    bands: payBands(row.pay_bands),
  };
}

/** Every posted location band from the index's pay_bands JSON; [] when absent or malformed. */
export function payBands(json) {
  if (!json) return [];
  try {
    const list = JSON.parse(json);
    return Array.isArray(list) ? list.filter((b) => b && (posNum(b.min) != null || posNum(b.max) != null)) : [];
  } catch {
    return [];
  }
}

/** "$150K", "$1.2M", "C$95K". Unknown currencies get an ISO-code suffix. */
export function formatMoney(n, currency) {
  if (n == null || !Number.isFinite(n)) return "—";
  const cur = currency || "USD";
  const prefix = CURRENCY_PREFIX[cur] ?? "";
  let body;
  if (n >= 999_500) body = `${trim(n / 1_000_000)}M`;
  else if (n >= 1000) body = `${Math.round(n / 1000)}K`;
  else body = String(Math.round(n));
  return prefix ? `${prefix}${body}` : `${body} ${cur}`;
}

function trim(x) {
  return x.toFixed(x >= 10 ? 0 : 1).replace(/\.0$/, "");
}

/** "$150K-$200K" (or "$150K" when min equals max), or "" for no range. */
export function formatPayRange(range) {
  if (!range) return "";
  const lo = formatMoney(range.min, range.currency);
  const hi = formatMoney(range.max, range.currency);
  return lo === hi ? lo : `${lo}-${hi}`;
}

// ── Profile target / floor ─────────────────────────────────────────

const MONEY_RE = /(?:[A-Z]{0,2}\$|€|£)?\s?\d[\d,]*(?:\.\d+)?\s?[kKmM]?\b/g;

function moneyTokens(text) {
  const out = [];
  for (const m of text.matchAll(MONEY_RE)) {
    const tok = m[0];
    const num = /(\d[\d,]*(?:\.\d+)?)\s?([kKmM])?/.exec(tok);
    if (!num) continue;
    let n = parseFloat(num[1].replace(/,/g, ""));
    const unit = (num[2] || "").toLowerCase();
    if (unit === "k") n *= 1000;
    if (unit === "m") n *= 1_000_000;
    const money = /[$€£]/.test(tok) || Boolean(unit);
    out.push({ n, money, unit, index: m.index, end: m.index + tok.length, bare: !unit && n < 1000 });
  }
  return out;
}

/**
 * Parse a free-text profile amount or range ("$180K-240K total comp",
 * "150000-200000", "$120K"). Returns the first range, else the first money
 * figure, else null. A K on the upper bound applies to a bare lower bound.
 *
 * @returns {{min:number,max:number}|null}
 */
export function parseProfileAmount(text) {
  if (text == null) return null;
  if (typeof text === "number") return text > 0 ? { min: text, max: text } : null;
  if (typeof text !== "string") return null;
  const s = text.replace(/[‒-―−]/g, "-");
  const toks = moneyTokens(s);
  for (let i = 0; i + 1 < toks.length; i++) {
    const a = toks[i];
    const b = toks[i + 1];
    const between = s.slice(a.end, b.index);
    if (!/^\s*(?:-|to)\s*$/i.test(between)) continue;
    let lo = a.n;
    if (a.bare && b.unit === "k") lo *= 1000;
    if (lo >= 1000 && b.n >= lo && (a.money || b.money || (lo >= 10_000 && b.n >= 10_000))) {
      return { min: lo, max: b.n };
    }
  }
  const first = toks.find((t) => (t.money && t.n >= 1000) || t.n >= 10_000);
  return first ? { min: first.n, max: first.n } : null;
}

/**
 * The user's comp target and floor from config/profile.yml `compensation`.
 * Floor is the first figure in `minimum` (the walk-away number); when that is
 * missing or not numeric it falls back to the low end of `target_range`.
 *
 * @returns {{currency:string,targetMin:number|null,targetMax:number|null,floor:number|null,floorFrom:"minimum"|"target_range"|null,targetText:string,minimumText:string}}
 */
export function profileComp(compensation) {
  const c = compensation && typeof compensation === "object" ? compensation : {};
  const targetText = typeof c.target_range === "string" ? c.target_range : c.target_range != null ? String(c.target_range) : "";
  const minimumText = typeof c.minimum === "string" ? c.minimum : c.minimum != null ? String(c.minimum) : "";
  const target = parseProfileAmount(c.target_range);
  const minimum = parseProfileAmount(c.minimum);
  const currency = typeof c.currency === "string" && /^[A-Za-z]{3}$/.test(c.currency.trim()) ? c.currency.trim().toUpperCase() : "USD";
  let floor = null;
  let floorFrom = null;
  if (minimum) {
    floor = minimum.min;
    floorFrom = "minimum";
  } else if (target) {
    floor = target.min;
    floorFrom = "target_range";
  }
  return {
    currency,
    targetMin: target ? target.min : null,
    targetMax: target ? target.max : null,
    floor,
    floorFrom,
    targetText,
    minimumText,
  };
}

// ── Aggregation for /analytics ─────────────────────────────────────

/** Linear-interpolated quantile of a sorted numeric array (q in 0..1). */
export function quantile(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/** {n, q1, median, q3} of the values, or n=0 with nulls. */
export function summarize(values) {
  const s = [...values].sort((a, b) => a - b);
  return { n: s.length, q1: quantile(s, 0.25), median: quantile(s, 0.5), q3: quantile(s, 0.75) };
}

function scoreOf(row) {
  const m = String(row.score ?? "").match(/(\d+(?:\.\d+)?)/);
  return m ? parseFloat(m[1]) : NaN;
}

/**
 * Compensation analytics over tracker rows (each with id/company/role/score
 * and comp_* fields). Only scored rows count. Comparisons against the floor
 * use rows in the profile currency only; other currencies are counted in
 * `otherCurrency` and left out of the stats.
 *
 * @param {object[]} rows
 * @param {ReturnType<typeof profileComp>} profile
 * @param {{fitThreshold?:number, bucketSize?:number}} [opts]
 */
export function compAnalytics(rows, profile, opts = {}) {
  const fitThreshold = opts.fitThreshold ?? FIT_THRESHOLD;
  const bucketSize = opts.bucketSize ?? 25_000;
  const currency = profile?.currency || "USD";
  const floor = profile?.floor ?? null;

  const scored = rows.filter((r) => !Number.isNaN(scoreOf(r)));
  const withPay = [];
  let noPay = 0;
  let otherCurrency = 0;
  for (const r of scored) {
    const range = payRange(r);
    if (!range) {
      noPay++;
      continue;
    }
    if ((range.currency || "USD") !== currency) {
      otherCurrency++;
      continue;
    }
    withPay.push({ row: r, range, score: scoreOf(r) });
  }

  const midsFor = (source) =>
    summarize(withPay.filter((x) => source == null || x.range.source === source).map((x) => x.range.mid));
  const bySource = {
    all: midsFor(null),
    posted: summarize(withPay.filter((x) => isPosted(x.range.source)).map((x) => x.range.mid)),
  };

  const buckets = [];
  if (withPay.length) {
    const mids = withPay.map((x) => x.range.mid);
    const start = Math.floor(Math.min(...mids) / bucketSize) * bucketSize;
    const end = Math.floor(Math.max(...mids) / bucketSize) * bucketSize;
    for (let lo = start; lo <= end; lo += bucketSize) {
      buckets.push({ lo, hi: lo + bucketSize, n: mids.filter((m) => m >= lo && m < lo + bucketSize).length });
    }
  }

  let belowFloor = 0;
  let clearsFloor = 0;
  let meetsTarget = 0;
  const fitYesPayNo = [];
  if (floor != null) {
    for (const x of withPay) {
      if (x.range.max < floor) belowFloor++;
      else clearsFloor++;
      if (profile.targetMin != null && x.range.mid >= profile.targetMin) meetsTarget++;
      if (x.score >= fitThreshold && x.range.max < floor) {
        fitYesPayNo.push({
          id: String(x.row.id ?? x.row.n ?? ""),
          company: x.row.company ?? "",
          role: x.row.role ?? "",
          score: x.score,
          range: x.range,
          gap: floor - x.range.max,
        });
      }
    }
    fitYesPayNo.sort((a, b) => b.score - a.score || a.gap - b.gap);
  }

  return {
    currency,
    fitThreshold,
    scored: scored.length,
    withPay: withPay.length,
    noPay,
    otherCurrency,
    bySource,
    buckets,
    floor,
    belowFloor,
    clearsFloor,
    meetsTarget,
    fitYesPayNo,
  };
}

// ── Salary view (/salary) ──────────────────────────────────────────

/** Group-by keys the Salary view offers. */
export const SALARY_GROUPS = ["role", "company", "location"];

/** Confidence floors offered by the Salary view and the Pipeline "Conf" filter. */
export const CONFIDENCE_STEPS = [0.5, 0.7, 0.85];

// Level words carry no role family: "Senior Manager, AML Analytics" and
// "AML Analytics Manager" both land in "aml analytics manager".
const LEVEL_RE = /\b(?:senior|sr|junior|jr|lead|principal|staff|associate|assistant|avp|svp|evp|vp|vice president|executive|head of|chief|director|i{1,3}|iv|[1-5])\b\.?/gi;

const LOCATION_WORD_RE = /\b(?:remote|hybrid|on-?site|united states|usa|canada)\b/i;
const STATE_RE = /^\s*(?:[A-Z][a-z]+(?: [A-Z][a-z]+)*,?\s+)?[A-Z]{2}\s*$/;
const isLocationPart = (p) => LOCATION_WORD_RE.test(p) || STATE_RE.test(p);

/**
 * Role family for grouping: lower-case title without level words, a trailing
 * location/requisition part, or punctuation. "" when nothing is left.
 */
export function roleFamily(title) {
  if (!title) return "";
  let t = String(title).replace(/\(.*?\)|\[.*?\]/g, " ");
  // "AML Analyst - Remote, Kuala Lumpur": drop a trailing location part only.
  const parts = t.split(/\s[-|–—]\s|,\s+/);
  const cut = parts.findIndex((p, i) => i > 0 && isLocationPart(p));
  t = (cut === -1 ? parts : parts.slice(0, cut)).join(" ").toLowerCase();
  t = t.replace(LEVEL_RE, " ").replace(/[^a-z0-9&/+ ]+/g, " ").replace(/\s+/g, " ").trim();
  return t;
}

/** First location of a multi-location string ("Chicago, IL; New York" -> "Chicago, IL"). */
export function locationLabel(loc) {
  if (!loc) return "";
  return String(loc).split(/\s*[;|]\s*/)[0].trim();
}

function groupKey(row, groupBy) {
  if (groupBy === "company") return row.company || "";
  if (groupBy === "location") return locationLabel(row.location) || "";
  return roleFamily(row.role) || (row.role ? String(row.role).toLowerCase() : "");
}

/**
 * Rows and grouped ranges for the Salary view. Uses payRange() (the core's
 * normalised salary when present), keeps rows in the profile currency only,
 * and compares each against the profile floor and target.
 *
 * @param {object[]} rows  tracker rows (tracker.mjs query --json)
 * @param {ReturnType<typeof profileComp>} profile
 * @param {{groupBy?:string, source?:string|string[]|null, minConfidence?:number, status?:string|null, q?:string, location?:string}} [f]
 */
export function salaryView(rows, profile, f = {}) {
  const currency = profile?.currency || "USD";
  const floor = profile?.floor ?? null;
  const targetMin = profile?.targetMin ?? null;
  const groupBy = SALARY_GROUPS.includes(f.groupBy) ? f.groupBy : "role";
  const needle = (f.q || "").trim().toLowerCase();
  const locNeedle = (f.location || "").trim().toLowerCase();
  const minConf = Number.isFinite(f.minConfidence) ? f.minConfidence : 0;

  const counts = { total: rows.length, withPay: 0, noPay: 0, otherCurrency: 0, filteredOut: 0 };
  const out = [];
  for (const r of rows) {
    const range = payRange(r);
    if (!range) { counts.noPay++; continue; }
    if ((range.currency || "USD") !== currency) { counts.otherCurrency++; continue; }
    counts.withPay++;
    const status = String(r.status || "");
    const sources = f.source == null ? null : Array.isArray(f.source) ? f.source : [f.source];
    const keep = (!sources || sources.includes(r.comp_source))
      && (minConf <= 0 || (range.confidence ?? 0) >= minConf)
      && (!f.status || status.toLowerCase() === String(f.status).toLowerCase())
      && (!needle || `${r.company || ""} ${r.role || ""}`.toLowerCase().includes(needle))
      && (!locNeedle || String(r.location || "").toLowerCase().includes(locNeedle));
    if (!keep) { counts.filteredOut++; continue; }
    out.push({
      id: String(r.id ?? r.n ?? ""),
      company: r.company || "",
      role: r.role || "",
      location: locationLabel(r.location),
      status,
      score: scoreOf(r),
      range,
      reachesFloor: floor == null ? null : range.max >= floor,
      meetsTarget: targetMin == null ? null : range.mid >= targetMin,
      gapToTarget: targetMin == null ? null : range.mid - targetMin,
    });
  }

  const byKey = new Map();
  for (const x of out) {
    const key = groupKey(x, groupBy) || "(unknown)";
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(x);
  }
  const groups = [...byKey.entries()].map(([key, items]) => {
    const mids = summarize(items.map((x) => x.range.mid));
    return {
      key,
      n: items.length,
      min: Math.min(...items.map((x) => x.range.min)),
      max: Math.max(...items.map((x) => x.range.max)),
      q1: mids.q1,
      median: mids.median,
      q3: mids.q3,
      reachFloor: floor == null ? null : items.filter((x) => x.reachesFloor).length,
      meetTarget: targetMin == null ? null : items.filter((x) => x.meetsTarget).length,
      gapToTarget: targetMin == null || mids.median == null ? null : mids.median - targetMin,
      ids: items.map((x) => x.id),
    };
  });
  groups.sort((a, b) => b.n - a.n || (b.median ?? 0) - (a.median ?? 0) || a.key.localeCompare(b.key));
  out.sort((a, b) => b.range.mid - a.range.mid);

  const all = summarize(out.map((x) => x.range.mid));
  return {
    currency,
    groupBy,
    floor,
    targetMin,
    targetMax: profile?.targetMax ?? null,
    counts,
    shown: out.length,
    median: all.median,
    reachFloor: floor == null ? null : out.filter((x) => x.reachesFloor).length,
    meetTarget: targetMin == null ? null : out.filter((x) => x.meetsTarget).length,
    scaleMin: out.length ? Math.min(...out.map((x) => x.range.min)) : null,
    scaleMax: out.length ? Math.max(...out.map((x) => x.range.max)) : null,
    groups,
    rows: out,
  };
}
