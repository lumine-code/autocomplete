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

describe("Autocomplete Manager history changes", () => {
  let editor, editorView, manager, registration, requests;

  const latestCompletion = () => manager.findSuggestions.mock.calls.at(-1).result;
  const resolveRequest = async (index) => {
    requests[index].resolve([{ text: "about", commitCharacters: ["("] }]);
    await requests[index].completion;
  };
  const type = (text) => {
    typeText(editor, text);
    requests[requests.length - 1].completion = latestCompletion();
  };
  const activate = () => {
    lumine.commands.dispatch(editorView, "autocomplete:activate");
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
    requests = [];
    registration = pack.mainModule.consumeAutocomplete({
      scopeSelector: "*",
      inclusionPriority: 2,
      excludeLowerPriority: true,
      triggerCharacters: new Set(["."]),
      getSuggestions(options) {
        return new Promise((resolve) => requests.push({ options, resolve }));
      },
    });
    mock.method(manager, "findSuggestions");
  });

  afterEach(() => {
    manager.cancelSuggestions();
    registration.dispose();
  });

  it("closes the visible list on undo and stays closed on redo, then completes new typing", async () => {
    type("a");
    await resolveRequest(0);
    type("b");
    await resolveRequest(1);
    assert.equal(manager.suggestionList.isActive(), true);

    lumine.commands.dispatch(editorView, "core:undo");
    assert.equal(editor.getText(), "a");
    expectClosed();
    lumine.commands.dispatch(editorView, "core:redo");
    assert.equal(editor.getText(), "ab");
    expectClosed();
    assert.equal(requests.length, 2);

    type("c");
    await resolveRequest(2);
    assert.equal(manager.suggestionList.isActive(), true);
    assert.equal(editor.getText(), "abc");
  });

  for (const character of ["a", "."]) {
    it(`does not activate when undoing a deletion restores ${JSON.stringify(character)}`, () => {
      lumine.config.set("autocomplete.enableAutoActivation", false);
      typeText(editor, character);
      editor.getBuffer().clearUndoStack();
      deleteText(editor);
      manager.cancelSuggestions();
      const previousRequests = requests.length;
      lumine.config.set("autocomplete.enableAutoActivation", character !== ".");

      lumine.commands.dispatch(editorView, "core:undo");

      assert.equal(editor.getText(), character);
      assert.equal(requests.length, previousRequests);
      assert.equal(manager.triggerCharacter, null);
      expectClosed();
    });
  }

  for (const command of ["core:undo", "core:redo"]) {
    it(`discards the pending provider response on ${command} and permits manual activation`, async () => {
      type("a");
      let pendingIndex = 0;
      if (command === "core:redo") {
        lumine.commands.dispatch(editorView, "core:undo");
        activate();
        pendingIndex = 1;
      }

      lumine.commands.dispatch(editorView, command);

      assert.equal(manager.currentSuggestionsPromise, null);
      assert.equal(requests.length, pendingIndex + 1);
      await resolveRequest(pendingIndex);
      expectClosed();
      assert.equal(editor.getText(), command === "core:undo" ? "" : "a");

      activate();
      await resolveRequest(pendingIndex + 1);
      assert.equal(manager.suggestionList.isActive(), true);
      assert.equal(requests[pendingIndex + 1].options.activatedManually, true);
    });
  }

  it("cancels delayed activation on undo and schedules it again for later typing", async () => {
    lumine.config.set("autocomplete.autoActivationDelay", 1000);
    typeText(editor, "a");
    const timer = manager.delayTimeout;
    assert.notEqual(timer, null);

    lumine.commands.dispatch(editorView, "core:undo");

    assert.ok(
      window.clearTimeout.mock.calls.some((call) => isDeepStrictEqual(call.arguments, [timer])),
    );
    assert.equal(manager.delayTimeout, null);
    clock.tick(1000);
    assert.equal(manager.findSuggestions.mock.callCount(), 0);
    expectClosed();

    typeText(editor, "b");
    clock.tick(1000);
    assert.equal(requests.length, 1);
    requests[0].completion = latestCompletion();
    await resolveRequest(0);
    assert.equal(manager.suggestionList.isActive(), true);
  });

  it("does not accept a suggestion when redo restores its commit character", async () => {
    lumine.config.set("autocomplete.enableAutoActivation", false);
    lumine.config.set("autocomplete.commitCharacters", true);
    typeText(editor, "a");
    typeText(editor, "(");
    lumine.commands.dispatch(editorView, "core:undo");
    activate();
    await resolveRequest(0);
    assert.equal(manager.suggestionList.isActive(), true);
    mock.method(manager, "confirmWithCommitCharacter");

    lumine.commands.dispatch(editorView, "core:redo");

    assert.equal(editor.getText(), "a(");
    assert.equal(manager.confirmWithCommitCharacter.mock.callCount(), 0);
    assert.equal(requests.length, 1);
    expectClosed();
  });
});
