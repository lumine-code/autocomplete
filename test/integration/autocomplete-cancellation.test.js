const { describe, beforeEach, mock, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { prepare, timeoutPromise, watchActivationTimers } = require("../../spec/spec-helper");
beforeEach(prepare);
const { typeText } = require("../../spec/editor-input");

describe("Autocomplete cancellation", () => {
  let editor, editorView, manager, provider, registration, requests, otherEditor;

  const latestCompletion = () => manager.findSuggestions.mock.calls.at(-1).result;
  const resolveRequest = async (index, text = "about") => {
    requests[index].resolve([{ text }]);
    await requests[index].completion;
  };
  const type = (text) => {
    typeText(editor, text);
    requests[requests.length - 1].completion = latestCompletion();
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
    globalThis.attachToDOM(lumine.views.getView(lumine.workspace));
    editor = await lumine.workspace.open("");
    editorView = lumine.views.getView(editor);
    const pack = await lumine.packages.activatePackage("autocomplete");
    manager = pack.mainModule.autocompleteManager;
    // These specs exercise requests after preparation; cold input has its own suite.
    await manager.prepareCompletion();
    editorView.focus();
    assert.equal(manager.editor, editor);
    requests = [];
    provider = {
      scopeSelector: "*",
      inclusionPriority: 2,
      excludeLowerPriority: true,
      getSuggestions(options) {
        return new Promise((resolve) => requests.push({ options, resolve }));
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
      otherEditor?.destroy();
      otherEditor = null;
    }
  });

  // Open the target before scheduling a request so window creation cannot
  // race the activation or confirmation deadline.
  async function prepareOtherEditor() {
    otherEditor = await lumine.workspace.open("", { split: "right" });
    editorView.focus();
    assert.equal(manager.editor, editor);
  }

  function column(count) {
    editor.setText("text\n".repeat(count));
    const drag = editor.beginColumnSelection([0, 2]);
    drag.update([count - 1, 2]);
    drag.commit();
  }

  it("coalesces a large column burst before consulting automatic providers", async (t) => {
    t.mock.method(window, "clearTimeout");
    column(1000);
    typeText(editor, "a");
    const timer = manager.delayTimeout;
    assert.notEqual(timer, null);
    typeText(editor, "b");
    globalThis.assertCalledWith(window.clearTimeout, timer);
    assert.equal(manager.findSuggestions.mock.callCount(), 0);
    await timeoutPromise(1);
    assert.equal(requests.length, 1);
    assert.deepEqual(requests[0].options.bufferPosition.toArray(), [999, 4]);
    requests[0].completion = latestCompletion();
    await resolveRequest(0);
  });

  it("cancels a deferred column request on movement or a change of editor", async () => {
    await prepareOtherEditor();
    column(64);
    typeText(editor, "a");
    editor.moveLeft();
    await timeoutPromise(1);
    assert.equal(manager.findSuggestions.mock.callCount(), 0);
    typeText(editor, "b");
    assert.notEqual(manager.delayTimeout, null);
    lumine.views.getView(otherEditor).focus();
    assert.equal(manager.editor, otherEditor);
    await timeoutPromise(1);
    assert.equal(manager.findSuggestions.mock.callCount(), 0);
  });

  it("keeps explicit activation and trigger characters immediate with a large column", async () => {
    column(128);
    provider.triggerCharacters = new Set(["."]);
    typeText(editor, "a");
    assert.equal(manager.findSuggestions.mock.callCount(), 0);
    typeText(editor, ".");
    assert.equal(requests.length, 1);
    assert.equal(requests[0].options.triggerCharacter, ".");
    requests[0].completion = latestCompletion();
    await resolveRequest(0);
    typeText(editor, "b");
    lumine.commands.dispatch(editorView, "autocomplete:activate");
    assert.equal(requests.length, 2);
    assert.equal(requests[1].options.activatedManually, true);
    requests[1].completion = latestCompletion();
    await timeoutPromise(1);
    assert.equal(requests.length, 2);
    await resolveRequest(1);
  });

  it("cancels a pending provider before the popup has been created", async () => {
    type("a");
    assert.equal(requests.length, 1);
    assert.equal(manager.suggestionList._suggestionListElement, undefined);
    assert.notEqual(lumine.commands.dispatch(editorView, "autocomplete:cancel"), null);
    assert.equal(manager.currentSuggestionsPromise, null);

    await resolveRequest(0);

    expectClosed();
    assert.equal(manager.suggestionList._suggestionListElement, undefined);
  });

  it("discards the cancelled response even after new typing opens a fresh list", async () => {
    type("a");
    lumine.commands.dispatch(editorView, "autocomplete:cancel");
    type("b");
    assert.equal(requests.length, 2);

    await resolveRequest(1, "about");
    assert.equal(manager.suggestionList.isActive(), true);
    await resolveRequest(0, "ancient");

    assert.deepEqual(
      manager.suggestionList.items.map((item) => item.text),
      ["about"],
    );
    assert.equal(manager.suggestionList.activeEditor, editor);
  });

  it("cancels the activation timer and schedules a new one for later typing", async (t) => {
    const clock = watchActivationTimers(t);
    lumine.config.set("autocomplete.autoActivationDelay", 1000);
    typeText(editor, "a");
    const timer = manager.delayTimeout;
    assert.notEqual(timer, null);

    lumine.commands.dispatch(editorView, "autocomplete:cancel");
    globalThis.assertCalledWith(window.clearTimeout, timer);
    assert.equal(manager.delayTimeout, null);
    clock.tick(1000);

    assert.equal(manager.findSuggestions.mock.callCount(), 0);
    assert.equal(requests.length, 0);
    expectClosed();

    typeText(editor, "b");
    clock.tick(1000);
    assert.equal(requests.length, 1);
    requests[0].completion = latestCompletion();
    await resolveRequest(0);
    assert.equal(manager.suggestionList.activeEditor, editor);
  });

  it("cancels a delayed request when focus moves to a non-editor input", (t) => {
    const clock = t.mock.timers;
    clock.enable({ apis: ["setTimeout"] });
    const control = document.createElement("input");
    lumine.workspace.getElement().append(control);
    try {
      lumine.config.set("autocomplete.autoActivationDelay", 1000);
      typeText(editor, "a");
      assert.notEqual(manager.delayTimeout, null);
      control.focus();
      clock.tick(1000);
      assert.equal(manager.editor, null);
      assert.equal(manager.delayTimeout, null);
      assert.equal(requests.length, 0);
      assert.equal(document.activeElement, control);
    } finally {
      control.remove();
    }
  });

  it("hides an already visible list and emits cancellation only once", async () => {
    type("a");
    await resolveRequest(0);
    assert.equal(manager.suggestionList.isActive(), true);
    mock.method(manager.suggestionList, "cancel");

    lumine.commands.dispatch(editorView, "autocomplete:cancel");

    assert.equal(manager.suggestionList.cancel.mock.callCount(), 1);
    expectClosed();
    assert.equal(manager.suggestionList.items, null);
  });

  it("does not overwrite manual activation started by an abort listener", async () => {
    const activate = () => manager.activateSuggestionList(editor, true);
    const initial = activate();
    let newest;
    requests[0].options.signal.addEventListener(
      "abort",
      () => {
        newest = activate();
      },
      { once: true },
    );
    const superseded = activate();
    for (const [index, request] of requests.entries()) {
      request.resolve([{ text: index === 1 ? "newest" : "obsolete" }]);
    }
    await Promise.all([initial, superseded, newest]);
    assert.equal(requests.length, 2);
    assert.equal(requests[1].options.signal.aborted, false);
    assert.equal(manager.suggestionList.getSelectedItem().text, "newest");
  });

  it("does not restart a provider during explicit dismissal", async () => {
    const activate = () => manager.activateSuggestionList(editor, true);
    const initial = activate();
    requests[0].options.signal.addEventListener("abort", activate, { once: true });
    manager.cancelSuggestions();
    for (const request of requests) request.resolve([{ text: "obsolete" }]);
    await initial;
    assert.equal(requests.length, 1);
    expectClosed();
  });

  it("allows manual activation after cancellation", async () => {
    type("a");
    lumine.commands.dispatch(editorView, "autocomplete:cancel");
    await resolveRequest(0);

    lumine.commands.dispatch(editorView, "autocomplete:activate");
    requests[1].completion = latestCompletion();
    await resolveRequest(1);

    assert.equal(manager.suggestionList.activeEditor, editor);
    assert.deepEqual(
      manager.suggestionList.items.map((item) => item.text),
      ["about"],
    );
  });

  it("opens the first manual request immediately after the cursor moves", async () => {
    editor.setText("good thiss");
    editor.setCursorBufferPosition([0, 0]);
    manager.cancelSuggestions();
    editor.setCursorBufferPosition([0, 7]);

    lumine.commands.dispatch(editorView, "autocomplete:activate");
    requests[0].completion = latestCompletion();
    assert.deepEqual(requests[0].options.bufferPosition.toArray(), [0, 7]);
    assert.equal(requests[0].options.activatedManually, true);
    await timeoutPromise(1);
    await resolveRequest(0, "this");

    assert.equal(manager.suggestionList.activeEditor, editor);
    assert.equal(manager.suggestionList.isActive(), true);
    assert.deepEqual(
      manager.suggestionList.items.map((item) => item.text),
      ["this"],
    );
    assert.equal(editor.getText(), "good thiss");
  });

  it("keeps another editor's pending request and popup when the old editor is cancelled", async () => {
    const oldEditorView = editorView;
    otherEditor = await lumine.workspace.open("");
    lumine.views.getView(otherEditor).focus();
    typeText(otherEditor, "b");
    requests[0].completion = latestCompletion();
    const pending = manager.currentSuggestionsPromise;

    lumine.commands.dispatch(oldEditorView, "autocomplete:cancel");
    assert.equal(manager.currentSuggestionsPromise, pending);
    await resolveRequest(0, "better");
    assert.equal(manager.suggestionList.activeEditor, otherEditor);

    lumine.commands.dispatch(oldEditorView, "autocomplete:cancel");
    assert.equal(manager.suggestionList.activeEditor, otherEditor);
    assert.deepEqual(
      manager.suggestionList.items.map((item) => item.text),
      ["better"],
    );
  });

  it("discards a response when focus moves to another watched editor", async () => {
    type("a");
    otherEditor = await lumine.workspace.open("");
    lumine.views.getView(otherEditor).focus();
    assert.equal(manager.editor, otherEditor);

    await resolveRequest(0);

    expectClosed();
    assert.ok(
      !(lumine.views.getView(otherEditor).querySelector(".autocomplete") instanceof HTMLElement),
    );
  });

  it("clears pending activation when the package is deactivated", async (t) => {
    const clock = watchActivationTimers(t);
    lumine.config.set("autocomplete.autoActivationDelay", 1000);
    typeText(editor, "a");
    const timer = manager.delayTimeout;

    await lumine.packages.deactivatePackage("autocomplete");
    globalThis.assertCalledWith(window.clearTimeout, timer);
    clock.tick(1000);

    assert.equal(manager.findSuggestions.mock.callCount(), 0);
    assert.equal(requests.length, 0);
  });

  describe("while confirmation waits for suggestion details", () => {
    let resolveDetails, suggestion, confirmed;

    async function beginConfirmation() {
      provider.getSuggestionDetailsOnSelect = () =>
        new Promise((resolve) => {
          resolveDetails = resolve;
        });
      type("a");
      await resolveRequest(0);
      await new Promise((resolve) => process.nextTick(resolve));
      suggestion = manager.suggestionList.items[0];
      assert.equal(manager.pendingDetails.has(suggestion), true);
      confirmed = manager.confirm(suggestion);
    }

    const finishDetails = () => {
      resolveDetails({
        ...suggestion,
        additionalTextEdits: [
          {
            range: [
              [0, 0],
              [0, 0],
            ],
            newText: "imported\n",
          },
        ],
      });
      return confirmed;
    };

    it("does not insert completion text or additional edits after cancellation", async () => {
      await beginConfirmation();
      lumine.commands.dispatch(editorView, "autocomplete:cancel");
      await finishDetails();

      assert.equal(editor.getText(), "a");
      expectClosed();
    });

    it("does not apply a waiting confirmation after a non-editor input gains focus", async () => {
      await beginConfirmation();
      const control = document.createElement("input");
      lumine.workspace.getElement().append(control);
      try {
        control.focus();
        await finishDetails();
        assert.equal(editor.getText(), "a");
        assert.equal(document.activeElement, control);
        expectClosed();
      } finally {
        control.remove();
      }
    });

    for (const returnFocus of [false, true]) {
      it(`does not insert in either editor after focus switches ${returnFocus ? "away and back" : "away"}`, async () => {
        await prepareOtherEditor();
        await beginConfirmation();
        lumine.config.set("autocomplete.enableAutoActivation", false);
        const otherView = lumine.views.getView(otherEditor);
        otherView.focus();
        typeText(otherEditor, "a");
        if (returnFocus) editorView.focus();
        await finishDetails();

        assert.equal(editor.getText(), "a");
        assert.equal(otherEditor.getText(), "a");
        expectClosed();
      });
    }

    it("does not insert after typing starts a newer suggestion request", async () => {
      await beginConfirmation();
      type("b");
      assert.equal(requests.length, 2);
      await finishDetails();
      assert.equal(editor.getText(), "ab");

      await resolveRequest(1, "absolute");
      assert.deepEqual(
        manager.suggestionList.items.map((item) => item.text),
        ["absolute"],
      );
    });

    it("does not apply old edits after the buffer changes away from the cursor", async () => {
      await beginConfirmation();
      editor.getBuffer().append("\nother edit");
      await finishDetails();

      assert.equal(editor.getText(), "a\nother edit");
    });

    it("does not insert after the cursor moves during confirmation", async () => {
      await beginConfirmation();
      editor.setCursorBufferPosition([0, 0]);
      await finishDetails();

      assert.equal(editor.getText(), "a");
    });

    it("still inserts the completion and additional edits when the context stays current", async () => {
      await beginConfirmation();
      await finishDetails();

      assert.equal(editor.getText(), "imported\nabout");
      expectClosed();
    });

    it("inserts the available completion when the details deadline expires", async (t) => {
      const clock = t.mock.timers;
      clock.enable({ apis: ["setTimeout"] });
      await beginConfirmation();
      clock.tick(199);
      await new Promise((resolve) => process.nextTick(resolve));
      assert.equal(editor.getText(), "a");

      clock.tick(1);
      await confirmed;
      assert.equal(editor.getText(), "about");

      await finishDetails();
      await new Promise((resolve) => process.nextTick(resolve));
      assert.equal(editor.getText(), "about");
      expectClosed();
    });
  });

  describe("when a commit character confirms with pending details", () => {
    let resolveDetails, suggestion, confirmation;

    async function beginCommit() {
      lumine.config.set("autocomplete.commitCharacters", true);
      provider.getSuggestionDetailsOnSelect = () =>
        new Promise((resolve) => {
          resolveDetails = resolve;
        });
      type("a");
      requests[0].resolve([{ text: "about", commitCharacters: ["("] }]);
      await requests[0].completion;
      await new Promise((resolve) => process.nextTick(resolve));
      suggestion = manager.suggestionList.items[0];
      mock.method(manager, "confirmWithCommitCharacter");
      typeText(editor, "(");
      confirmation = manager.confirmWithCommitCharacter.mock.calls.at(-1).result;
    }

    const finishDetails = () => {
      resolveDetails({
        ...suggestion,
        additionalTextEdits: [
          {
            range: [
              [0, 0],
              [0, 0],
            ],
            newText: "imported\n",
          },
        ],
      });
      return confirmation;
    };

    it("preserves normal confirmation and its single undo step", async () => {
      await beginCommit();
      await finishDetails();

      assert.equal(editor.getText(), "imported\nabout(");
      editor.undo();
      assert.equal(editor.getText(), "a(");
    });

    it("keeps the typed character without inserting a cancelled completion", async () => {
      await beginCommit();
      lumine.config.set("autocomplete.enableAutoActivation", false);
      lumine.commands.dispatch(editorView, "autocomplete:cancel");
      // Run captures source immediately after dispatching cancellation.
      assert.equal(editor.getText(), "a(");
      await finishDetails();

      assert.equal(editor.getText(), "a(");
      expectClosed();
    });

    it("does not apply old completion edits after more typing while details are pending", async () => {
      await beginCommit();
      typeText(editor, "b");
      assert.equal(editor.getText(), "a(b");
      await finishDetails();

      assert.equal(editor.getText(), "a(b");
    });

    it("does not confirm the old suggestion again when its commit character is repeated", async () => {
      await beginCommit();
      typeText(editor, "(");
      assert.equal(manager.confirmWithCommitCharacter.mock.callCount(), 1);
      assert.equal(requests.length, 2);
      assert.equal(editor.getText(), "a((");
      await finishDetails();

      assert.equal(editor.getText(), "a((");
    });

    it("keeps the typed character in its original editor after focus changes", async () => {
      await prepareOtherEditor();
      await beginCommit();
      lumine.views.getView(otherEditor).focus();
      assert.equal(editor.getText(), "a(");
      await finishDetails();

      assert.equal(editor.getText(), "a(");
      assert.equal(otherEditor.getText(), "");
    });

    it("keeps literal source if the cursor moves while details are pending", async () => {
      await beginCommit();
      editor.setCursorBufferPosition([0, 0]);
      await finishDetails();

      assert.equal(editor.getText(), "a(");
      assert.deepEqual(editor.getCursorBufferPosition().toArray(), [0, 0]);
    });

    it("does not recreate text deleted while details are pending", async () => {
      await beginCommit();
      editor.setTextInBufferRange(
        [
          [0, 0],
          [0, 2],
        ],
        "",
      );
      await finishDetails();

      assert.equal(editor.getText(), "");
    });
  });
});
