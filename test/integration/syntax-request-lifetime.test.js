const { describe, beforeEach, mock, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
beforeEach(require("../../spec/spec-helper").prepare);
const { typeText } = require("../../spec/editor-input");

describe("Autocomplete syntax request lifetime", () => {
  let editor, manager, registration, release, epoch, mode;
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
    mode = editor.getBuffer().getLanguageMode();
    epoch = 1;
    mock.method(
      mode,
      mode.getSyntaxRequestEpoch ? "getSyntaxRequestEpoch" : "getSyntaxGeneration",
      () => epoch,
    );
    const pack = await lumine.packages.activatePackage("autocomplete");
    manager = pack.mainModule.autocompleteManager;
    await manager.prepareCompletion();
    lumine.views.getView(editor).focus();
    editor.setCursorBufferPosition([0, 1]);
    manager.cancelSuggestions();
    registration = pack.mainModule.consumeAutocomplete({
      scopeSelector: "*",
      inclusionPriority: 10,
      excludeLowerPriority: true,
      getSuggestions: () => new Promise((resolve) => (release = resolve)),
    });
  });
  afterEach(() => {
    release?.([]);
    manager.cancelSuggestions();
    registration.dispose();
    editor.destroy();
    release = null;
  });

  function suggestions() {
    manager.shouldDisplaySuggestions = true;
    return manager.getSuggestionsFromProviders({
      editor,
      bufferPosition: editor.getCursorBufferPosition(),
      scopeDescriptor: editor.getRootScopeDescriptor(),
      prefix: "c",
      legacyPrefix: "c",
    });
  }

  it("never invokes a provider or reads a prefix for None, and resumes with a grammar", async () => {
    const grammar = editor.getGrammar();
    editor.setGrammar(lumine.grammars.nullGrammar);
    const prefix = mock.method(manager, "getPrefix");
    await manager.findSuggestions(true);
    await suggestions();
    assert.equal(prefix.mock.callCount(), 0);
    assert.equal(release, undefined);
    editor.setGrammar(grammar);
    const pending = suggestions();
    assert.equal(typeof release, "function");
    release([]);
    await pending;
  });

  for (const change of ["grammar", "query epoch"]) {
    it(`does not publish a late provider result after ${change} changes`, async () => {
      mock.method(manager, "displaySuggestions");
      const pending = suggestions();
      if (change === "grammar") {
        editor.setGrammar(lumine.grammars.nullGrammar);
        assert.notEqual(editor.getBuffer().getLanguageMode(), mode);
      } else epoch++;
      release([{ text: "console" }]);
      await pending;
      assert.equal(manager.displaySuggestions.mock.callCount(), 0);
      assert.equal(manager.suggestionList.isActive(), false);
    });
  }

  it("keeps a pending provider result through a paint-only refresh", async () => {
    mock.method(manager, "displaySuggestions", () => {});
    const pending = suggestions();
    await mode.refresh?.();
    release([{ text: "console" }]);
    await pending;
    assert.notEqual(manager.displaySuggestions.mock.callCount(), 0);
  });

  for (const change of ["readOnly", "query epoch"]) {
    it(`keeps a typed commit character after ${change} changes while resolving details`, async () => {
      editor.setText("c(");
      editor.setCursorBufferPosition([0, 2]);
      manager.cancelSuggestions();
      const suggestion = { text: "console", replacementPrefix: "c" };
      manager.pendingDetails.set(suggestion, new Promise((resolve) => (release = resolve)));
      const pending = manager.confirmWithCommitCharacter(suggestion, "(", [
        [0, 1],
        [0, 2],
      ]);
      if (change === "readOnly") editor.setReadOnly(true);
      else epoch++;
      release(suggestion);
      await assert.doesNotReject(pending);
      assert.equal(editor.getText(), "c(");
      assert.deepEqual(editor.getCursorBufferPosition().toArray(), [0, 2]);
    });
  }

  it("discards a confirmation whose details belong to a previous query epoch", async () => {
    const suggestion = { text: "console", replacementPrefix: "c" };
    manager.pendingDetails.set(suggestion, new Promise((resolve) => (release = resolve)));
    const pending = manager.confirm(suggestion);
    epoch++;
    release(suggestion);
    await pending;
    assert.equal(editor.getText(), "c");
  });

  it("does not accept an existing popup after its scope configuration changes", async () => {
    const pending = suggestions();
    release([{ text: "console" }]);
    await pending;
    const suggestion = manager.suggestionList.items[0];
    epoch++;
    await manager.confirm(suggestion);
    assert.equal(editor.getText(), "c");
  });

  it("discards a prepared snippet whose syntax configuration changed", async () => {
    const original = manager.snippetsManager;
    manager.snippetsManager = {
      prepareSnippet: () => new Promise((resolve) => (release = resolve)),
    };
    try {
      const pending = manager.confirm({ snippet: "console(${1:value})", replacementPrefix: "c" });
      epoch++;
      release({ isCurrent: () => true });
      await pending;
      assert.equal(editor.getText(), "c");
    } finally {
      manager.snippetsManager = original;
    }
  });

  it("owns a rejected commit-character task dispatched by settled input", async () => {
    const error = new Error("Snippet preparation failed");
    const rejected = Promise.reject(error);
    // Keep the baseline run observable without letting its unowned rejection
    // abort the suite before the missing event-boundary handler is asserted.
    void rejected.catch(() => {});
    mock.method(console, "error", () => {});
    const suggestionForCommitCharacterResult = { text: "console" };
    mock.method(manager, "suggestionForCommitCharacter", () => suggestionForCommitCharacterResult);
    mock.method(manager, "confirmWithCommitCharacter", () => rejected);
    await typeText(editor, "(");
    await Promise.resolve();
    assert.ok(
      console.error.mock.calls.some((call) =>
        isDeepStrictEqual(call.arguments, ["Unable to confirm completion", error]),
      ),
    );
    assert.equal(editor.getText(), "c(");
  });

  it("does not prepare a snippet after its pending commit was cancelled", async () => {
    editor.setText("c(");
    editor.setCursorBufferPosition([0, 2]);
    manager.cancelSuggestions();
    const suggestion = { snippet: "console(${1:value})", replacementPrefix: "c" };
    const original = manager.snippetsManager;
    manager.snippetsManager = { prepareSnippet: mock.fn() };
    try {
      manager.pendingDetails.set(suggestion, new Promise((resolve) => (release = resolve)));
      const pending = manager.confirmWithCommitCharacter(suggestion, "(", [
        [0, 1],
        [0, 2],
      ]);
      manager.cancelSuggestions();
      release(suggestion);
      await pending;
      assert.equal(manager.snippetsManager.prepareSnippet.mock.callCount(), 0);
      assert.equal(editor.getText(), "c(");
    } finally {
      manager.snippetsManager = original;
    }
  });
});
