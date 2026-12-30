const { it } = require("node:test");
const assert = require("node:assert/strict");
const { parse } = require("@lumine-code/selector-kit");
const { createSelectors, selectorForScopeChain } = require("../../lib/scope-helpers");

it("reuses scope matches across provider filtering and sorting without stringifying selectors", (t) => {
  const chain = ".source.python .meta.function.python .variable";
  const selectors = createSelectors(".comment, .source.python, .variable");
  const checks = selectors.map((selector) => t.mock.method(selector, "matches"));
  const conversions = selectors.map((selector) => t.mock.method(selector, "toString"));
  assert.ok(selectorForScopeChain(selectors, chain) === selectors[1], "first matching ancestor");
  const counts = checks.map((check) => check.mock.callCount());
  assert.equal(counts[2], 0);
  assert.ok(selectorForScopeChain(selectors, chain) === selectors[1], "same selector on sort");
  assert.deepEqual(
    checks.map((check) => check.mock.callCount()),
    counts,
  );
  for (const conversion of conversions) assert.equal(conversion.mock.callCount(), 0);
  assert.equal(parse(chain)[0].length, 3, "the shared parser result must retain every scope");
});

it("matches each ordered scope path independently, including exclusions and escaped punctuation", () => {
  const selectors = createSelectors(".source.python > .string:not(.comment), .source.ipython");
  const python = ".source.python .string.quoted .punctuation.end";
  const matches = (chain) => selectorForScopeChain(selectors, chain);
  assert.ok(matches(python) === selectors[0]);
  assert.equal(matches(".string.quoted .source.python .punctuation.end"), null);
  assert.equal(matches(".source.python .string.comment .punctuation.end"), null);
  assert.ok(matches(".source.ipython .meta.cell-magic") === selectors[1]);
  assert.ok(matches(python) === selectors[0]);
  const replacement = createSelectors(".source.python");
  assert.ok(selectorForScopeChain(replacement, python) === replacement[0]);
});
