const { describe, beforeEach, mock, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
beforeEach(require("../../spec/spec-helper").prepare);
const { typeText } = require("../../spec/editor-input");
const { TextBuffer, TextEditor, Disposable } = require("lumine");
const { Readable } = require("stream");

describe("Autocomplete during file reload", () => {
  let source, signalChange, buffer, editor, editorView, manager, provider, registration;

  const latestCompletion = () => manager.findSuggestions.mock.calls.at(-1).result;
  const expectClosed = () => {
    assert.equal(manager.suggestionList.isActive(), false);
    assert.equal(editorView.classList.contains("autocomplete-active"), false);
    assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
  };
  const changeSource = async (text) => {
    const reloaded = new Promise((resolve) => {
      const subscription = buffer.onDidReload(() => {
        subscription.dispose();
        resolve();
      });
    });
    source.text = text;
    signalChange();
    await reloaded;
  };
  const activate = () => {
    lumine.commands.dispatch(editorView, "autocomplete:activate");
    return latestCompletion();
  };

  beforeEach(async () => {
    const textGrammarPackage = await lumine.packages.activatePackage("language-text");
    await textGrammarPackage.resourceLoadPromise;

    lumine.config.set("autocomplete.enableAutoActivation", true);
    lumine.config.set("autocomplete.autoActivationDelay", 0);
    lumine.config.set("autocomplete.enableAutoConfirmSingleSuggestion", false);
    lumine.config.set("autocomplete.commitCharacters", false);
    globalThis.attachToDOM(lumine.views.getView(lumine.workspace));
    source = {
      text: "header\nca",
      getPath: () => null,
      existsSync: () => true,
      createReadStream() {
        return Readable.from([this.text]);
      },
      onDidChange(callback) {
        signalChange = callback;
        return new Disposable();
      },
    };
    buffer = await TextBuffer.load(source);
    buffer.fileChangeDelay = 0;
    editor = new TextEditor({ buffer });
    editor.setGrammar(lumine.grammars.grammarForScopeName("text.plain"));
    await lumine.workspace.open(editor);
    editor.setCursorBufferPosition([1, 2]);
    editorView = lumine.views.getView(editor);
    const pack = await lumine.packages.activatePackage("autocomplete");
    manager = pack.mainModule.autocompleteManager;
    // These specs exercise requests after preparation; cold input has its own suite.
    await manager.prepareCompletion();
    editorView.focus();
    assert.equal(manager.editor, editor);
    provider = {
      scopeSelector: "*",
      inclusionPriority: 2,
      excludeLowerPriority: true,
      getSuggestions() {
        return [{ text: "cable" }, { text: "cabinet" }];
      },
    };
    mock.method(provider, "getSuggestions");
    registration = pack.mainModule.consumeAutocomplete(provider);
    mock.method(manager, "findSuggestions");
  });

  afterEach(() => {
    manager.cancelSuggestions();
    registration.dispose();
    editor.destroy();
  });

  for (const { description, text } of [
    { description: "inserts a letter", text: "header\ncab" },
    { description: "replaces a letter", text: "header\ncb" },
    { description: "inserts a space", text: "header\nca " },
    { description: "inserts a bracket pair", text: "header\nca()" },
  ]) {
    it(`keeps completion closed when a clean watched source ${description} at the cursor`, async () => {
      await changeSource(text);

      assert.equal(editor.getText(), text);
      assert.equal(buffer.getFileState(), "unmodified");
      assert.equal(provider.getSuggestions.mock.callCount(), 0);
      expectClosed();
    });
  }

  it("does not interpret an external deletion as backspace", async () => {
    lumine.config.set("autocomplete.backspaceTriggersAutocomplete", true);

    await changeSource("header\nc");

    assert.equal(provider.getSuggestions.mock.callCount(), 0);
    expectClosed();
  });

  it("ignores an external provider trigger and still completes subsequent typing", async () => {
    lumine.config.set("autocomplete.enableAutoActivation", false);
    provider.triggerCharacters = new Set(["."]);

    await changeSource("header\nca.");

    assert.equal(provider.getSuggestions.mock.callCount(), 0);
    expectClosed();

    lumine.config.set("autocomplete.enableAutoActivation", true);
    typeText(editor, "c");
    await latestCompletion();

    assert.equal(provider.getSuggestions.mock.callCount(), 1);
    assert.equal(manager.suggestionList.isActive(), true);
  });

  it("discards a pending response when the watched source changes away from the cursor", async () => {
    let resolveSuggestions;
    provider.getSuggestions.mock.mockImplementation(
      () => new Promise((resolve) => (resolveSuggestions = resolve)),
    );
    const completion = activate();

    await changeSource("new header\nca");
    assert.equal(manager.currentSuggestionsPromise, null);
    resolveSuggestions([{ text: "cable" }]);
    await completion;

    assert.equal(provider.getSuggestions.mock.callCount(), 1);
    expectClosed();
  });

  it("closes a visible list when the watched source changes away from the cursor", async () => {
    await activate();
    assert.equal(manager.suggestionList.isActive(), true);

    await changeSource("new header\nca");

    assert.equal(provider.getSuggestions.mock.callCount(), 1);
    expectClosed();
  });

  it("does not accept a commit character from the watched source or modify its content", async () => {
    lumine.config.set("autocomplete.commitCharacters", true);
    const result = [
      { text: "cable", commitCharacters: ["("] },
      { text: "cabinet", commitCharacters: ["("] },
    ];
    provider.getSuggestions.mock.mockImplementation(() => result);
    await activate();
    assert.equal(manager.suggestionList.isActive(), true);
    mock.method(manager, "confirmWithCommitCharacter");

    await changeSource("header\nca(");

    assert.equal(manager.confirmWithCommitCharacter.mock.callCount(), 0);
    assert.equal(editor.getText(), source.text);
    assert.equal(buffer.getFileState(), "unmodified");
    expectClosed();

    await activate();
    assert.equal(provider.getSuggestions.mock.callCount(), 2);
    assert.equal(manager.suggestionList.isActive(), true);
  });

  it("cancels a pending response even when an explicit reload has no text changes", async () => {
    let resolveSuggestions;
    provider.getSuggestions.mock.mockImplementation(
      () => new Promise((resolve) => (resolveSuggestions = resolve)),
    );
    const completion = activate();

    await buffer.reload();
    assert.equal(manager.currentSuggestionsPromise, null);
    resolveSuggestions([{ text: "cable" }]);
    await completion;

    assert.equal(provider.getSuggestions.mock.callCount(), 1);
    expectClosed();
  });
});
