const { describe, beforeEach, mock, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
beforeEach(require("../../spec/spec-helper").prepare);

describe("Autocomplete detail result ownership", () => {
  let editor, manager, release, epoch;
  beforeEach(async () => {
    const textGrammarPackage = await lumine.packages.activatePackage("language-text");
    await textGrammarPackage.resourceLoadPromise;

    lumine.config.set("autocomplete.enableAutoActivation", false);
    globalThis.attachToDOM(lumine.views.getView(lumine.workspace));
    await lumine.packages.activatePackage("language-javascript");
    editor = await lumine.workspace.open();
    editor.setText("c");
    lumine.grammars.assignLanguageMode(editor.getBuffer(), "source.js");
    await editor.whenGrammarSettled();
    const mode = editor.getBuffer().getLanguageMode();
    epoch = 1;
    mock.method(
      mode,
      mode.getSyntaxRequestEpoch ? "getSyntaxRequestEpoch" : "getSyntaxGeneration",
      () => epoch,
    );
    manager = (await lumine.packages.activatePackage("autocomplete")).mainModule
      .autocompleteManager;
    await manager.prepareCompletion();
    lumine.views.getView(editor).focus();
    manager.cancelSuggestions();
  });
  afterEach(() => {
    release?.();
    manager.cancelSuggestions();
    editor.destroy();
    release = null;
  });

  for (const change of ["query epoch", "new request"]) {
    it(`does not replace a reused suggestion object with details from before a ${change}`, async () => {
      const suggestion = {
        text: "console",
        provider: {
          getSuggestionDetailsOnSelect: () => new Promise((resolve) => (release = resolve)),
        },
      };
      manager.suggestionList.changeItems([suggestion]);
      const pending = manager.getDetailsOnSelect(suggestion);
      const resolveOriginal = release;
      if (change === "query epoch") epoch++;
      else {
        manager.cancelSuggestions();
        manager.suggestionList.changeItems([suggestion]);
      }
      resolveOriginal({ text: "obsolete", description: "Old documentation" });
      await pending;
      assert.equal(manager.suggestionList.items[0], suggestion);
    });
  }

  it("treats a synchronous detail-provider exception like a rejected detail promise", async () => {
    const suggestion = {
      text: "console",
      provider: {
        getSuggestionDetailsOnSelect: () => {
          throw new Error("Detail unavailable");
        },
      },
    };
    let pending;
    assert.doesNotThrow(() => {
      pending = manager.getDetailsOnSelect(suggestion);
    });
    if (pending) assert.equal(await pending, suggestion);
  });
});
