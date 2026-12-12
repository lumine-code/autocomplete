describe("Inline completion provider ownership", () => {
  let editor, manager, inline;

  beforeEach(async () => {
    const pack = await lumine.packages.activatePackage("language-text");
    await pack.resourceLoadPromise;
    lumine.config.set("autocomplete.inlineCompletions", true);
    const Manager = require("../lib/autocomplete-manager");
    const InlineCompletionManager = require("../lib/inline-completion-manager");
    editor = lumine.workspace.buildTextEditor({ autoHeight: false });
    editor.setText("abc");
    editor.setCursorBufferPosition([0, 3]);
    editor.setGrammar(lumine.grammars.grammarForScopeName("text.plain"));
    await editor.whenGrammarSettled();
    jasmine.attachToDOM(editor.getElement());
    manager = {
      editor,
      editorView: editor.getElement(),
      watchedEditors: new Set([editor]),
      suggestionList: { isActive: () => false },
      shouldSuppressActivationForEditorClasses: () => false,
      isCurrentFileBlackListed: () => false,
      captureCompletionContext: Manager.prototype.captureCompletionContext,
      isCompletionContextCurrent: Manager.prototype.isCompletionContextCurrent,
    };
    inline = new InlineCompletionManager(manager);
  });

  afterEach(() => {
    inline.dispose();
    editor.destroy();
  });

  it("skips a fallback removed and re-registered while the first provider waits", async () => {
    const first = Promise.withResolvers();
    const fallback = { getInlineCompletions: jasmine.createSpy("fallback").and.returnValue([]) };
    const old = inline.register(fallback);
    inline.register({ priority: 2, getInlineCompletions: () => first.promise });
    const pending = inline.request(editor, "invoked");
    old.dispose();
    inline.register(fallback);
    first.resolve([]);
    expect(await pending).toBeFalse();
    expect(fallback.getInlineCompletions).not.toHaveBeenCalled();
    await inline.request(editor, "invoked");
    expect(fallback.getInlineCompletions).toHaveBeenCalledTimes(1);
  });

  it("shares the invalidation subscription until the last owner retires", async () => {
    const gate = Promise.withResolvers();
    const dispose = jasmine.createSpy("dispose");
    const provider = {
      onDidInvalidateInlineCompletions: jasmine.createSpy("subscribe").and.returnValue({ dispose }),
      getInlineCompletions: jasmine.createSpy("complete").and.returnValue(gate.promise),
    };
    const first = inline.register(provider);
    const second = inline.register(provider);
    expect(provider.onDidInvalidateInlineCompletions).toHaveBeenCalledTimes(1);
    const pending = inline.request(editor, "invoked");
    const { signal } = provider.getInlineCompletions.calls.first().args[0];
    first.dispose();
    expect(signal.aborted).toBeFalse();
    expect(dispose).not.toHaveBeenCalled();
    second.dispose();
    expect(signal.aborted).toBeTrue();
    expect(dispose).toHaveBeenCalledTimes(1);
    gate.resolve([{ text: "late" }]);
    expect(await pending).toBeFalse();
    expect(inline.canAccept(editor)).toBeFalse();
  });

  it("retires a queued provider even if removing its invalidation listener fails", async () => {
    const gate = Promise.withResolvers();
    inline.register({ priority: 2, getInlineCompletions: () => gate.promise });
    const complete = jasmine.createSpy("retired provider");
    const old = inline.register({
      getInlineCompletions: complete,
      onDidInvalidateInlineCompletions: () => ({
        dispose() {
          throw new Error("cleanup failed");
        },
      }),
    });
    const pending = inline.request(editor, "invoked");
    expect(() => old.dispose()).toThrowError("cleanup failed");
    gate.resolve([]);
    expect(await pending).toBeFalse();
    expect(complete).not.toHaveBeenCalled();
  });

  it("checks an eligible provider and reads its shared replacement range once", async () => {
    const range = [
      [0, 0],
      [0, 3],
    ];
    const items = Array.from({ length: 20 }, (_, i) => ({ text: "abc" + i, range }));
    const eligible = jasmine.createSpy("eligible").and.returnValue(true);
    inline.register({ canProvideInlineCompletions: eligible, getInlineCompletions: () => items });
    const read = spyOn(editor, "getTextInBufferRange").and.callThrough();
    expect(await inline.request(editor, "invoked")).toBeTrue();
    expect(eligible).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
    expect(inline.canCycle(editor)).toBeTrue();
  });

  it("ignores a result after the requesting split loses ownership", async () => {
    const gate = Promise.withResolvers();
    inline.register({ getInlineCompletions: () => gate.promise });
    const pending = inline.request(editor, "invoked");
    const other = editor.copy();
    try {
      manager.editor = other;
      gate.resolve([{ text: "late" }]);
      expect(await pending).toBeFalse();
      expect(inline.hasRequest(editor)).toBeFalse();
    } finally {
      other.destroy();
    }
  });

  it("retires the original language mode even if the same grammar returns", async () => {
    const gate = Promise.withResolvers();
    inline.register({ getInlineCompletions: () => gate.promise });
    const grammar = editor.getGrammar();
    const pending = inline.request(editor, "invoked");
    editor.setGrammar(lumine.grammars.nullGrammar);
    editor.setGrammar(grammar);
    gate.resolve([{ text: "late" }]);
    expect(await pending).toBeFalse();
    expect(inline.canAccept(editor)).toBeFalse();
  });
});
