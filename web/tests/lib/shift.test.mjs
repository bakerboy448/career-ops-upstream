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
