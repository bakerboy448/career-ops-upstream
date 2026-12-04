// Stated shift, hours and schedule for the pipeline row and the report page.
// Pure JS with no I/O (same pattern as comp.mjs). The shift_* values come from
// the tracker index, written by lib/shift-fields.mjs. "not stated" is shown as
// nothing: the page never fills in a shift the posting did not state.

const CLASS_LABEL = { day: "Days", evening: "Evenings", night: "Nights", rotating: "Rotating" };

/** "07:00" -> "7a", "15:30" -> "3:30p". */
export function shortTime(hhmm) {
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm ?? "");
  if (!m) return "";
  const h = Number(m[1]);
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}${m[2] === "00" ? "" : `:${m[2]}`}${h >= 12 ? "p" : "a"}`;
}

/** The stated shift pieces for a tracker row, or null when the posting stated none of them. */
export function shiftParts(row) {
  if (!row || row.shift_class == null) return null;
  const parts = [];
  if (CLASS_LABEL[row.shift_class]) parts.push(CLASS_LABEL[row.shift_class]);
  if (row.shift_start && row.shift_end) parts.push(`${shortTime(row.shift_start)}–${shortTime(row.shift_end)}`);
  if (row.shift_weekend && row.shift_weekend !== "not stated") {
    parts.push(row.shift_weekend === "none" ? "no weekends" : row.shift_weekend === "required" ? "weekends" : `${row.shift_weekend} weekend`);
  }
  const emp = row.shift_employment && row.shift_employment !== "not stated" ? row.shift_employment : "";
  const fte = row.shift_fte != null ? `${row.shift_fte} FTE` : "";
  if (emp || fte) parts.push([emp, fte].filter(Boolean).join(" "));
  return parts.length ? parts : null;
}

export const shiftLabel = (row) => shiftParts(row)?.join(" · ") ?? null;

export const SHIFT_FILTERS = Object.freeze(["day", "evening", "night", "rotating", "not stated"]);
export const WEEKEND_FILTERS = Object.freeze(["none", "works"]);

/** ?shift= value -> SHIFT_FILTERS entry, or null. */
export function shiftFilterKey(raw) {
  const k = String(raw ?? "").toLowerCase();
  return SHIFT_FILTERS.includes(k) ? k : null;
}

/** ?wknd= value -> "none" (no weekend work stated) | "works" (weekends required or rotating), or null. */
export function weekendFilterKey(raw) {
  const k = String(raw ?? "").toLowerCase();
  return WEEKEND_FILTERS.includes(k) ? k : null;
}

/**
 * Whether a row passes the shift and weekend filters. A row whose posting
 * stated nothing (or an older index with no shift columns) is "not stated":
 * it passes only the "not stated" shift choice and fails any weekend choice.
 */
export function matchesShift(row, shift, weekend) {
  if (shift != null) {
    const cls = CLASS_LABEL[row?.shift_class] ? row.shift_class : "not stated";
    if (cls !== shift) return false;
  }
  if (weekend != null) {
    const w = row?.shift_weekend;
    if (weekend === "none" ? w !== "none" : !(w === "required" || w === "every other" || w === "every 3rd")) return false;
  }
  return true;
}
