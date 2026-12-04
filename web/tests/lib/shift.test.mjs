import { test } from "node:test";
import assert from "node:assert/strict";
import { shiftLabel, shiftParts, shortTime } from "../../src/lib/shift.mjs";

test("shortTime", () => {
  assert.equal(shortTime("07:00"), "7a");
  assert.equal(shortTime("15:30"), "3:30p");
  assert.equal(shortTime("00:00"), "12a");
  assert.equal(shortTime(null), "");
});

test("label joins what the posting stated", () => {
  const row = { shift_class: "night", shift_start: "23:00", shift_end: "07:00", shift_weekend: "every 3rd", shift_employment: "FT", shift_fte: 0.9 };
  assert.equal(shiftLabel(row), "Nights · 11p–7a · every 3rd weekend · FT 0.9 FTE");
});

test("nothing stated, an older index, or no row shows nothing", () => {
  assert.equal(shiftLabel({ shift_class: "not stated", shift_weekend: "not stated", shift_employment: "not stated", shift_fte: null }), null);
  assert.equal(shiftParts({}), null);
  assert.equal(shiftParts(null), null);
});

import { matchesShift, shiftFilterKey, weekendFilterKey } from "../../src/lib/shift.mjs";

test("filter keys accept only known values", () => {
  assert.equal(shiftFilterKey("Night"), "night");
  assert.equal(shiftFilterKey("not stated"), "not stated");
  assert.equal(shiftFilterKey("graveyard"), null);
  assert.equal(weekendFilterKey("none"), "none");
  assert.equal(weekendFilterKey("yes"), null);
});

test("matchesShift filters by class and weekend; unstated rows are 'not stated'", () => {
  const night = { shift_class: "night", shift_weekend: "every 3rd" };
  const day = { shift_class: "day", shift_weekend: "none" };
  const blank = { shift_class: "not stated", shift_weekend: "not stated" };
  assert.equal(matchesShift(night, "night", null), true);
  assert.equal(matchesShift(day, "night", null), false);
  assert.equal(matchesShift(blank, "not stated", null), true);
  assert.equal(matchesShift({}, "not stated", null), true);
  assert.equal(matchesShift(night, "not stated", null), false);
  assert.equal(matchesShift(day, null, "none"), true);
  assert.equal(matchesShift(night, null, "none"), false);
  assert.equal(matchesShift(night, null, "works"), true);
  assert.equal(matchesShift(blank, null, "works"), false);
  assert.equal(matchesShift(blank, null, "none"), false);
  assert.equal(matchesShift(blank, null, null), true);
});
