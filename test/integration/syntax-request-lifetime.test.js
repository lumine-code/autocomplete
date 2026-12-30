const { describe, beforeEach, mock, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
beforeEach(require("../../spec/spec-helper").prepare);
const { typeText, deleteText } = require("../../spec/editor-input");

describe("Autocomplete syntax request lifetime", () => {
  let editor, manager, provider, registration, release, epoch, mode;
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
    provider = {
      scopeSelector: "*",
      inclusionPriority: 10,
      excludeLowerPriority: true,
      getSuggestions: () => new Promise((resolve) => (release = resolve)),
    };
    registration = pack.mainModule.consumeAutocomplete(provider);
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

  async function mixedList(t, seed = [{ text: "cap" }, { text: "console" }, { text: "cost" }]) {
    await useWorker(t);
    provider.filterSuggestions = true;
    const started = suggestions();
    release(seed);
    await started;
    const list = manager.suggestionList;
    const view = list.suggestionListElement;
    await globalThis.waitForFrames(
      () => view.element.isConnected && !view.element.hasAttribute("data-render-pending"),
      { description: "mixed list before a syntax request" },
    );
    const reads = [];
    t.mock.method(editor, "getScopeDescriptorsForBufferPositions", (_points, { signal }) => {
      const read = Promise.withResolvers();
      reads.push({ ...read, signal });
      return read.promise;
    });
    t.after(() => {
      for (const read of reads) read.resolve(null);
    });
    const preview = t.mock.fn(({ prefix }) => ({
      items: seed.filter(({ text }) => text.startsWith(prefix)),
      owns: (source) => source.fresh === true,
    }));
    provider.getSuggestionPreview = preview;
    const fresh = Promise.withResolvers();
    provider.getSuggestions = t.mock.fn(() => fresh.promise);
    provider.onDidInsertSuggestion = t.mock.fn();
    return { list, reads, view, fresh, preview };
  }

  it("narrows a mixed list before syntax and confirms only the new provider item", async (t) => {
    const { list, reads, view, fresh, preview } = await mixedList(t);
    const overlay = list.overlayDecoration;
    await typeText(editor, "o");
    const selected = list.getSelectedItem();
    assert.equal(selected.text, "console");
    assert.equal(selected.replacementPrefix, "co");
    assert.equal(view.selectedLi.querySelector(".character-match").textContent, "co");
    await typeText(editor, "n");
    assert.equal(reads[0].signal.aborted, true);
    assert.equal(list.items.length, 1);
    assert.equal(list.getSelectedItem().replacementPrefix, "con");
    assert.equal(await manager.confirm(selected), false);
    await deleteText(editor);
    assert.equal(list.items.length, 2);
    assert.ok(overlay === list.overlayDecoration, "keep the member popup mounted");
    assert.equal(preview.mock.callCount(), 3);
    assert.equal(provider.getSuggestions.mock.callCount(), 0);
    const pending = manager.confirm(list.getSelectedItem());
    const finished = manager.currentSuggestionsPromise;
    assert.equal(editor.getText(), "co");
    for (const read of reads) read.resolve([editor.getRootScopeDescriptor()]);
    await globalThis.flushMicrotasks(10);
    assert.equal(provider.getSuggestions.mock.callCount(), 1);
    assert.equal(editor.getText(), "co");
    fresh.resolve([{ text: "co" }, { text: "console", fresh: true }]);
    await finished;
    assert.equal(await pending, true);
    assert.equal(editor.getText(), "console");
    assert.equal(provider.onDidInsertSuggestion.mock.calls[0].arguments[0].suggestion.fresh, true);
    editor.undo();
    assert.equal(editor.getText(), "co");
  });

  for (const reason of ["cancel", "unregister", "scope", "ownership", "prefix"]) {
    it(`rejects early confirmation after a change of ${reason}`, async (t) => {
      const { list, reads, fresh } = await mixedList(t);
      await typeText(editor, "o");
      const finished = manager.currentSuggestionsPromise;
      const selected = list.getSelectedItem();
      assert.equal(selected.replacementPrefix, "co");
      const pending = manager.confirm(selected);
      if (reason === "cancel") manager.cancelSuggestions();
      if (reason === "unregister") registration.dispose();
      if (reason === "prefix") t.mock.method(manager, "getPrefix", () => "o");
      reads[0].resolve(reason === "scope" ? null : [editor.getRootScopeDescriptor()]);
      fresh.resolve([{ text: "console", fresh: reason !== "ownership" }]);
      await finished;
      assert.equal(await pending, false);
      if (reason === "scope") assert.equal(list.isActive(), false);
      assert.equal(provider.onDidInsertSuggestion.mock.callCount(), 0);
      assert.equal(editor.getText(), "co");
    });
  }

  it("rejects a mismatched preview label and a response cancelled by its own provider", async (t) => {
    const { list, reads, preview } = await mixedList(t);
    const original = list.getSelectedItem();
    preview.mock.mockImplementation(() => ({
      items: [{ text: "console", displayText: "cost" }],
      owns: () => true,
    }));
    await typeText(editor, "o");
    assert.ok(original === list.getSelectedItem(), "a different display word cannot be confirmed");
    preview.mock.mockImplementation(() => {
      manager.cancelSuggestions();
      return { items: [{ text: "console" }], owns: () => true };
    });
    await typeText(editor, "n");
    assert.equal(preview.mock.callCount(), 2);
    for (const read of reads) read.resolve(null);
    assert.equal(list.isActive(), false);
  });

  it("withdraws an excluded provider while the new scope waits for another result", async (t) => {
    const { list, reads, fresh } = await mixedList(t);
    await typeText(editor, "o");
    const finished = manager.currentSuggestionsPromise;
    const pending = manager.confirm(list.getSelectedItem());
    const next = { getSuggestions: () => fresh.promise };
    t.mock.method(manager.providerManager, "applicableProviders", () => [next]);
    reads[0].resolve([editor.getRootScopeDescriptor()]);
    await globalThis.flushMicrotasks(10);
    assert.equal(list.isActive(), false);
    assert.equal(await pending, false);
    fresh.resolve([{ text: "construct" }]);
    await finished;
    assert.equal(list.isActive(), true);
    assert.equal(list.getSelectedItem().text, "construct");
    assert.equal(editor.getText(), "co");
  });

  it("narrows past an obsolete snippet and accepts a verified word without redrawing it", async (t) => {
    const snippets = {
      scopeSelector: "*",
      inclusionPriority: 10,
      suggestionPriority: 0,
      filterSuggestions: true,
      getSuggestions: t.mock.fn(() => [{ text: "cd", type: "snippet" }]),
    };
    const lease = manager.providerManager.registerProvider(snippets);
    try {
      const { list, reads, fresh, view } = await mixedList(t);
      assert.equal(list.items.length, 4);
      const overlay = list.overlayDecoration;
      await typeText(editor, "o");
      assert.equal(list.getSelectedItem().replacementPrefix, "co");
      assert.equal(view.selectedLi.querySelector(".character-match").textContent, "co");
      assert.ok(overlay === list.overlayDecoration, "retain the same overlay");
      assert.equal(snippets.getSuggestions.mock.callCount(), 1);
      const pending = manager.confirm(list.getSelectedItem());
      const finished = manager.currentSuggestionsPromise;
      const render = t.mock.method(manager, "showSuggestionList");
      const details = (provider.getSuggestionDetailsOnSelect = t.mock.fn());
      reads[0].resolve([editor.getRootScopeDescriptor()]);
      await globalThis.flushMicrotasks(12);
      assert.equal(snippets.getSuggestions.mock.callCount(), 2);
      assert.equal(editor.getText(), "co");
      fresh.resolve([{ text: "console", fresh: true, detailsAreInformational: true }]);
      await finished;
      assert.equal(await pending, true);
      assert.equal(render.mock.callCount(), 0);
      assert.equal(details.mock.callCount(), 0);
      assert.equal(provider.onDidInsertSuggestion.mock.callCount(), 1);
      assert.equal(list.isActive(), false);
      assert.equal(editor.getText(), "console");
      editor.undo();
      assert.equal(editor.getText(), "co");
    } finally {
      lease.dispose();
    }
  });

  it("accepts a verified publication while its provider is still streaming", async (t) => {
    const { list, reads, fresh } = await mixedList(t);
    const word = { text: "console", fresh: true, detailsAreInformational: true };
    let signal;
    provider.getSuggestions = (request) => {
      signal = request.signal;
      request.publishSuggestions([word]);
      return fresh.promise;
    };
    await typeText(editor, "o");
    const render = t.mock.method(manager, "showSuggestionList");
    const pending = manager.confirm(list.getSelectedItem());
    const finished = manager.currentSuggestionsPromise;
    try {
      reads[0].resolve([editor.getRootScopeDescriptor()]);
      await globalThis.flushMicrotasks(24);
      assert.equal(editor.getText(), "console");
      assert.equal(signal.aborted, true);
      assert.equal(await pending, true);
      assert.equal(render.mock.callCount(), 0);
    } finally {
      fresh.resolve([{ ...word, text: "cost" }]);
      await finished;
    }
    assert.equal(provider.onDidInsertSuggestion.mock.callCount(), 1);
    assert.equal(list.isActive(), false);
    assert.equal(editor.getText(), "console");
  });

  it("publishes the new rows when selection moves during the final ownership check", async (t) => {
    const { list, reads, fresh, preview } = await mixedList(t);
    const rows = [{ text: "console" }, { text: "cost" }];
    let move = true;
    preview.mock.mockImplementation(() => ({
      items: rows,
      owns(source) {
        if (move) {
          move = false;
          queueMicrotask(() => list.setSelectedIndex(1));
        }
        return source.fresh;
      },
    }));
    await typeText(editor, "o");
    const pending = manager.confirm(list.getSelectedItem());
    const finished = manager.currentSuggestionsPromise;
    reads[0].resolve([editor.getRootScopeDescriptor()]);
    fresh.resolve(rows.map((item) => ({ ...item, fresh: true, detailsAreInformational: true })));
    await finished;
    assert.equal(await pending, false);
    assert.equal(editor.getText(), "co");
    assert.equal(list.getSelectedItem().text, "cost");
    assert.equal(list.getSelectedItem().fresh, true);
    assert.equal(await manager.confirm(list.getSelectedItem()), true);
    assert.equal(editor.getText(), "cost");
  });

  for (const [kind, filterSuggestions, item] of [
    ["matching word", true, { text: "color" }],
    ["matching filter text", true, { text: "cd", filterText: "copy" }],
    [
      "custom range",
      true,
      {
        text: "cd",
        ranges: [
          [
            [0, 0],
            [0, 1],
          ],
        ],
      },
    ],
    ["unfiltered answer", false, { text: "cd" }],
  ]) {
    it(`keeps another provider's ${kind} while syntax is pending`, async (t) => {
      const lease = manager.providerManager.registerProvider({
        scopeSelector: "*",
        inclusionPriority: 10,
        suggestionPriority: 0,
        filterSuggestions,
        getSuggestions: () => [item],
      });
      try {
        const { list, reads, preview } = await mixedList(t);
        assert.equal(list.items.length, 4);
        const items = list.items;
        await typeText(editor, "o");
        assert.equal(preview.mock.callCount(), 0);
        assert.ok(items === list.items, "the other result can still apply");
        reads[0].resolve(null);
        await manager.currentSuggestionsPromise;
      } finally {
        lease.dispose();
      }
    });
  }

  it("keeps other servers' results when the provider combines two sessions", async (t) => {
    const { list, reads, preview } = await mixedList(t, [
      { text: "cap", _lspSession: {} },
      { text: "console", _lspSession: {} },
    ]);
    await typeText(editor, "o");
    assert.equal(preview.mock.callCount(), 0);
    assert.equal(list.items.length, 2);
    reads[0].resolve(null);
    await manager.currentSuggestionsPromise;
  });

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

  async function changingWords(t, suffix = "") {
    await useWorker(t);
    if (suffix) {
      editor.setText("c" + suffix);
      editor.setCursorBufferPosition([0, 1]);
      await editor.whenGrammarSettled();
    }
    const calls = [];
    provider.getSuggestions = ({ prefix, scopeDescriptor }) => {
      calls.push({ prefix, scopeDescriptor });
      return [{ text: prefix + "Option" + calls.length }];
    };
    const read = t.mock.method(editor, "getScopeDescriptorsForBufferPositions");
    const find = t.mock.method(manager, "findSuggestions");
    await manager.activateSuggestionList(editor, true);
    assert.equal(manager.suggestionList.getSelectedItem().text, "cOption1");
    // The provider promises can settle before the model publishes its rows.
    return { calls, read, published: () => find.mock.calls.at(-1).result };
  }

  it("starts syntax history on the first visible answer after an empty result", async (t) => {
    await useWorker(t);
    const history = require("../../lib/word-scope-history");
    const record = t.mock.method(history, "record");
    const read = t.mock.method(editor, "getScopeDescriptorsForBufferPositions");
    const find = t.mock.method(manager, "findSuggestions");
    provider.getSuggestions = ({ prefix }) => (prefix === "co" ? [] : [{ text: prefix + "Item" }]);
    lumine.config.set("autocomplete.enableAutoActivation", true);
    for (const letter of ["o", "n", "s"]) {
      await typeText(editor, letter);
      await find.mock.calls.at(-1).result;
      if (letter === "o") {
        assert.equal(manager.suggestionList.isActive(), false);
        assert.equal(record.mock.callCount(), 0);
      }
    }
    await deleteText(editor);
    await find.mock.calls.at(-1).result;
    assert.equal(manager.suggestionList.getSelectedItem().text, "conItem");
    assert.equal(read.mock.callCount(), 3);
  });

  it("reuses exact syntax on Backspace but obtains fresh words and edits", async (t) => {
    const { calls, read, published } = await changingWords(t);
    const list = manager.suggestionList;
    const initial = list.getSelectedItem();
    const overlay = list.overlayDecoration;
    for (const letter of ["o", "n"]) {
      await typeText(editor, letter);
      await published();
    }
    assert.equal(read.mock.callCount(), 3);
    for (const prefix of ["co", "c"]) {
      await deleteText(editor);
      await published();
      assert.equal(calls.at(-1).prefix, prefix);
      assert.ok(
        calls.at(-1).scopeDescriptor === calls[prefix.length - 1].scopeDescriptor,
        "same syntax",
      );
      assert.equal(list.getSelectedItem().text, prefix + "Option" + calls.length);
      assert.ok(list.overlayDecoration === overlay, "keep the popup mounted");
    }
    assert.equal(read.mock.callCount(), 3);
    assert.equal(calls.length, 5);
    assert.equal(await manager.confirm(initial), false);
    assert.equal(await manager.confirm(list.getSelectedItem()), true);
    assert.equal(editor.getText(), "cOption5");
    editor.undo();
    assert.equal(editor.getText(), "c");
  });

  it("does not restore the opening scope across a configuration change while the provider waits", async (t) => {
    await useWorker(t);
    const read = t.mock.method(editor, "getScopeDescriptorsForBufferPositions");
    const find = t.mock.method(manager, "findSuggestions");
    const opening = manager.activateSuggestionList(editor, true);
    await globalThis.waitForFrames(() => !!release, {
      description: "provider waiting for its first result",
    });
    lumine.config.set("autocomplete.similarSuggestionRemoval", "none");
    release([{ text: "console" }]);
    await opening;
    assert.ok(manager.suggestionList.isActive(), "show the current answer");
    provider.getSuggestions = () => [{ text: "console" }];
    await typeText(editor, "o");
    await find.mock.calls.at(-1).result;
    await deleteText(editor);
    await find.mock.calls.at(-1).result;
    assert.equal(read.mock.callCount(), 3);
  });

  it("tracks inverses across a cancelled scope without inventing its answer", async (t) => {
    const { calls, read, published } = await changingWords(t);
    const pending = Promise.withResolvers();
    read.mock.mockImplementationOnce(() => pending.promise);
    try {
      await typeText(editor, "o");
      await typeText(editor, "n");
      await published();
      await deleteText(editor);
      await published();
      assert.equal(read.mock.callCount(), 4, "the cancelled co request has no saved scope");
      await deleteText(editor);
      await published();
      assert.equal(read.mock.callCount(), 4, "c was measured before both insertions");
      assert.deepEqual(
        calls.map(({ prefix }) => prefix),
        ["c", "con", "co", "c"],
      );
    } finally {
      pending.resolve(null);
    }
  });

  it("can cancel a restored scope before it requests any words", async (t) => {
    const { calls, read, published } = await changingWords(t);
    await typeText(editor, "o");
    await published();
    const subscription = editor.onDidSettleTextInput(() => manager.cancelSuggestions());
    try {
      await deleteText(editor);
      await published();
      assert.equal(read.mock.callCount(), 2);
      assert.equal(calls.length, 2);
      assert.equal(manager.suggestionList.isActive(), false);
    } finally {
      subscription.dispose();
    }
  });

  for (const change of ["configuration", "epoch", "forward deletion", "replacement", "close"]) {
    it(`requires fresh syntax after ${change}`, async (t) => {
      const { read, published } = await changingWords(t, change === "forward deletion" ? "a" : "");
      await typeText(editor, "o");
      await published();
      if (change === "configuration")
        lumine.config.set("autocomplete.similarSuggestionRemoval", "none");
      if (change === "epoch") {
        const worker = editor.getBuffer().getLanguageMode();
        const previous = worker.getSyntaxRequestEpoch();
        t.mock.method(worker, "getSyntaxRequestEpoch", () => previous + "-changed");
      }
      if (change === "forward deletion") {
        await deleteText(editor, "delete");
        await published();
        await deleteText(editor);
      } else if (change === "replacement") {
        await editor.dispatchTextInput({ kind: "insert", text: "a" }, () => {
          editor.setSelectedBufferRange([
            [0, 1],
            [0, 2],
          ]);
          editor.insertText("a");
        });
        await published();
        await deleteText(editor);
      } else {
        if (change === "close") {
          manager.cancelSuggestions();
          await manager.activateSuggestionList(editor, true);
        }
        await deleteText(editor);
      }
      await published();
      assert.equal(editor.getText(), "c");
      assert.equal(read.mock.callCount(), ["configuration", "epoch"].includes(change) ? 3 : 4);
    });
  }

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
    lumine.config.set("autocomplete.commitCharacters", true);
    const opening = suggestions();
    release([{ text: "console", commitCharacters: ["("] }]);
    await opening;
    assert.ok(manager.suggestionList.isActive(), "commit characters need a visible suggestion");
    const error = new Error("Snippet preparation failed");
    const rejected = Promise.reject(error);
    // Keep the baseline run observable without letting its unowned rejection
    // abort the suite before the missing event-boundary handler is asserted.
    void rejected.catch(() => {});
    mock.method(console, "error", () => {});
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
