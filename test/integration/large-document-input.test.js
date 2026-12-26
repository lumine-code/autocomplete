const { describe, beforeEach, it, mock } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
beforeEach(require("../../spec/spec-helper").prepare);
const { Disposable, Point, Range, TextBuffer } = require("lumine");

describe("bounded autocomplete input", () => {
  let runtime, Manager;
  beforeEach(() => {
    runtime = require("../../lib/completion-runtime");
    Manager = require("../../lib/autocomplete-manager");
  });

  function change(oldTextSource, newTextSource) {
    return {
      oldTextSource,
      newTextSource,
      newRange: new Range([0, 0], [0, 0]),
      get oldText() {
        throw new Error("materialized old change");
      },
      get newText() {
        throw new Error("materialized new change");
      },
    };
  }

  it("classifies a huge replacement or deletion without reading either source", () => {
    const huge = {
      length: 600_000_000,
      slice() {
        throw new Error("read bulk source");
      },
    };
    const context = {
      editor: {
        getLastCursor: () => ({
          getBufferPosition: () => new Point(0, 0),
          getScopeDescriptor() {},
        }),
      },
      bracketMatcherPairs: ["()"],
      suggestionForCommitCharacter: () => null,
      autoActivationEnabled: true,
      suggestionList: { isActive: () => false },
      refreshAfterInput: mock.fn(),
      getPrefix: () => "",
      cancelSuggestions: mock.fn(),
    };
    assert.doesNotThrow(() =>
      Manager.prototype.processTextInput.call(context, {
        kind: "insert",
        text: "log",
        changes: [change(huge, huge)],
      }),
    );
    assert.ok(
      context.refreshAfterInput.mock.calls.some((call) =>
        isDeepStrictEqual(call.arguments, [null, false]),
      ),
    );
    assert.doesNotThrow(() =>
      Manager.prototype.processTextInput.call(context, {
        kind: "delete",
        changes: [change(huge, "")],
      }),
    );
    assert.notEqual(context.cancelSuggestions.mock.callCount(), 0);
  });

  it("reads only bounded prefixes and never substitutes the tail of an oversized word", () => {
    const longWord = "z".repeat(400);
    const buffer = new TextBuffer({ text: "x".repeat(100_000) + " word " + longWord });
    const editor = { getBuffer: () => buffer };
    const read = mock.method(buffer, "getTextInRange");
    const context = { getWordCharacterRegex: () => /[a-z]/ };
    try {
      assert.equal(runtime.getPrefix.call(context, editor, new Point(0, 100_005)), "word");
      assert.equal(read.mock.callCount(), 1);
      const [[start, end]] = read.mock.calls.at(-1).arguments;
      assert.ok(end[1] - start[1] <= 128);
      assert.equal(runtime.getPrefix.call(context, editor, buffer.getEndPosition()), longWord);
      assert.equal(runtime.getPrefix.call(context, editor, new Point(0, 100_000)), "");
      for (const [[from, to]] of read.mock.calls.map((call) => call.arguments))
        assert.ok(to[1] - from[1] <= 4097);
    } finally {
      buffer.destroy();
    }
  });

  it("rejects an oversized inline range before reading it and skips empty range reads", () => {
    const InlineCompletionManager = require("../../lib/inline-completion-manager");
    const editor = lumine.workspace.buildTextEditor();
    editor.setText("a".repeat(100_000));
    const read = mock.method(editor, "getTextInBufferRange");
    const editorContext = { editor, context: { position: new Point(0, 50_000) } };
    const prepare = (item) =>
      InlineCompletionManager.prototype.prepareItem.call({ manager: {} }, editorContext, item);
    try {
      assert.equal(
        prepare({
          text: "short",
          range: [
            [0, 0],
            [0, 100_000],
          ],
        }),
        null,
      );
      assert.equal(prepare({ text: "short" })?.preview.text, "short");
      assert.equal(read.mock.callCount(), 0);
    } finally {
      editor.destroy();
    }
  });

  it("reevaluates the file blacklist during a silent asynchronous relocation", async () => {
    const buffer = new TextBuffer();
    const owner = { buffer, fileBlacklist: ["*.md"] };
    const gate = Promise.withResolvers();
    let name = "allowed.js";
    buffer.setFile({
      getPath: () => name,
      setPath: () => gate.promise,
      onDidChange: () => new Disposable(),
      existsSync: () => false,
    });
    const blocked = () => runtime.isCurrentFileBlackListed.call(owner);
    assert.equal(blocked(), false);
    const moving = buffer.relocateFile("blocked.md");
    try {
      name = "blocked.md";
      assert.equal(blocked(), true);
      name = "allowed.js";
      assert.equal(blocked(), false);
    } finally {
      gate.resolve();
      await moving;
      buffer.destroy();
    }
  });

  it("checks inline completion eligibility without copying the cursor list", () => {
    const InlineCompletionManager = require("../../lib/inline-completion-manager");
    const editor = lumine.workspace.buildTextEditor();
    editor.setText("two cursors");
    const getGrammarResult = {};
    mock.method(editor, "getGrammar", () => getGrammarResult);
    lumine.config.set("autocomplete.inlineCompletions", true);
    const manager = new InlineCompletionManager({ watchedEditors: new Set([editor]) });
    manager.register({ getInlineCompletions: () => [] });
    const readCursors = mock.method(editor, "getCursors");
    try {
      assert.equal(manager.canRequest(editor), true);
      assert.equal(readCursors.mock.callCount(), 0);

      editor.addCursorAtBufferPosition([0, 3]);
      readCursors.mock.resetCalls();
      assert.equal(manager.canRequest(editor), false);
      assert.equal(readCursors.mock.callCount(), 0);
    } finally {
      manager.dispose();
      editor.destroy();
    }
  });
});
