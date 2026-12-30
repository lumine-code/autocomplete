const { describe, mock, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
beforeEach(require("../../spec/spec-helper").prepare);
const { conditionPromise } = require("../../spec/spec-helper");

describe("Incremental completion provider publication", () => {
  let editor, main, manager, registrations, gates, requests;
  const deferred = () => {
    const gate = Promise.withResolvers();
    gates.push(gate);
    return gate;
  };
  const provider = (getSuggestions, options = {}) => {
    const value = {
      scopeSelector: "*",
      inclusionPriority: 10,
      excludeLowerPriority: true,
      suggestionPriority: 1,
      getSuggestions: mock.fn(getSuggestions),
      ...options,
    };
    registrations.push(main.consumeAutocomplete(value));
    return value;
  };
  const request = (activatedManually = false, prefix = "a") => {
    manager.shouldDisplaySuggestions = true;
    const promise = manager.getSuggestionsFromProviders({
      editor,
      bufferPosition: editor.getCursorBufferPosition(),
      scopeDescriptor: editor.getRootScopeDescriptor(),
      prefix,
      legacyPrefix: prefix,
      activatedManually,
    });
    requests.push(promise);
    void promise.catch(() => {});
    return promise;
  };
  const visible = (text) =>
    conditionPromise(
      () =>
        manager.suggestionList.isActive() &&
        manager.suggestionList.items?.some((item) => item.text === text),
    );

  beforeEach(async () => {
    const textGrammarPackage = await lumine.packages.activatePackage("language-text");
    await textGrammarPackage.resourceLoadPromise;

    registrations = [];
    gates = [];
    requests = [];
    lumine.config.set("autocomplete.enableAutoActivation", false);
    lumine.config.set("autocomplete.enableAutoConfirmSingleSuggestion", false);
    lumine.config.set("autocomplete.similarSuggestionRemoval", "none");
    globalThis.attachToDOM(lumine.views.getView(lumine.workspace));
    editor = await lumine.workspace.open();
    editor.setText("a");
    editor.setCursorBufferPosition([0, 1]);
    main = (await lumine.packages.activatePackage("autocomplete")).mainModule;
    manager = main.autocompleteManager;
    await manager.prepareCompletion();
    lumine.views.getView(editor).focus();
    manager.cancelSuggestions();
  });
  afterEach(async () => {
    manager.cancelSuggestions();
    for (const gate of gates) gate.resolve([]);
    await Promise.allSettled(requests);
    for (const registration of registrations) registration.dispose();
    editor.destroy();
  });

  async function beginRefinement(t, previous = ["alpha", "atlas"]) {
    const reply = deferred();
    const details = t.mock.fn(() => null);
    const inserted = t.mock.fn();
    const list = manager.suggestionList;
    provider(
      ({ prefix, refineSuggestions }) => {
        if (prefix === "a")
          return previous.map((word) =>
            typeof word === "string" ? { text: word, source: 1 } : word,
          );
        refineSuggestions((item) => item.source === 1);
        return reply.promise;
      },
      {
        filterSuggestions: true,
        getSuggestionDetailsOnSelect: details,
        onDidInsertSuggestion: inserted,
      },
    );
    await request();
    details.mock.resetCalls();
    t.mock.method(manager, "requestNewSuggestions", () => {});
    require("../../spec/editor-input").typeText(editor, "l");
    const result = request(false, "al");
    await globalThis.flushMicrotasks(8);
    return { list, reply, result, details, inserted };
  }

  it("previews a growing prefix and confirms only the new source", async (t) => {
    const { list, reply, result, details, inserted } = await beginRefinement(t, ["alpha", "axe"]);
    assert.deepEqual(
      list.items.map((row) => row.text),
      ["alpha"],
    );
    const word = list.getSelectedItem();
    assert.equal(word.replacementPrefix, "al");
    assert.equal(details.mock.callCount(), 0);
    const pending = manager.confirm(word);
    assert.equal(await manager.confirm(word), false);
    assert.equal(editor.getText(), "al");
    const fresh = { text: "alpha", source: 1, version: 2 };
    // Pressing Enter chose the default row, even if a better match arrives.
    reply.resolve([{ text: "al", source: 1 }, fresh]);
    await result;
    assert.equal(await pending, true);
    assert.equal(editor.getText(), "alpha");
    assert.equal(inserted.mock.callCount(), 1);
    assert.equal(inserted.mock.calls[0].arguments[0].suggestion.version, 2);
    editor.undo();
    assert.equal(editor.getText(), "al");
  });

  it("keeps a member's preselection and code block while waiting for the same session", async (t) => {
    // Let the browser render the preview before the replacement arrives.
    lumine.views.readDocument.mock?.restore();
    lumine.views.updateDocument.mock?.restore();
    editor.getElement().setUpdatedSynchronously(false);
    const reply = deferred();
    const session = {};
    const details = t.mock.fn((item) => ({
      ...item,
      descriptionMarkdown: "Member documentation.\n\n```js\nalpine()\n```",
      descriptionMoreURL: item.url,
    }));
    const rows = (url) => [
      { text: "alpha", sortText: "1", _lspSession: session },
      {
        text: "alpine",
        sortText: "2",
        preselect: true,
        _lspSession: session,
        url,
      },
    ];
    provider(
      ({ prefix, refineSuggestions }) => {
        if (prefix === "a") return rows("https://example.com/old");
        refineSuggestions((item) => item._lspSession === session);
        return reply.promise;
      },
      { filterSuggestions: true, getSuggestionDetailsOnSelect: details },
    );
    await request();
    const list = manager.suggestionList;
    const view = list.suggestionListElement;
    const code = () => view.descriptionContent.querySelector("lumine-text-editor");
    await globalThis.waitForFrames(
      () => code()?.isConnected && !view.element.hasAttribute("data-render-pending"),
      { description: "first rendered member documentation" },
    );
    const original = code();
    assert.equal(list.getSelectedItem().text, "alpine");
    assert.equal(manager.descriptionLink(editor)?.href, "https://example.com/old");
    details.mock.resetCalls();
    t.mock.method(manager, "requestNewSuggestions", () => {});
    require("../../spec/editor-input").typeText(editor, "l");
    const pending = request(false, "al");
    await globalThis.waitForFrames(
      () => view.selectedLi?.querySelector(".character-match")?.textContent === "al",
      { description: "preview of the longer prefix" },
    );
    for (let frame = 0; frame < 2; frame++) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      assert.equal(list.getSelectedItem().text, "alpine");
      assert.equal(list.getSelectedItem().descriptionMoreURL, undefined);
      assert.ok(code() === original && original.isConnected, "preserve the member code block");
      assert.ok(!manager.descriptionLink(editor), "the previous member link must stay inactive");
      assert.equal(view.descriptionContainer.inert, true);
      assert.equal(details.mock.callCount(), 0);
    }

    reply.resolve(rows("https://example.com/new"));
    await pending;
    await globalThis.waitForFrames(
      () => manager.descriptionLink(editor)?.href === "https://example.com/new",
      { description: "fresh member link" },
    );
    assert.equal(list.getSelectedItem().text, "alpine");
    assert.equal(details.mock.callCount(), 1);
    assert.ok(code() === original && original.isConnected, "reuse the unchanged documentation");
  });

  for (const reason of ["withdrawal", "failure"]) {
    it(`retires a preview on provider ${reason} without waiting for a sibling`, async (t) => {
      const sibling = deferred();
      provider(({ prefix }) => (prefix === "a" ? [] : sibling.promise));
      const { list, reply, result, inserted } = await beginRefinement(t);
      const choice = list.getSelectedItem();
      assert.equal(choice.replacementPrefix, "al");
      const settled = t.mock.fn();
      const confirmation = manager.confirm(choice).then(settled);
      const report = t.mock.method(console, "error", () => {});
      const error = new Error("Member request failed");
      if (reason === "failure") reply.reject(error);
      else reply.resolve([]);
      await globalThis.flushMicrotasks(24);
      assert.equal(settled.mock.callCount(), 1);
      await confirmation;
      globalThis.assertCalledWith(settled, false);
      assert.equal(list.getSelectedItem(), undefined);
      assert.equal(editor.getText(), "al");
      assert.equal(inserted.mock.callCount(), 0);

      sibling.resolve([{ text: "aloe" }]);
      await result;
      assert.equal(list.isActive(), true);
      assert.equal(list.getSelectedItem().text, "aloe");
      if (reason === "failure")
        globalThis.assertCalledWith(report, "Unable to read completion provider", error);
    });
  }

  for (const reason of [
    "cancel",
    "move",
    "move and return",
    "edit",
    "withdraw",
    "overload",
    "edit range",
    "replacement prefix",
    "other source",
  ]) {
    it(`cannot apply a provisional word after ${reason}`, async (t) => {
      const { list, reply, result, inserted } = await beginRefinement(t);
      const word = list.getSelectedItem();
      assert.equal(word.replacementPrefix, "al");
      const pending = manager.confirm(word);
      const fresh = { text: word.text, source: 1 };
      if (reason === "cancel") list.cancel();
      if (reason === "move") list.setSelectedIndex(1);
      if (reason === "move and return") {
        list.setSelectedIndex(1);
        list.setSelectedIndex(0);
      }
      if (reason === "edit") editor.insertText("x");
      if (reason === "replacement prefix") fresh.replacementPrefix = "";
      if (reason === "edit range")
        fresh.textEdit = {
          range: [
            [0, 0],
            [0, 2],
          ],
          newText: "wrong",
        };
      if (reason === "other source") fresh.source = 2;
      reply.resolve(
        reason === "withdraw" ? [] : reason === "overload" ? [fresh, { ...fresh }] : [fresh],
      );
      await result;
      assert.equal(await pending, false);
      assert.equal(editor.getText(), reason === "edit" ? "alx" : "al");
      assert.equal(inserted.mock.callCount(), 0);
    });
  }

  it("reverses a preview on Backspace and confirms only the new server result", async (t) => {
    const { typeText, deleteText } = require("../../spec/editor-input");
    const extended = deferred();
    const shortened = deferred();
    const inserted = t.mock.fn();
    let turn = 0;
    provider(
      ({ refineSuggestions }) => {
        if (turn++ === 0) return [{ text: "alpha" }, { text: "axe" }];
        refineSuggestions(() => true);
        return turn === 2 ? extended.promise : shortened.promise;
      },
      { filterSuggestions: true, onDidInsertSuggestion: inserted },
    );
    await request();
    t.mock.method(manager, "requestNewSuggestions", () => {});
    const list = manager.suggestionList;
    const view = list.suggestionListElement;
    const first = view.selectedLi;
    typeText(editor, "l");
    const pending = request(false, "al");
    await globalThis.flushMicrotasks(8);
    assert.equal(first.querySelector(".character-match").textContent, "al");
    deleteText(editor);
    const refresh = request(false, "a");
    await globalThis.flushMicrotasks(8);
    assert.ok(view.selectedLi === first, "retain the same option through reversal");
    assert.equal(first.querySelector(".character-match").textContent, "a");
    assert.equal(list.items.length, 1);
    const confirmation = manager.confirm(list.getSelectedItem());
    extended.resolve([{ text: "alpha", version: 1 }]);
    await pending;
    assert.equal(editor.getText(), "a");
    shortened.resolve([{ text: "axe" }, { text: "alpha", version: 2 }]);
    await refresh;
    assert.equal(await confirmation, true);
    assert.equal(editor.getText(), "alpha");
    assert.equal(inserted.mock.calls[0].arguments[0].suggestion.version, 2);
    editor.undo();
    assert.equal(editor.getText(), "a");
  });

  it("does not preview a shorter prefix at a different word start", async (t) => {
    const { typeText } = require("../../spec/editor-input");
    const reply = deferred();
    let initial = true;
    provider(
      ({ refineSuggestions }) => {
        if (initial) return [{ text: "alpha" }];
        refineSuggestions(() => true);
        return reply.promise;
      },
      { filterSuggestions: true },
    );
    typeText(editor, "l");
    await request(false, "al");
    initial = false;
    t.mock.method(manager, "requestNewSuggestions", () => {});
    typeText(editor, "a");
    const pending = request(false, "a");
    await globalThis.flushMicrotasks(8);
    assert.equal(manager.suggestionList.getSelectedItem().replacementPrefix, "al");
    reply.resolve([{ text: "another" }]);
    await pending;
    assert.equal(manager.suggestionList.getSelectedItem().text, "another");
  });

  it("keeps a confirmed preview while a different provider publishes first", async (t) => {
    const other = deferred();
    provider(({ prefix }) => (prefix === "a" ? [] : other.promise), { suggestionPriority: 20 });
    const { list, reply, result, inserted } = await beginRefinement(t, ["alpha", "axe"]);
    const choice = list.getSelectedItem();
    assert.equal(choice.replacementPrefix, "al");
    const pending = manager.confirm(choice);
    other.resolve([{ text: "aloe" }]);
    await visible("aloe");
    assert.ok(list.getSelectedItem() === choice, "A second provider cannot take the choice");
    reply.resolve([{ text: "alpha", source: 1, version: 2 }]);
    await result;
    assert.equal(await pending, true);
    assert.equal(editor.getText(), "alpha");
    assert.equal(inserted.mock.callCount(), 1);
  });

  it("can confirm a new choice after moving away from a pending confirmation", async (t) => {
    const { list, reply, result, inserted } = await beginRefinement(t, ["alpha", "alpine"]);
    const first = manager.confirm(list.getSelectedItem());
    list.setSelectedIndex(1);
    const word = list.getSelectedItem();
    const second = manager.confirm(word);
    assert.equal(await first, false);
    reply.resolve([
      { text: "alpha", source: 1 },
      { text: "alpine", source: 1 },
    ]);
    await result;
    assert.equal(await second, true);
    assert.equal(editor.getText(), word.text);
    assert.equal(inserted.mock.callCount(), 1);
  });

  it("leaves a list with edits intact until its real replacement arrives", async (t) => {
    const { list, result, reply } = await beginRefinement(t, [
      {
        text: "alpha",
        source: 1,
        additionalTextEdits: [
          {
            range: [
              [0, 0],
              [0, 0],
            ],
            newText: "import ",
          },
        ],
      },
    ]);
    assert.equal(list.getSelectedItem().replacementPrefix, "a");
    reply.resolve([{ text: "alpha", source: 1 }]);
    await result;
    assert.equal(list.getSelectedItem().replacementPrefix, "al");
  });

  it("retains a choice made during preview when a server inserts a higher-ranked match", async (t) => {
    const { list, result, reply, details } = await beginRefinement(t, ["alpha", "alpine", "axe"]);
    assert.equal(list.items.length, 2);
    list.setSelectedIndex(1);
    const selected = list.getSelectedItem().text;
    assert.equal(details.mock.callCount(), 0);
    reply.resolve([
      { text: "al", source: 1 },
      { text: "alpha", source: 1 },
      { text: "alpine", source: 1 },
    ]);
    await result;
    assert.equal(list.getSelectedItem().text, selected);
    assert.ok(list.hasExplicitSelection());
    assert.equal(details.mock.calls.at(-1).arguments[0].text, selected);
  });

  it("shows ready words without waiting for a higher-priority provider and then keeps provider order", async () => {
    const slow = deferred();
    provider(() => slow.promise, { suggestionPriority: 20 });
    provider(() => [{ text: "alpha" }]);
    let finished = false;
    const pending = request().then(() => {
      finished = true;
    });
    await visible("alpha");
    assert.equal(finished, false);
    assert.deepEqual(
      manager.suggestionList.items.map((item) => item.text),
      ["alpha"],
    );
    slow.resolve([{ text: "atlas" }]);
    await pending;
    assert.deepEqual(
      manager.suggestionList.items.map((item) => item.text),
      ["atlas", "alpha"],
    );
    assert.equal(manager.suggestionAbortController, null);
  });

  it("displays a provider's cumulative updates while its final list is pending", async () => {
    const slow = deferred();
    const alpha = { text: "alpha" };
    const atlas = { text: "atlas" };
    const source = provider(({ publishSuggestions }) => {
      publishSuggestions([alpha]);
      return slow.promise;
    });
    const pending = request();
    await visible("alpha");
    const initial = manager.suggestionList.items[0];
    const { publishSuggestions } = source.getSuggestions.mock.calls.at(-1).arguments[0];
    publishSuggestions([atlas]);
    await visible("atlas");
    assert.deepEqual(
      manager.suggestionList.items.map(({ text }) => text),
      ["atlas"],
    );
    slow.resolve([alpha, atlas]);
    await pending;
    assert.ok(manager.suggestionList.items[0] === initial, "reused source keeps its identity");
    assert.deepEqual(
      manager.suggestionList.items.map(({ text }) => text),
      ["alpha", "atlas"],
    );
  });

  it("keeps source identity, order and fresh labels across repeated final responses", async () => {
    lumine.config.set("autocomplete.maxSuggestions", 2);
    const first = Object.freeze({ id: 0, text: "archive", sortText: "2" });
    const second = Object.freeze({ id: "0", text: "align", sortText: "1" });
    const reused = { text: "atlas", sortText: "3" };
    const another = { ...reused };
    const results = Object.freeze([
      first,
      second,
      { id: 0, text: "attempt", sortText: "0" },
      reused,
      reused,
      another,
    ]);
    const details = mock.fn(() => null);
    provider(() => results, { filterSuggestions: true, getSuggestionDetailsOnSelect: details });
    await request();
    const list = manager.suggestionList;
    const texts = () => list.items.map((item) => item.text);
    assert.deepEqual(texts(), ["align", "archive", "atlas", "atlas"]);
    assert.equal(list.displayedItems.length, 2);
    assert.ok(details.mock.calls[0].arguments[0] === second);
    const snapshot = list.items[2];
    assert.ok(Object.isFrozen(snapshot) && snapshot !== reused);
    lumine.config.set("autocomplete.maxSuggestions", 4);
    list.setSelectedIndex(2);
    assert.ok(details.mock.calls.at(-1).arguments[0] === reused);
    assert.equal(
      list.suggestionListElement.selectedLi.querySelector(".character-match").textContent,
      "a",
    );
    reused.text = "alarm";
    assert.equal(snapshot.text, "atlas");
    await request();
    assert.deepEqual(texts(), ["align", "archive", "alarm", "atlas"]);
    list.setSelectedIndex(3);
    assert.ok(details.mock.calls.at(-1).arguments[0] === another);
    assert.equal("replacementPrefix" in reused, false);
  });

  it("updates a frozen standalone edit and keeps its selection by provider id", async () => {
    const slow = deferred();
    const edit = Object.freeze({
      id: "edit",
      displayText: "alpha",
      textEdit: Object.freeze({
        range: [
          [0, 0],
          [0, 1],
        ],
        newText: "",
      }),
    });
    const source = provider(
      ({ publishSuggestions }) => {
        publishSuggestions(Object.freeze([edit, { text: "atlas" }]));
        return slow.promise;
      },
      { filterSuggestions: true },
    );
    const pending = request();
    await visible("atlas");
    const list = manager.suggestionList;
    list.setSelectedIndex(list.displayedItems.findIndex(({ id }) => id === "edit"));
    const { publishSuggestions } = source.getSuggestions.mock.calls.at(-1).arguments[0];
    publishSuggestions([{ text: "atlas" }, { ...edit, displayText: "alpine" }]);
    await conditionPromise(() => list.getSelectedItem()?.displayText === "alpine");
    assert.equal(list.hasExplicitSelection(), true);
    assert.equal(list.getSelectedItem().textEdit.newText, "");
    assert.equal("provider" in edit, false);
    slow.resolve(null);
    await pending;
  });

  it("retains same-label items whose additional edits differ", async () => {
    lumine.config.set("autocomplete.similarSuggestionRemoval", "textOrSnippet");
    provider(() =>
      ["one", "two"].map((module) => ({
        text: "alpha",
        displayText: "alpha",
        additionalTextEdits: [
          {
            range: [
              [0, 0],
              [0, 0],
            ],
            newText: `import ${module}\n`,
          },
        ],
      })),
    );
    await request();
    assert.deepEqual(
      manager.suggestionList.items.map((item) => item.additionalTextEdits[0].newText),
      ["import one\n", "import two\n"],
    );
  });

  it("finishes a request when a pending provider registration disappears", async () => {
    const slow = deferred();
    provider(() => [{ text: "alpha" }]);
    const disconnected = provider(() => slow.promise);
    const pending = request();
    await visible("alpha");
    const { signal } = disconnected.getSuggestions.mock.calls.at(-1).arguments[0];
    registrations.at(-1).dispose();
    await pending;
    assert.equal(signal.aborted, true);
    assert.deepEqual(
      manager.suggestionList.items.map(({ text }) => text),
      ["alpha"],
    );
  });

  it("cannot republish ready rows from a disconnected provider", async () => {
    const slow = deferred();
    provider(() => [{ text: "alpha" }]);
    provider(() => slow.promise);
    const pending = request();
    await visible("alpha");
    registrations[0].dispose();
    slow.resolve([{ text: "atlas" }]);
    await pending;
    assert.deepEqual(
      manager.suggestionList.items.map(({ text }) => text),
      ["atlas"],
    );
  });

  it("supplies a trigger character only to providers that declared it", async () => {
    const triggered = provider(() => [{ text: "alpha" }], { triggerCharacters: new Set(["."]) });
    const invoked = provider(() => [{ text: "atlas" }]);
    manager.triggerCharacter = ".";
    await request();
    const first = triggered.getSuggestions.mock.calls.at(-1).arguments[0];
    const second = invoked.getSuggestions.mock.calls.at(-1).arguments[0];
    assert.deepEqual([first.triggerKind, first.triggerCharacter], [2, "."]);
    assert.deepEqual([second.triggerKind, second.triggerCharacter], [1, null]);
  });

  it("never publishes a ready provider excluded by a pending provider's inclusion priority", async () => {
    const slow = deferred();
    provider(() => slow.promise, { inclusionPriority: 20 });
    const excluded = provider(() => [{ text: "alpha" }]);
    const pending = request();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(excluded.getSuggestions.mock.callCount(), 0);
    assert.equal(manager.suggestionList.isActive(), false);
    slow.resolve([{ text: "atlas" }]);
    await pending;
    assert.deepEqual(
      manager.suggestionList.items.map((item) => item.text),
      ["atlas"],
    );
  });

  it("coalesces synchronous providers into one final publication", async () => {
    provider(() => [{ text: "alpha" }]);
    provider(() => [{ text: "atlas" }]);
    mock.method(manager, "displaySuggestions");
    await request();
    assert.equal(manager.displaySuggestions.mock.callCount(), 1);
  });

  it("ranks only the last cumulative update of a synchronous burst", async (t) => {
    const slow = deferred();
    const rank = t.mock.method(manager, "filterSuggestions");
    const items = Array.from({ length: 400 }, (_, i) => ({ text: `alpha${i}` }));
    provider(
      ({ publishSuggestions }) => {
        for (let count = 20; count <= items.length; count += 20)
          publishSuggestions(items.slice(0, count));
        publishSuggestions(null);
        return slow.promise;
      },
      { filterSuggestions: true },
    );

    const pending = request();
    await visible("alpha399");
    assert.equal(rank.mock.callCount(), 1);
    assert.equal(manager.suggestionList.items.length, 400);
    slow.resolve([{ text: "atlas" }]);
    await pending;
    assert.equal(rank.mock.callCount(), 2);
    assert.equal(manager.suggestionList.getSelectedItem().text, "atlas");
  });

  it("does not rebuild an unchanged partial list when the last provider has no suggestions", async () => {
    const slow = deferred();
    provider(() => slow.promise);
    provider(() => [{ text: "alpha" }]);
    mock.method(manager, "displaySuggestions");
    const pending = request();
    await visible("alpha");
    slow.resolve([]);
    await pending;
    assert.equal(manager.displaySuggestions.mock.callCount(), 1);
  });

  it("keeps the previous snapshot when the end of a burst has a malformed edit", async (t) => {
    const report = t.mock.method(console, "error", () => {});
    const slow = deferred();
    provider(({ publishSuggestions }) => {
      publishSuggestions([{ text: "alpha" }]);
      publishSuggestions([{ textEdit: { newText: 7 } }]);
      return slow.promise;
    });
    await request();
    assert.equal(manager.suggestionList.getSelectedItem().text, "alpha");
    assert.ok(
      report.mock.calls.some(
        ({ arguments: [, error] }) => error?.message === "Completion edits require text",
      ),
    );
  });

  it("keeps the scroll position after details resolve and a late provider returns nothing", async (t) => {
    const workspace = lumine.views.getView(lumine.workspace);
    const previousHeight = workspace.style.height;
    workspace.style.height = "100vh";
    t.after(() => {
      workspace.style.height = previousHeight;
    });
    const slow = deferred();
    const detail = deferred();
    provider(() => slow.promise);
    provider(() => Array.from({ length: 50 }, (_, index) => ({ text: `alpha${index}` })), {
      getSuggestionDetailsOnSelect: () => detail.promise,
    });
    mock.method(manager, "displaySuggestions");
    const pending = request();
    await visible("alpha0");
    const list = manager.suggestionList;
    const first = list.getSelectedItem();
    detail.resolve({ description: "Resolved" });
    await manager.pendingDetails.get(first);
    const { scroller } = list.suggestionListElement;
    await conditionPromise(
      () => scroller.clientHeight > 0 && scroller.scrollHeight > scroller.clientHeight,
    );
    scroller.scrollTop = 100;
    const top = scroller.scrollTop;
    assert.ok(top > 0);

    slow.resolve([]);
    await pending;
    assert.equal(manager.displaySuggestions.mock.callCount(), 1);
    assert.equal(list.getSelectedItem().description, "Resolved");
    assert.equal(scroller.scrollTop, top);
  });

  it("cancels the previous detail request when selecting a row without a resolver", async () => {
    const detail = deferred();
    const resolve = mock.fn(() => detail.promise);
    provider(() => [{ text: "alpha" }], {
      suggestionPriority: 20,
      getSuggestionDetailsOnSelect: resolve,
    });
    provider(() => [{ text: "atlas" }]);
    await request();
    const list = manager.suggestionList;
    const first = list.getSelectedItem();
    const { signal } = resolve.mock.calls[0].arguments[1];
    assert.equal(signal.aborted, false);
    list.setSelectedIndex(1);
    detail.resolve({ rightLabel: "Late label" });
    await manager.pendingDetails.get(first);
    assert.equal(signal.aborted, true);
    assert.equal(list.items[0].rightLabel, undefined);
    assert.equal(list.getSelectedItem().text, "atlas");
  });

  it("waits for all providers before manually auto-confirming a single result", async () => {
    lumine.config.set("autocomplete.enableAutoConfirmSingleSuggestion", true);
    const slow = deferred();
    provider(() => slow.promise);
    provider(() => [{ text: "alpha" }]);
    mock.method(manager, "confirm");
    const pending = request(true);
    await visible("alpha");
    assert.equal(editor.getText(), "a");
    assert.equal(manager.confirm.mock.callCount(), 0);
    slow.resolve([]);
    await pending;
    assert.equal(editor.getText(), "alpha");
    assert.equal(manager.confirm.mock.callCount(), 1);
  });

  it("does not auto-confirm after the user explicitly chose the partial result", async () => {
    lumine.config.set("autocomplete.enableAutoConfirmSingleSuggestion", true);
    const slow = deferred();
    provider(() => slow.promise);
    provider(() => [{ text: "alpha" }]);
    const pending = request(true);
    await visible("alpha");
    manager.suggestionList.suggestionListElement.setSelectedIndex(0);
    slow.resolve([]);
    await pending;
    assert.equal(editor.getText(), "a");
    assert.equal(manager.suggestionList.isActive(), true);
  });

  it("does not inherit a previous request's selected row when manually auto-confirming a new single result", async () => {
    lumine.config.set("autocomplete.enableAutoConfirmSingleSuggestion", true);
    const source = provider(() => [{ text: "alpha" }, { text: "alpine" }]);
    await request();
    manager.suggestionList.suggestionListElement.setSelectedIndex(1);
    const result = [{ text: "atlas" }];
    source.getSuggestions.mock.mockImplementation(() => result);
    await request(true);
    assert.equal(editor.getText(), "atlas");
  });

  it("reuses details already resolved for a partial single suggestion when all providers finish", async () => {
    lumine.config.set("autocomplete.enableAutoConfirmSingleSuggestion", true);
    const slow = deferred();
    provider(() => slow.promise);
    const fast = provider(() => [{ text: "alpha" }], {
      getSuggestionDetailsOnSelect: mock.fn((suggestion) =>
        Promise.resolve({ ...suggestion, description: "Resolved" }),
      ),
    });
    const pending = request(true);
    await visible("alpha");
    await conditionPromise(() => manager.suggestionList.items[0].description === "Resolved");
    slow.resolve([]);
    await pending;
    assert.equal(editor.getText(), "alpha");
    assert.equal(fast.getSuggestionDetailsOnSelect.mock.callCount(), 1);
  });

  it("keeps an explicit user choice when higher-priority preselected entries arrive", async () => {
    const slow = deferred();
    provider(() => slow.promise, { suggestionPriority: 20 });
    provider(() => [{ text: "alpha" }, { text: "alpine" }]);
    const pending = request();
    await visible("alpine");
    const view = manager.suggestionList.suggestionListElement;
    view.setSelectedIndex(1);
    const chosen = view.getSelectedItem();
    slow.resolve([{ text: "atlas", preselect: true }]);
    await pending;
    assert.deepEqual(
      manager.suggestionList.items.map((item) => item.text),
      ["atlas", "alpha", "alpine"],
    );
    assert.equal(view.getSelectedItem(), chosen);
    assert.equal(view.nonDefaultIndex, true);
  });

  it("does not substitute another provider's same-text suggestion for the user's chosen edit", async () => {
    lumine.config.set("autocomplete.similarSuggestionRemoval", "textOrSnippet");
    const slow = deferred();
    provider(() => slow.promise, { suggestionPriority: 20 });
    const local = provider(() => [{ text: "alpha" }]);
    const pending = request();
    await visible("alpha");
    const view = manager.suggestionList.suggestionListElement;
    view.setSelectedIndex(0);
    const chosen = view.getSelectedItem();
    slow.resolve([{ text: "alpha" }]);
    await pending;
    assert.equal(manager.suggestionList.items.length, 2);
    assert.equal(view.getSelectedItem(), chosen);
    assert.equal(view.getSelectedItem().provider, local);
  });

  it("retains the chosen item at the visible cap without changing canonical provider order", async () => {
    lumine.config.set("autocomplete.maxSuggestions", 2);
    const slow = deferred();
    provider(() => slow.promise, { suggestionPriority: 20 });
    provider(() => [{ text: "alpha" }, { text: "alpine" }]);
    const pending = request();
    await visible("alpine");
    const view = manager.suggestionList.suggestionListElement;
    view.setSelectedIndex(1);
    const chosen = view.getSelectedItem();
    slow.resolve([{ text: "aardvark" }, { text: "atlas" }]);
    await pending;
    assert.deepEqual(
      manager.suggestionList.items.map((item) => item.text),
      ["aardvark", "atlas", "alpha", "alpine"],
    );
    assert.equal(view.visibleItems().length, 2);
    assert.equal(view.getSelectedItem(), chosen);
    view.setSelectedIndex(0);
    assert.equal(view.getSelectedItem().text, "aardvark");
    assert.deepEqual(
      view.visibleItems().map((item) => item.text),
      ["aardvark", "atlas"],
    );
  });

  it("retains resolved detail edits through a later provider publication without resolving again", async () => {
    const slow = deferred(),
      detail = deferred();
    provider(() => slow.promise, { suggestionPriority: 20 });
    const fast = provider(() => [{ text: "alpha" }], {
      getSuggestionDetailsOnSelect: mock.fn(() => detail.promise),
    });
    const pending = request();
    await visible("alpha");
    const initial = manager.suggestionList.items[0];
    const initialId = manager.suggestionList.suggestionListElement.selectedLi.id;
    const resolved = {
      ...initial,
      description: "Resolved documentation",
      additionalTextEdits: [
        {
          range: [
            [0, 0],
            [0, 0],
          ],
          newText: "import value\n",
        },
      ],
    };
    detail.resolve(resolved);
    const normalized = await manager.pendingDetails.get(initial);
    const view = manager.suggestionList.suggestionListElement;
    view.setSelectedIndex(0);
    const callsBefore = fast.getSuggestionDetailsOnSelect.mock.callCount();
    slow.resolve([{ text: "atlas" }]);
    await pending;
    assert.equal(view.getSelectedItem(), normalized);
    assert.equal(view.selectedLi.id, initialId);
    assert.equal(view.getSelectedItem().additionalTextEdits[0].newText, "import value\n");
    assert.equal(fast.getSuggestionDetailsOnSelect.mock.callCount(), callsBefore);
  });

  it("does not replace entries in a provider-owned frozen result array when details resolve", async () => {
    const slow = deferred(),
      detail = deferred();
    provider(() => slow.promise);
    const initial = Object.freeze({ text: "alpha" }),
      cached = Object.freeze([initial]);
    const resolveDetails = mock.fn(() => detail.promise);
    provider(() => cached, { getSuggestionDetailsOnSelect: resolveDetails });
    const pending = request();
    await visible("alpha");
    const resolved = { ...initial, description: "Resolved" };
    detail.resolve(resolved);
    const normalized = await manager.pendingDetails.get(manager.suggestionList.items[0]);
    assert.equal(resolveDetails.mock.calls[0].arguments[0], initial);
    assert.equal(cached[0], initial);
    slow.resolve([{ text: "atlas" }]);
    await pending;
    assert.ok(manager.suggestionList.items.includes(normalized));
    assert.equal(normalized.description, "Resolved");
    assert.equal(cached[0], initial);
  });

  it("updates details at the visible position of a choice retained beyond the cap", async () => {
    lumine.config.set("autocomplete.maxSuggestions", 2);
    const slow = deferred(),
      detail = deferred();
    provider(() => slow.promise, { suggestionPriority: 20 });
    provider(() => [{ text: "alpha" }, { text: "alpine" }], {
      getSuggestionDetailsOnSelect: (suggestion) =>
        suggestion.text === "alpine" ? detail.promise : null,
    });
    const pending = request();
    await visible("alpine");
    const view = manager.suggestionList.suggestionListElement;
    view.setSelectedIndex(1);
    const chosen = view.getSelectedItem();
    slow.resolve([{ text: "aardvark" }, { text: "atlas" }]);
    await pending;
    const resolved = { ...chosen, description: "Selected definition" };
    detail.resolve(resolved);
    const normalized = await manager.pendingDetails.get(chosen);
    assert.equal(view.getSelectedItem(), normalized);
    assert.equal(view.descriptionSelection.item, normalized);
    assert.equal(normalized.description, "Selected definition");
    assert.equal(view.selectedIndex, 1);
  });

  it("keeps the newer owner when a provider synchronously starts another request", async () => {
    const newer = deferred();
    let reentered = false,
      nested;
    provider(
      () => {
        if (reentered) return newer.promise;
        reentered = true;
        nested = request();
        return [{ text: "abandoned" }];
      },
      { suggestionPriority: 20 },
    );
    const sibling = provider(() => [{ text: "alpha" }]);
    const obsolete = request();
    await visible("alpha");
    newer.resolve([{ text: "atlas" }]);
    await Promise.all([obsolete, nested]);
    assert.deepEqual(
      manager.suggestionList.items.map((item) => item.text),
      ["atlas", "alpha"],
    );
    assert.equal(sibling.getSuggestions.mock.callCount(), 1);
  });

  it("cancels a pending manual auto-confirm when IME composition starts before a text change", async () => {
    lumine.config.set("autocomplete.enableAutoConfirmSingleSuggestion", true);
    const slow = deferred();
    let signal;
    provider((options) => {
      signal = options.signal;
      return slow.promise;
    });
    const pending = request(true);
    editor.getElement().dispatchEvent(new Event("compositionstart", { bubbles: true }));
    assert.equal(signal.aborted, true);
    slow.resolve([{ text: "alpha" }]);
    await pending;
    assert.equal(editor.getText(), "a");
    assert.equal(manager.suggestionList.isActive(), false);
    editor.getElement().dispatchEvent(new Event("compositionend", { bubbles: true }));
    await request();
    assert.equal(manager.suggestionList.isActive(), true);
  });

  it("hides an already partial list during IME and ignores the remaining provider", async () => {
    const slow = deferred();
    provider(() => slow.promise);
    provider(() => [{ text: "alpha" }]);
    const pending = request();
    await visible("alpha");
    editor.getElement().dispatchEvent(new Event("compositionstart", { bubbles: true }));
    assert.equal(manager.suggestionList.isActive(), false);
    slow.resolve([{ text: "atlas" }]);
    await pending;
    assert.equal(manager.suggestionList.isActive(), false);
    editor.getElement().dispatchEvent(new Event("compositionend", { bubbles: true }));
  });

  it("does not carry an old editor's IME state into another editor", async () => {
    provider(() => [{ text: "alpha" }]);
    editor.getElement().dispatchEvent(new Event("compositionstart", { bubbles: true }));
    const other = await lumine.workspace.open();
    try {
      other.setText("a");
      other.setCursorBufferPosition([0, 1]);
      lumine.views.getView(other).focus();
      manager.updateCurrentEditor(other, ["workspace-center"]);
      assert.equal(manager.compositionInProgress, false);
      manager.shouldDisplaySuggestions = true;
      await manager.findSuggestions();
      assert.equal(manager.suggestionList.activeEditor, other);
    } finally {
      other.destroy();
    }
  });

  for (const action of ["hide", "cancel", "confirm", "deactivate"]) {
    it(`does not reopen a partial menu after ${action}`, async () => {
      const slow = deferred();
      let signal;
      provider((options) => {
        signal = options.signal;
        return slow.promise;
      });
      provider(() => [{ text: "alpha" }]);
      const pending = request();
      await visible("alpha");
      const list = manager.suggestionList;
      if (action === "hide") manager.hideSuggestionList();
      if (action === "cancel") manager.cancelSuggestions();
      if (action === "confirm") await manager.confirm(manager.suggestionList.items[0]);
      if (action === "deactivate") await lumine.packages.deactivatePackage("autocomplete");
      assert.equal(signal.aborted, true);
      slow.resolve([{ text: "atlas" }]);
      await pending;
      assert.equal(list.isActive(), false);
      assert.equal(editor.getText(), action === "confirm" ? "alpha" : "a");
    });
  }

  it("keeps pending confirmation details when closing the remaining provider stream", async () => {
    const slow = deferred(),
      detail = deferred();
    provider(() => slow.promise);
    provider(() => [{ text: "alpha" }], { getSuggestionDetailsOnSelect: () => detail.promise });
    const pending = request();
    await visible("alpha");
    const suggestion = manager.suggestionList.items[0];
    const confirmation = manager.confirm(suggestion);
    slow.resolve([{ text: "atlas" }]);
    await pending;
    detail.resolve({ ...suggestion, text: "alpha_resolved" });
    await confirmation;
    assert.equal(editor.getText(), "alpha_resolved");
    assert.equal(manager.suggestionList.isActive(), false);
  });

  it("isolates a provider error after partial publication and lets other providers finish", async () => {
    const bad = deferred(),
      sibling = deferred();
    let signal, failedSignal;
    provider((options) => {
      failedSignal = options.signal;
      return bad.promise;
    });
    provider((options) => {
      signal = options.signal;
      return sibling.promise;
    });
    provider(() => [{ text: "alpha" }]);
    mock.method(console, "error", () => {});
    const pending = request();
    await visible("alpha");
    const error = new Error("Provider failed");
    bad.reject(error);
    await conditionPromise(() => failedSignal.aborted);
    assert.equal(signal.aborted, false);
    assert.equal(manager.suggestionList.isActive(), true);
    sibling.resolve([{ text: "atlas" }]);
    await pending;
    globalThis.assertCalledWith(console.error, "Unable to read completion provider", error);
    assert.deepEqual(
      manager.suggestionList.items.map(({ text }) => text),
      ["atlas", "alpha"],
    );
  });

  it("owns a failed partial publication without waiting for an unfinished provider", async () => {
    const slow = deferred();
    let signal;
    provider((options) => {
      signal = options.signal;
      return slow.promise;
    });
    provider(() => [{ text: "alpha" }]);
    const error = new Error("Publication failed");
    mock.method(manager, "displaySuggestions", () => Promise.reject(error));
    const pending = request();
    await assert.rejects(pending, (actualError) => isDeepStrictEqual(actualError, error));
    assert.equal(signal.aborted, true);
  });

  it("keeps a newer request started by the previous provider's abort handler", async () => {
    const old = deferred();
    let nested;
    const calls = [];
    provider(({ signal, prefix }) => {
      calls.push(prefix);
      if (prefix !== "a") return [{ text: prefix + "Result" }];
      signal.addEventListener(
        "abort",
        () => {
          nested = request(false, "newest");
        },
        { once: true },
      );
      return old.promise;
    });
    const initial = request();
    const superseded = request(false, "older");
    old.resolve([{ text: "obsolete" }]);
    await Promise.all([initial, superseded, nested]);
    assert.deepEqual(calls, ["a", "newest"]);
    assert.equal(manager.suggestionList.getSelectedItem().text, "newestResult");
  });

  it("keeps the selection made inside an aborted details lookup", async () => {
    const calls = [];
    const list = manager.suggestionList;
    const gate = deferred();
    provider(() => [{ text: "alpha" }, { text: "atlas" }, { text: "atom" }], {
      getSuggestionDetailsOnSelect(item, { signal }) {
        calls.push(item.text);
        if (item.text === "alpha") {
          signal.addEventListener("abort", () => list.setSelectedIndex(2), { once: true });
        }
        return gate.promise;
      },
    });
    await request();
    list.setSelectedIndex(1);
    assert.equal(list.getSelectedItem().text, "atom");
    assert.deepEqual(calls, ["alpha", "atom"]);
    assert.ok(
      manager.activeSuggestionDetail.item === list.getSelectedItem(),
      "the latest row owns its details",
    );
    gate.resolve(null);
  });

  it("does not show a list cancelled synchronously by an item-change subscriber", async () => {
    const slow = deferred();
    provider(() => slow.promise);
    provider(() => [{ text: "alpha" }]);
    const list = manager.suggestionList;
    let observed = false;
    registrations.push(
      list.onDidChangeItems((items) => {
        if (items?.length) {
          observed = true;
          manager.cancelSuggestions();
        }
      }),
    );
    mock.method(list, "show");
    const pending = request();
    await conditionPromise(() => observed);
    slow.resolve([{ text: "atlas" }]);
    await assert.doesNotReject(pending);
    assert.equal(list.show.mock.callCount(), 0);
    assert.equal(list.isActive(), false);
  });

  it("does not show an old publication after an item-change subscriber starts a new request", async () => {
    let calls = 0,
      nested;
    provider(() => [{ text: ++calls === 1 ? "abandoned" : "active" }]);
    const list = manager.suggestionList;
    registrations.push(
      list.onDidChangeItems((items) => {
        if (items?.[0]?.text === "abandoned") nested = request();
      }),
    );
    mock.method(list, "show");
    const old = request();
    await old;
    await nested;
    assert.deepEqual(
      list.items.map((item) => item.text),
      ["active"],
    );
    assert.equal(list.show.mock.callCount(), 1);
    assert.equal(list.isActive(), true);
  });
});
