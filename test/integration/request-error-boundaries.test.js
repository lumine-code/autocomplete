const { describe, beforeEach, mock, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
beforeEach(require("../../spec/spec-helper").prepare);
const { typeText } = require("../../spec/editor-input");
const { conditionPromise } = require("../../spec/spec-helper");

describe("Autocomplete event request failures", () => {
  let editor, manager, registration, provider, failure, pending, release, requesting;
  beforeEach(async () => {
    const textGrammarPackage = await lumine.packages.activatePackage("language-text");
    await textGrammarPackage.resourceLoadPromise;

    lumine.config.set("autocomplete.enableAutoActivation", false);
    lumine.config.set("autocomplete.autoActivationDelay", 0);
    globalThis.attachToDOM(lumine.views.getView(lumine.workspace));
    await lumine.packages.activatePackage("language-javascript");
    editor = await lumine.workspace.open();
    editor.setText("c");
    lumine.grammars.assignLanguageMode(editor.getBuffer(), "source.js");
    await editor.whenGrammarSettled();
    const pack = await lumine.packages.activatePackage("autocomplete");
    manager = pack.mainModule.autocompleteManager;
    await manager.prepareCompletion();
    lumine.views.getView(editor).focus();
    editor.setCursorBufferPosition([0, 1]);
    manager.cancelSuggestions();
    failure = new Error("Expected completion provider failure");
    provider = {
      scopeSelector: "*",
      inclusionPriority: 10,
      excludeLowerPriority: true,
      getSuggestions: () => Promise.reject(failure),
    };
    registration = pack.mainModule.consumeAutocomplete(provider);
    mock.method(console, "error", () => {});
    const find = manager.findSuggestions.bind(manager);
    mock.method(manager, "findSuggestions", (...args) => {
      requesting = true;
      try {
        pending = find(...args);
      } catch (error) {
        pending = Promise.reject(error);
        void pending.catch(() => {});
        throw error;
      } finally {
        requesting = false;
      }
      // Observe the real rejected request without letting the baseline's
      // unowned rejection interrupt the missing-boundary assertion.
      void pending?.catch(() => {});
      return pending;
    });
  });
  afterEach(() => {
    release?.();
    manager.cancelSuggestions();
    registration.dispose();
    editor.destroy();
    pending = release = null;
  });

  for (const source of ["provider", "scope query"]) {
    for (const trigger of ["manual", "automatic", "delayed automatic"]) {
      it(`owns a ${source} rejection from ${trigger}`, async () => {
        let scopeFailed = false;
        if (source === "scope query") {
          const asynchronous = Boolean(editor.getBuffer().getLanguageMode().asynchronousSyntax);
          const target = asynchronous ? editor : editor.getLastCursor();
          const method = asynchronous
            ? "getScopeDescriptorsForBufferPositions"
            : "getScopeDescriptor";
          const read = target[method].bind(target);
          mock.method(target, method, (...args) => {
            // Other editor work can read scopes while the command is dispatched.
            // Fail only the completion request whose event boundary is under test.
            if (!requesting) return read(...args);
            scopeFailed = true;
            if (asynchronous) return Promise.reject(failure);
            throw failure;
          });
          const getSuggestionsResult = [];
          mock.method(provider, "getSuggestions", () => getSuggestionsResult);
        }
        if (trigger === "manual") {
          lumine.commands.dispatch(lumine.views.getView(editor), "autocomplete:activate");
        } else {
          lumine.config.set("autocomplete.enableAutoActivation", true);
          lumine.config.set("autocomplete.autoActivationDelay", trigger === "automatic" ? 0 : 10);
          typeText(editor, "o");
        }
        await conditionPromise(() => Boolean(pending));
        await pending.catch(() => {});
        await Promise.resolve();
        assert.ok(
          console.error.mock.calls.some((call) =>
            isDeepStrictEqual(call.arguments, ["Unable to request completions", failure]),
          ),
        );
        assert.equal(manager.shouldDisplaySuggestions, false);
        assert.equal(manager.suggestionList.isActive(), false);
        if (source === "scope query") {
          assert.equal(scopeFailed, true);
          assert.equal(provider.getSuggestions.mock.callCount(), 0);
        }
      });
    }
  }

  it("preserves rejection for callers that explicitly await findSuggestions", async () => {
    await assert.rejects(manager.findSuggestions(), (actualError) =>
      isDeepStrictEqual(actualError, failure),
    );
    assert.equal(console.error.mock.callCount(), 0);
  });

  it("does not cancel or report over a newer request when an old event request fails", async () => {
    mock.method(
      provider,
      "getSuggestions",
      () =>
        new Promise((_resolve, reject) => {
          release = () => reject(failure);
        }),
    );
    lumine.commands.dispatch(lumine.views.getView(editor), "autocomplete:activate");
    await conditionPromise(() => typeof release === "function");
    const old = pending;
    manager.cancelSuggestions();
    manager.shouldDisplaySuggestions = true;
    release();
    await old.catch(() => {});
    await Promise.resolve();
    assert.equal(console.error.mock.callCount(), 0);
    assert.equal(manager.shouldDisplaySuggestions, true);
  });
});
