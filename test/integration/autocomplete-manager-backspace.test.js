const { describe, beforeEach, mock, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { prepare, watchActivationTimers } = require("../../spec/spec-helper");
beforeEach(prepare);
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

  afterEach((t) => {
    try {
      manager.cancelSuggestions();
      registration.dispose();
    } finally {
      t.mock.timers.reset();
    }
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

  it("reads a qualifying word only once for the refreshed suggestions", async (t) => {
    typeText(editor, "k");
    await type("e");
    const prefix = t.mock.method(manager, "getPrefix");
    deleteText(editor);
    await latestCompletion();

    assert.equal(requests[requests.length - 1].prefix, "k");
    assert.equal(prefix.mock.callCount(), 1);
    assert.equal(manager.suggestionList.isActive(), true);
  });

  it("checks custom word characters and the prefix limit before refreshing", async () => {
    lumine.config.set("autocomplete.extraWordCharacters", "@");
    lumine.config.set("autocomplete.minimumWordLength", 2);
    typeText(editor, "Ł@");
    await type("x");
    deleteText(editor);
    await latestCompletion();
    assert.equal(requests.at(-1).prefix, "Ł@");
    deleteText(editor);
    expectClosed();
    typeText(editor, "a".repeat(4097));
    await type("b");
    const count = requests.length;
    deleteText(editor);
    assert.equal(requests.length, count);
    expectClosed();
  });

  it("does not read prefixes or clear the hidden view again on repeated Backspace", async (t) => {
    typeText(editor, "keywor");
    await type("d");
    const list = manager.suggestionList;
    const view = list.suggestionListElement;
    assert.ok(list.isActive());
    manager.cancelSuggestions();
    const prefix = t.mock.method(manager, "getPrefix");
    const clear = t.mock.method(view, "clearDescription");
    const count = requests.length;
    for (let i = 0; i < 3; i++) deleteText(editor);
    assert.equal(editor.getText(), "keyw");
    assert.equal(requests.length, count);
    assert.equal(prefix.mock.callCount(), 0);
    assert.equal(clear.mock.callCount(), 0);
    expectClosed();

    lumine.config.set("autocomplete.backspaceTriggersAutocomplete", true);
    deleteText(editor);
    await latestCompletion();
    assert.equal(requests.at(-1).prefix, "key");
    assert.ok(list.isActive());
    lumine.config.set("autocomplete.enableAutoActivation", false);
    deleteText(editor);
    await latestCompletion();
    assert.equal(requests.at(-1).prefix, "ke");
    manager.cancelSuggestions();
    deleteText(editor);
    assert.equal(requests.length, count + 2);
    expectClosed();
  });

  it("keeps closed input out of commit and deduplication work while reporting cancellations", async (t) => {
    provider.getSuggestions = () => [];
    const commit = t.mock.method(manager, "suggestionForCommitCharacter");
    const popupInput = t.mock.method(manager, "processTextInput");
    const deduplicate = t.mock.method(manager, "removeRedundantSuggestions");
    const list = manager.suggestionList;
    await type("k");
    await type("e");
    const empty = list.displayedItems;
    popupInput.mock.resetCalls();
    const changes = [];
    const subscription = list.onDidChangeItems((items) => changes.push(items));
    try {
      await deleteText(editor);
      await deleteText(editor);
      assert.deepEqual(changes, [null, null]);
      assert.ok(list.displayedItems === empty, "reuse the empty list");
      assert.equal(commit.mock.callCount(), 0);
      assert.equal(popupInput.mock.callCount(), 0);
      assert.equal(deduplicate.mock.callCount(), 0);
      expectClosed();
    } finally {
      subscription.dispose();
    }
  });

  it("retires an outstanding request on a closed-list deletion without probing the prefix", async (t) => {
    const gate = Promise.withResolvers();
    let signal;
    provider.getSuggestions = (options) => {
      signal = options.signal;
      return gate.promise;
    };
    typeText(editor, "key");
    const pending = type("w");
    const prefix = t.mock.method(manager, "getPrefix");
    deleteText(editor);
    assert.equal(signal.aborted, true);
    gate.resolve([{ text: "keyword" }]);
    await pending;
    assert.equal(prefix.mock.callCount(), 0);
    assert.equal(manager.currentSuggestionsPromise, null);
    expectClosed();
  });

  it("closes when the whole selected prefix is deleted", async () => {
    typeText(editor, "ke");
    await type("y");
    editor.selectAll();
    deleteText(editor, "delete");

    assert.equal(editor.getText(), "");
    expectClosed();
  });

  it("keeps the mounted rows and reuses recent matches while reversing typing", async (t) => {
    provider.getSuggestions = () =>
      Array.from({ length: 30 }, (_, index) => ({ text: "keyword" + index, type: "variable" }));
    await type("k");
    const list = manager.suggestionList;
    const view = list.suggestionListElement;
    await globalThis.waitForFrames(
      () =>
        view.element.isConnected &&
        view.measuredColumns &&
        !view.element.hasAttribute("data-render-pending"),
    );
    const overlay = view.element.closest("lumine-overlay");
    const first = view.selectedLi;
    const icon = first.querySelector(".icon");
    const input = editorView.getInputElement();
    const query = t.mock.method(lumine.tools.completionMatcher, "createQuery");
    const mutations = [];
    const observe = new MutationObserver((records) => mutations.push(...records));
    const attrs = ["aria-posinset", "aria-setsize", "aria-selected"];
    observe.observe(view.ol, { subtree: true, attributeFilter: attrs });
    t.after(() => observe.disconnect());
    const check = (prefix) => {
      mutations.push(...observe.takeRecords());
      assert.ok(view.selectedLi === first && first.isConnected, "keep the highlighted row");
      assert.ok(first.querySelector(".icon") === icon, "keep the original icon");
      assert.ok(view.element.closest("lumine-overlay") === overlay, "keep the same popup");
      assert.equal(first.querySelector(".character-match").textContent, prefix);
      assert.equal(input.getAttribute("aria-activedescendant"), first.id);
      assert.equal(list.getSelectedItem().replacementPrefix, prefix);
    };
    await type("e");
    check("ke");
    await type("y");
    check("key");
    deleteText(editor);
    await latestCompletion();
    check("ke");
    await type("y");
    check("key");
    assert.equal(query.mock.calls.filter(({ arguments: [prefix] }) => prefix === "ke").length, 1);
    assert.equal(query.mock.calls.filter(({ arguments: [prefix] }) => prefix === "key").length, 1);
    assert.equal(mutations.length, 0);
    await manager.confirm(list.getSelectedItem());
    assert.equal(editor.getText(), "keyword0");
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

  it("cancels a delayed refresh when the last character is deleted", async (t) => {
    const clock = watchActivationTimers(t);
    await type("k");
    lumine.config.set("autocomplete.autoActivationDelay", 1000);
    typeText(editor, "e");
    const timer = manager.delayTimeout;
    deleteText(editor);
    deleteText(editor);
    clock.tick(1000);

    globalThis.assertCalledWith(window.clearTimeout, timer);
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
