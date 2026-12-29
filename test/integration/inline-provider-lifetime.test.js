const { describe, beforeEach, afterEach, it, mock } = require("node:test");
const assert = require("node:assert/strict");
beforeEach(require("../../spec/spec-helper").prepare);
describe("Inline completion provider ownership", () => {
  let editor, manager, inline;

  beforeEach(async () => {
    const pack = await lumine.packages.activatePackage("language-text");
    await pack.resourceLoadPromise;
    lumine.config.set("autocomplete.inlineCompletions", true);
    const Manager = require("../../lib/autocomplete-manager");
    const { InlineProviders } = require("../../lib/provider-manager");
    editor = lumine.workspace.buildTextEditor({ autoHeight: false });
    editor.setText("abc");
    editor.setCursorBufferPosition([0, 3]);
    editor.setGrammar(lumine.grammars.grammarForScopeName("text.plain"));
    await editor.whenGrammarSettled();
    globalThis.attachToDOM(editor.getElement());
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
    inline = new InlineProviders(manager);
  });

  afterEach(() => {
    inline.dispose();
    editor.destroy();
  });

  it("publishes only the next ghost when cycling between suggestions", async () => {
    inline.register({ getInlineCompletions: () => [{ text: "first" }, { text: "second" }] });
    assert.equal(await inline.request(editor, "invoked"), true);
    const updates = [];
    const subscription = editor.onDidUpdateDecorations(() => {
      updates.push(editor.getElement().style.getPropertyValue("--autocomplete-inline-ghost-text"));
    });
    try {
      assert.equal(inline.cycle(editor), true);
      assert.deepEqual(updates, ['"second"']);
      assert.equal(inline.canAccept(editor), true);
      assert.equal(editor.getText(), "abc");
    } finally {
      subscription.dispose();
    }
  });

  for (const reason of ["fold", "detach"]) {
    it(`retires a preview and its request when the anchor disappears on ${reason}`, async () => {
      editor.setText("abc\ndef\nghi");
      editor.setCursorBufferPosition([1, 3]);
      const element = editor.getElement();
      let signal;
      inline.register({
        getInlineCompletions(request) {
          signal = request.signal;
          return [{ text: " ghost\nmore" }];
        },
      });
      assert.equal(await inline.request(editor, "invoked"), true);
      assert.equal(element.classList.contains("autocomplete-inline-active"), true);
      if (reason === "fold") editor.foldBufferRowRange(0, 1);
      else element.remove();
      assert.equal(signal.aborted, true);
      assert.equal(inline.hasRequest(editor), false);
      assert.equal(element.classList.contains("autocomplete-inline-active"), false);
      assert.equal(element.style.getPropertyValue("--autocomplete-inline-ghost-text"), "");
    });
  }

  it("stops building a multiline preview if its first decoration detaches the editor", async () => {
    inline.register({ getInlineCompletions: () => [{ text: " ghost\nmore" }] });
    const subscription = editor.onDidAddDecoration((decoration) => {
      if (decoration.getProperties().class === "autocomplete-inline-ghost-end")
        editor.getElement().remove();
    });
    try {
      assert.equal(await inline.request(editor, "invoked"), false);
      assert.equal(inline.hasRequest(editor), false);
      assert.equal(editor.getDecorations({ type: "block" }).length, 0);
    } finally {
      subscription.dispose();
    }
  });

  it("can retire a queued provider before loading the preview and handle the first live request", async (t) => {
    const load = t.mock.method(require("node:module"), "_load");
    const requests = () =>
      load.mock.calls.filter(({ arguments: args }) => args[0] === "./inline-completion-manager")
        .length;
    const dispose = t.mock.fn();
    const retired = t.mock.fn();
    const edge = inline.register({
      getInlineCompletions: retired,
      onDidInvalidateInlineCompletions: () => ({ dispose }),
    });
    assert.equal(inline.canRequest(editor), true);
    assert.equal(inline.canAccept(editor), false);
    assert.equal(inline.canCycle(editor), false);
    inline.schedule(editor);
    edge.dispose();
    assert.equal(dispose.mock.callCount(), 1);
    assert.equal(inline.timer, null);
    assert.equal(await inline.request(editor, "invoked"), false);
    assert.equal(requests(), 0);
    assert.equal(retired.mock.callCount(), 0);
    const live = inline.register({ getInlineCompletions: () => [{ text: "def" }] });
    assert.equal(await inline.request(editor, "invoked"), true);
    assert.equal(requests(), 1);
    assert.equal(inline.canAccept(editor), true);
    live.dispose();
    assert.equal(inline.hasRequest(editor), false);
  });

  it("skips a fallback removed and re-registered while the first provider waits", async () => {
    const first = Promise.withResolvers();
    const result = [];
    const fallback = { getInlineCompletions: mock.fn(() => result) };
    const old = inline.register(fallback);
    inline.register({ priority: 2, getInlineCompletions: () => first.promise });
    const pending = inline.request(editor, "invoked");
    old.dispose();
    inline.register(fallback);
    first.resolve([]);
    assert.equal(await pending, false);
    assert.equal(fallback.getInlineCompletions.mock.callCount(), 0);
    await inline.request(editor, "invoked");
    assert.equal(fallback.getInlineCompletions.mock.callCount(), 1);
  });

  it("shares the invalidation subscription until the last owner retires", async () => {
    const gate = Promise.withResolvers();
    const dispose = mock.fn();
    const result = { dispose };
    const provider = {
      onDidInvalidateInlineCompletions: mock.fn(() => result),
      getInlineCompletions: mock.fn(() => gate.promise),
    };
    const first = inline.register(provider);
    const second = inline.register(provider);
    assert.equal(provider.onDidInvalidateInlineCompletions.mock.callCount(), 1);
    const pending = inline.request(editor, "invoked");
    const { signal } = provider.getInlineCompletions.mock.calls[0].arguments[0];
    first.dispose();
    assert.equal(signal.aborted, false);
    assert.equal(dispose.mock.callCount(), 0);
    second.dispose();
    assert.equal(signal.aborted, true);
    assert.equal(dispose.mock.callCount(), 1);
    gate.resolve([{ text: "late" }]);
    assert.equal(await pending, false);
    assert.equal(inline.canAccept(editor), false);
  });

  it("retires a queued provider even if removing its invalidation listener fails", async () => {
    const gate = Promise.withResolvers();
    inline.register({ priority: 2, getInlineCompletions: () => gate.promise });
    const complete = mock.fn();
    const old = inline.register({
      getInlineCompletions: complete,
      onDidInvalidateInlineCompletions: () => ({
        dispose() {
          throw new Error("cleanup failed");
        },
      }),
    });
    const pending = inline.request(editor, "invoked");
    assert.throws(() => old.dispose(), { message: "cleanup failed" });
    gate.resolve([]);
    assert.equal(await pending, false);
    assert.equal(complete.mock.callCount(), 0);
  });

  it("checks an eligible provider and reads its shared replacement range once", async () => {
    const range = [
      [0, 0],
      [0, 3],
    ];
    const items = Array.from({ length: 20 }, (_, i) => ({ text: "abc" + i, range }));
    const eligible = mock.fn(() => true);
    inline.register({ canProvideInlineCompletions: eligible, getInlineCompletions: () => items });
    const read = mock.method(editor, "getTextInBufferRange");
    assert.equal(await inline.request(editor, "invoked"), true);
    assert.equal(eligible.mock.callCount(), 1);
    assert.equal(read.mock.callCount(), 1);
    assert.equal(inline.canCycle(editor), true);
  });

  it("ignores a result after the requesting split loses ownership", async () => {
    const gate = Promise.withResolvers();
    inline.register({ getInlineCompletions: () => gate.promise });
    const pending = inline.request(editor, "invoked");
    const other = editor.copy();
    try {
      manager.editor = other;
      gate.resolve([{ text: "late" }]);
      assert.equal(await pending, false);
      assert.equal(inline.hasRequest(editor), false);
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
    assert.equal(await pending, false);
    assert.equal(inline.canAccept(editor), false);
  });
});
