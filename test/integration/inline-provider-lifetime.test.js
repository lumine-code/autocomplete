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

  function captureAutomaticRequests(t) {
    const callbacks = [];
    const schedule = window.setTimeout.bind(window);
    t.mock.method(window, "setTimeout", (callback, delay, ...args) => {
      const handle = schedule(callback, delay, ...args);
      if (delay === 180) {
        window.clearTimeout(handle);
        callbacks.push(callback);
      }
      return handle;
    });
    return callbacks;
  }

  it("checks automatic availability only after the latest pause and keeps the popup in front", async (t) => {
    const pending = captureAutomaticRequests(t);
    const eligible = t.mock.fn(() => false);
    const provide = t.mock.fn(() => [{ text: "def" }]);
    inline.register({ canProvideInlineCompletions: eligible, getInlineCompletions: provide });
    for (let i = 0; i < 24; i++) inline.schedule(editor);
    assert.equal(eligible.mock.callCount(), 0);
    assert.equal(pending.length, 24);
    for (const callback of pending.slice(0, -1)) await callback();
    assert.equal(eligible.mock.callCount(), 0);
    await pending.at(-1)();
    assert.equal(eligible.mock.callCount(), 1);
    assert.equal(inline.timer, null);
    assert.equal(provide.mock.callCount(), 0);
    assert.ok(!inline.runtime, "a disabled backend must not load the inline view");

    eligible.mock.mockImplementation(() => true);
    inline.schedule(editor);
    manager.suggestionList.isActive = () => true;
    await pending.at(-1)();
    assert.equal(eligible.mock.callCount(), 1);
    assert.equal(provide.mock.callCount(), 0);
    manager.suggestionList.isActive = () => false;
    inline.schedule(editor);
    await pending.at(-1)();
    assert.equal(provide.mock.callCount(), 1);
    assert.equal(provide.mock.calls[0].arguments[0].triggerKind, "automatic");
    assert.equal(inline.canAccept(editor), true);
  });

  it("keeps a newer timer scheduled inside an availability check", async (t) => {
    const pending = captureAutomaticRequests(t);
    const provide = t.mock.fn(() => []);
    const eligible = t.mock.fn(() => true);
    eligible.mock.mockImplementationOnce(() => {
      inline.schedule(editor);
      return true;
    });
    inline.register({ canProvideInlineCompletions: eligible, getInlineCompletions: provide });
    inline.schedule(editor);
    await pending[0]();
    assert.equal(provide.mock.callCount(), 0);
    assert.equal(pending.length, 2);
    assert.ok(inline.timer != null, "keep the replacement timer");
    await pending[1]();
    assert.equal(provide.mock.callCount(), 1);
    assert.equal(inline.timer, null);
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

  it("keeps a replacement request started while the old provider is being aborted", async () => {
    const first = Promise.withResolvers();
    const next = Promise.withResolvers();
    let replacement,
      requested = false;
    const provide = mock.fn(({ signal }) => {
      if (requested) return next.promise;
      requested = true;
      signal.addEventListener(
        "abort",
        () => {
          replacement = inline.request(editor, "invoked");
        },
        { once: true },
      );
      return first.promise;
    });
    inline.register({ getInlineCompletions: provide });
    const old = inline.request(editor, "invoked");
    const superseded = inline.request(editor, "invoked");
    first.resolve([{ text: "obsolete" }]);
    next.resolve([{ text: "current" }]);
    assert.equal(await old, false);
    assert.equal(await superseded, false);
    assert.equal(await replacement, true);
    assert.equal(provide.mock.callCount(), 2);
    assert.equal(inline.canAccept(editor), true);
  });

  for (const action of ["cancel", "dispose"]) {
    it(`does not reopen on provider abort during ${action}`, async () => {
      const gate = Promise.withResolvers();
      let nested;
      const provide = mock.fn(({ signal }) => {
        signal.addEventListener(
          "abort",
          () => {
            nested = inline.request(editor, "invoked");
          },
          { once: true },
        );
        return gate.promise;
      });
      inline.register({ getInlineCompletions: provide });
      const old = inline.request(editor, "invoked");
      inline[action]();
      gate.resolve([{ text: "retired" }]);
      assert.equal(await old, false);
      assert.equal(await nested, false);
      assert.equal(provide.mock.callCount(), 1);
      assert.equal(inline.hasRequest(editor), false);
      assert.equal(inline.canAccept(editor), false);
    });
  }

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
