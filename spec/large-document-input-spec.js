const { Disposable, Point, Range, TextBuffer } = require("lumine");

describe("bounded autocomplete input", () => {
  let runtime, Manager;
  beforeEach(() => {
    runtime = require("../lib/completion-runtime");
    Manager = require("../lib/autocomplete-manager");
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
      refreshAfterInput: jasmine.createSpy("refreshAfterInput"),
      getPrefix: () => "",
      cancelSuggestions: jasmine.createSpy("cancelAll"),
    };
    expect(() =>
      Manager.prototype.processTextInput.call(context, {
        kind: "insert",
        text: "log",
        changes: [change(huge, huge)],
      }),
    ).not.toThrow();
    expect(context.refreshAfterInput).toHaveBeenCalledWith(null, false);
    expect(() =>
      Manager.prototype.processTextInput.call(context, {
        kind: "delete",
        changes: [change(huge, "")],
      }),
    ).not.toThrow();
    expect(context.cancelSuggestions).toHaveBeenCalled();
  });

  it("reads only bounded prefixes and never substitutes the tail of an oversized word", () => {
    const longWord = "z".repeat(400);
    const buffer = new TextBuffer({ text: "x".repeat(100_000) + " word " + longWord });
    const editor = { getBuffer: () => buffer };
    const read = spyOn(buffer, "getTextInRange").and.callThrough();
    const context = { getWordCharacterRegex: () => /[a-z]/ };
    try {
      expect(runtime.getPrefix.call(context, editor, new Point(0, 100_005))).toBe("word");
      expect(read.calls.count()).toBe(1);
      const [[start, end]] = read.calls.mostRecent().args;
      expect(end[1] - start[1]).toBeLessThanOrEqual(128);
      expect(runtime.getPrefix.call(context, editor, buffer.getEndPosition())).toBe(longWord);
      expect(runtime.getPrefix.call(context, editor, new Point(0, 100_000))).toBe("");
      for (const [[from, to]] of read.calls.allArgs())
        expect(to[1] - from[1]).toBeLessThanOrEqual(4097);
    } finally {
      buffer.destroy();
    }
  });

  it("rejects an oversized inline range before reading it and skips empty range reads", () => {
    const InlineCompletionManager = require("../lib/inline-completion-manager");
    const editor = lumine.workspace.buildTextEditor();
    editor.setText("a".repeat(100_000));
    const read = spyOn(editor, "getTextInBufferRange").and.callThrough();
    const editorContext = { editor, context: { position: new Point(0, 50_000) } };
    const prepare = (item) =>
      InlineCompletionManager.prototype.prepareItem.call({ manager: {} }, editorContext, item);
    try {
      expect(
        prepare({
          text: "short",
          range: [
            [0, 0],
            [0, 100_000],
          ],
        }),
      ).toBeNull();
      expect(prepare({ text: "short" })?.preview.text).toBe("short");
      expect(read).not.toHaveBeenCalled();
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
    expect(blocked()).toBeFalse();
    const moving = buffer.relocateFile("blocked.md");
    try {
      name = "blocked.md";
      expect(blocked()).toBeTrue();
      name = "allowed.js";
      expect(blocked()).toBeFalse();
    } finally {
      gate.resolve();
      await moving;
      buffer.destroy();
    }
  });

  it("checks inline completion eligibility without copying the cursor list", () => {
    const InlineCompletionManager = require("../lib/inline-completion-manager");
    const editor = lumine.workspace.buildTextEditor();
    editor.setText("two cursors");
    spyOn(editor, "getGrammar").and.returnValue({});
    lumine.config.set("autocomplete.inlineCompletions", true);
    const manager = new InlineCompletionManager({ watchedEditors: new Set([editor]) });
    manager.register({ getInlineCompletions: () => [] });
    const readCursors = spyOn(editor, "getCursors").and.callThrough();
    try {
      expect(manager.canRequest(editor)).toBeTrue();
      expect(readCursors).not.toHaveBeenCalled();

      editor.addCursorAtBufferPosition([0, 3]);
      readCursors.calls.reset();
      expect(manager.canRequest(editor)).toBeFalse();
      expect(readCursors).not.toHaveBeenCalled();
    } finally {
      manager.dispose();
      editor.destroy();
    }
  });
});
