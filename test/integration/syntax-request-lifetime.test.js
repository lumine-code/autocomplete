const { describe, beforeEach, mock, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
beforeEach(require("../../spec/spec-helper").prepare);
const { typeText, deleteText } = require("../../spec/editor-input");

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
    release = undefined;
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

  async function useWorker(t) {
    const registry = lumine.grammars;
    const previous = registry.syntaxExecution;
    const service = registry.syntaxWorkerService;
    registry.syntaxExecution = "worker";
    t.after(() => {
      if (registry.syntaxWorkerService !== service) {
        registry.syntaxWorkerService?.dispose();
        registry.syntaxWorkerService = service;
      }
      registry.syntaxExecution = previous;
    });
    editor.setGrammar(registry.nullGrammar);
    registry.assignLanguageMode(editor.getBuffer(), "source.js");
    await editor.whenGrammarSettled();
    assert.equal(editor.getBuffer().getLanguageMode().asynchronousSyntax, true);
  }

  // prepare() already mocks this scheduler. A second mock on the same
  // method restores the synchronous shim into the next test at teardown.
  async function captureWrites(action) {
    const writes = [];
    const update = lumine.views.updateDocument.mock;
    update.mockImplementation((fn) => writes.push(fn));
    try {
      await action();
    } finally {
      update.mockImplementation((fn) => fn());
    }
    return writes;
  }

  it("tracks a growing and shrinking word while syntax is pending without publishing old edits", async (t) => {
    await useWorker(t);
    const first = suggestions();
    release([{ text: "console" }, { text: "constant" }]);
    await first;
    const list = manager.suggestionList;
    const view = list.suggestionListElement;
    await globalThis.waitForFrames(
      () => view.element.isConnected && !view.element.hasAttribute("data-render-pending"),
    );
    const original = list.getSelectedItem();
    const row = view.selectedLi;
    const requests = [];
    t.mock.method(editor, "getScopeDescriptorsForBufferPositions", (_points, { signal }) => {
      const { promise, resolve } = Promise.withResolvers();
      requests.push({ signal, resolve });
      return promise;
    });
    const publish = t.mock.method(list, "changeItems");
    try {
      for (const prefix of ["co", "con", "co", "c"]) {
        if (prefix.length > editor.getText().length) await typeText(editor, prefix.at(-1));
        else await deleteText(editor);
        assert.equal(editor.getText(), prefix);
        assert.ok(row === view.selectedLi && row.isConnected, "retain the original selection");
        assert.equal(row.querySelector(".character-match").textContent, prefix);
        assert.equal(view.ol.children[1].querySelector(".character-match").textContent, prefix);
        assert.ok(list.getSelectedItem() === original, "keep the old request identity");
        assert.equal(original.replacementPrefix, "c");
      }
      assert.equal(publish.mock.callCount(), 0);
      assert.equal(requests.length, 4);
      assert.equal(await manager.confirm(original), false);
      assert.equal(editor.getText(), "c");
    } finally {
      manager.cancelSuggestions();
      for (const { resolve } of requests) resolve(null);
    }
    assert.ok(requests.every(({ signal }) => signal.aborted));
  });

  it("uses the displayed type for a buffer word without another worker round trip", async (t) => {
    await useWorker(t);
    registration.dispose();
    editor.setText("function console() {}\nc");
    editor.setCursorBufferPosition([1, 1]);
    await editor.whenGrammarSettled();
    const [scope] = await editor.getScopeDescriptorsForBufferPositions([[0, 10]]);
    const read = editor.scopeDescriptorForBufferPosition.bind(editor);
    t.mock.method(editor, "scopeDescriptorForBufferPosition", (point) =>
      point.row === 0 && point.column === 9 ? scope : read(point),
    );
    const lookup = t.mock.method(editor, "getScopeDescriptorsForBufferPositions");
    await suggestions();
    const word = manager.suggestionList.items.find((item) => item.text === "console");
    assert.equal(word?.type, "function");
    assert.ok(
      !lookup.mock.calls.some(({ arguments: [positions] }) =>
        positions.some((point) => point.row === 0 && point.column === 9),
      ),
      "known display metadata should not stall the word list",
    );
  });

  it("refreshes built-in word highlights through a reversal while preserving the original indices", async (t) => {
    await useWorker(t);
    registration.dispose();
    editor.setText("constant console\nc");
    editor.setCursorBufferPosition([1, 1]);
    await editor.whenGrammarSettled();
    await suggestions();
    const list = manager.suggestionList;
    const view = list.suggestionListElement;
    await globalThis.waitForFrames(
      () => view.element.isConnected && !view.element.hasAttribute("data-render-pending"),
    );
    const index = list.displayedItems.findIndex((item) => item.text === "console");
    assert.ok(index >= 0, "a real word from the buffer");
    const item = list.displayedItems[index];
    assert.deepEqual(item.characterMatchIndices, [0]);
    const row = view.rowAt(index);
    const pending = Promise.withResolvers();
    t.mock.method(editor, "getScopeDescriptorsForBufferPositions", () => pending.promise);
    try {
      for (const prefix of ["co", "con", "co", "c"]) {
        if (prefix.length > editor.getCursorBufferPosition().column)
          await typeText(editor, prefix.at(-1));
        else await deleteText(editor);
        assert.ok(view.rowAt(index) === row, "retain the same word");
        assert.equal(row.querySelector(".character-match").textContent, prefix);
        assert.deepEqual(item.characterMatchIndices, [0]);
        assert.equal(item.replacementPrefix, "c");
      }
    } finally {
      manager.cancelSuggestions();
      pending.resolve(null);
    }
  });

  it("leaves provider highlights alone and discards a pending write after closing", async (t) => {
    await useWorker(t);
    const first = suggestions();
    release([{ text: "console", characterMatchIndices: [2] }, { text: "constant" }]);
    await first;
    const list = manager.suggestionList;
    const view = list.suggestionListElement;
    await globalThis.waitForFrames(
      () => view.element.isConnected && !view.element.hasAttribute("data-render-pending"),
    );
    const pending = Promise.withResolvers();
    t.mock.method(editor, "getScopeDescriptorsForBufferPositions", () => pending.promise);
    await typeText(editor, "o");
    assert.equal(view.selectedLi.querySelector(".character-match").textContent, "n");
    assert.equal(view.rowAt(1).querySelector(".character-match").textContent, "co");
    const writes = await captureWrites(() => typeText(editor, "n"));
    manager.cancelSuggestions();
    const render = t.mock.method(view, "renderWord");
    for (const fn of writes) fn();
    pending.resolve(null);
    assert.equal(render.mock.callCount(), 0);
    assert.equal(list.isActive(), false);
  });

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
    globalThis.assertCalledWith(console.error, "Unable to confirm completion", error);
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
