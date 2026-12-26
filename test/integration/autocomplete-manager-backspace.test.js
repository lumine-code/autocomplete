const { describe, beforeEach, mock, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
beforeEach(require("../../spec/spec-helper").prepare);
let clock;
beforeEach((t) => {
  clock = t.mock.timers;
  clock.enable({ apis: ["Date", "setTimeout", "setInterval"] });
  t.mock.method(window, "clearTimeout");
});
const { typeText, deleteText } = require("../../spec/editor-input");

describe("Autocomplete Manager deleting a prefix", () => {
  let editor, editorView, manager, provider, registration, requests;

  const latestCompletion = () => manager.findSuggestions.mock.calls.at(-1).result;
  const type = (text) => {
    typeText(editor, text);
    return latestCompletion();
  };
  const expectClosed = () => {
    assert.equal(manager.suggestionList.isActive(), false);
    assert.equal(editorView.classList.contains("autocomplete-active"), false);
    assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
  };

  beforeEach(async () => {
    const textGrammarPackage = await lumine.packages.activatePackage("language-text");
    await textGrammarPackage.resourceLoadPromise;
    lumine.config.set("autocomplete.enableAutoActivation", true);
    lumine.config.set("autocomplete.autoActivationDelay", 0);
    lumine.config.set("autocomplete.enableAutoConfirmSingleSuggestion", false);
    lumine.config.set("autocomplete.backspaceTriggersAutocomplete", false);
    globalThis.attachToDOM(lumine.views.getView(lumine.workspace));
    editor = await lumine.workspace.open("");
    editorView = lumine.views.getView(editor);
    const pack = await lumine.packages.activatePackage("autocomplete");
    manager = pack.mainModule.autocompleteManager;
    // These specs exercise requests after preparation; cold input has its own suite.
    await manager.prepareCompletion();
    editorView.focus();
    requests = [];
    provider = {
      scopeSelector: "*",
      inclusionPriority: 2,
      excludeLowerPriority: true,
      getSuggestions(options) {
        requests.push(options);
        // External providers may return suggestions even for an empty prefix.
        return [{ text: "keyword" }];
      },
    };
    registration = pack.mainModule.consumeAutocomplete(provider);
    mock.method(manager, "findSuggestions");
  });

  afterEach(() => {
    manager.cancelSuggestions();
    registration.dispose();
  });

  for (const backspaceTriggersAutocomplete of [false, true]) {
    it(`closes after the last character is deleted with backspace activation ${backspaceTriggersAutocomplete ? "enabled" : "disabled"}`, async () => {
      lumine.config.set(
        "autocomplete.backspaceTriggersAutocomplete",
        backspaceTriggersAutocomplete,
      );
      await type("k");
      assert.equal(manager.suggestionList.isActive(), true);

      deleteText(editor);

      assert.equal(editor.getText(), "");
      expectClosed();
      assert.equal(requests.length, 1);
    });
  }

  it("closes as soon as deletion takes the prefix below the configured minimum", async () => {
    lumine.config.set("autocomplete.minimumWordLength", 3);
    typeText(editor, "ke");
    await type("y");
    assert.equal(manager.suggestionList.isActive(), true);

    deleteText(editor);

    assert.equal(editor.getText(), "ke");
    expectClosed();
    assert.equal(requests.length, 1);
  });

  it("updates suggestions when the remaining prefix still meets the minimum", async () => {
    typeText(editor, "k");
    await type("e");
    deleteText(editor);
    await latestCompletion();

    assert.equal(requests[requests.length - 1].prefix, "k");
    assert.equal(manager.suggestionList.isActive(), true);
  });

  it("closes when the whole selected prefix is deleted", async () => {
    typeText(editor, "ke");
    await type("y");
    editor.selectAll();
    deleteText(editor, "delete");

    assert.equal(editor.getText(), "");
    expectClosed();
  });

  it("discards an in-flight response when the last character is deleted", async () => {
    lumine.config.set("autocomplete.backspaceTriggersAutocomplete", true);
    let resolveSuggestions;
    provider.getSuggestions = () =>
      new Promise((resolve) => {
        resolveSuggestions = resolve;
      });
    const completion = type("k");

    deleteText(editor);
    resolveSuggestions([{ text: "keyword" }]);
    await completion;

    expectClosed();
    assert.equal(manager.currentSuggestionsPromise, null);
  });

  it("cancels a delayed refresh when the last character is deleted", async () => {
    await type("k");
    lumine.config.set("autocomplete.autoActivationDelay", 1000);
    typeText(editor, "e");
    const timer = manager.delayTimeout;
    deleteText(editor);
    deleteText(editor);
    clock.tick(1000);

    assert.ok(
      window.clearTimeout.mock.calls.some((call) => isDeepStrictEqual(call.arguments, [timer])),
    );
    assert.equal(manager.delayTimeout, null);
    assert.equal(requests.length, 1);
    expectClosed();
  });

  it("allows manual activation with an empty prefix after deletion", async () => {
    await type("k");
    deleteText(editor);
    expectClosed();

    lumine.commands.dispatch(editorView, "autocomplete:activate");
    await latestCompletion();

    assert.equal(requests[requests.length - 1].prefix, "");
    assert.equal(requests[requests.length - 1].activatedManually, true);
    assert.equal(manager.suggestionList.isActive(), true);
  });

  it("still opens an empty-prefix list on a declared trigger character", async () => {
    provider.triggerCharacters = new Set(["."]);
    lumine.config.set("autocomplete.enableAutoActivation", false);
    await type(".");

    assert.equal(requests[0].prefix, "");
    assert.equal(requests[0].triggerCharacter, ".");
    assert.equal(manager.suggestionList.isActive(), true);

    deleteText(editor);
    expectClosed();
  });

  it("allows empty-prefix suggestions after deletion when the minimum is zero", async () => {
    lumine.config.set("autocomplete.minimumWordLength", 0);
    await type("k");
    deleteText(editor);
    await latestCompletion();

    assert.equal(requests[requests.length - 1].prefix, "");
    assert.equal(manager.suggestionList.isActive(), true);
  });
});
