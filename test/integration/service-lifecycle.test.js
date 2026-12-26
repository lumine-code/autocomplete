const { describe, beforeEach, it } = require("node:test");
const assert = require("node:assert/strict");
beforeEach(require("../../spec/spec-helper").prepare);
describe("autocomplete service lifecycle", () => {
  let mainModule;

  beforeEach(async () => {
    const pack = await lumine.packages.activatePackage("autocomplete");
    mainModule = pack.mainModule;
  });

  it("forgets the snippets service when its edge disappears", () => {
    const snippets = { insertSnippet() {} };
    const disposable = mainModule.consumeSnippets(snippets);

    assert.equal(mainModule.autocompleteManager.snippetsManager, snippets);
    disposable.dispose();
    assert.equal(mainModule.autocompleteManager.snippetsManager, null);
  });
});
