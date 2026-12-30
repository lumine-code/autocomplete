"use strict";

const { it } = require("node:test");
const assert = require("node:assert/strict");
const { countEarlyMisses } = require("../../benchmark/typing");

it("counts only missed callbacks within the first 60 ms of input", () => {
  // From -15 to 15 the missing slots are -5 and 5. From 45 to 75
  // the missing slots are 55 and 65. The middle frames are on time.
  assert.equal(countEarlyMisses([30, 10, 10, 10, 30], -15, 10), 2);
  assert.equal(countEarlyMisses([80], -10, 10), 6);
  assert.equal(countEarlyMisses([12.14, 6.07, 18.21], -2, 6.07), 3);
  assert.equal(countEarlyMisses([], undefined, 6.07), 0);
  assert.throws(() => countEarlyMisses([16], 0, 0), /cadence/);
});
