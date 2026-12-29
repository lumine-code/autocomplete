const { describe, beforeEach, afterEach, it, mock } = require("node:test");
const assert = require("node:assert/strict");
beforeEach(require("../../spec/spec-helper").prepare);
describe("Completion match ownership", () => {
  let matches, editor;
  const requestOwner = (options) => {
    const { captureCompletionContext, isCompletionContextCurrent } =
      require("../../lib/autocomplete-manager").prototype;
    return { editor, captureCompletionContext, isCompletionContextCurrent, ...options };
  };
  beforeEach(async () => {
    const textGrammarPackage = await lumine.packages.activatePackage("language-text");
    await textGrammarPackage.resourceLoadPromise;
    matches = require("../../lib/completion-matches");
    editor = lumine.workspace.buildTextEditor();
  });
  afterEach(() => editor.destroy());

  it("checks path revisions without rereading a stable path and rejects a round trip", () => {
    const buffer = editor.getBuffer();
    const owner = requestOwner();
    const context = owner.captureCompletionContext();
    const read = mock.method(buffer, "getPath");
    for (let i = 0; i < 20; i++) assert.equal(owner.isCompletionContextCurrent(context), true);
    assert.equal(read.mock.callCount(), 0);
    buffer.setPath("temporary.js");
    buffer.setPath(null);
    assert.equal(
      owner.isCompletionContextCurrent(context, { allowSuggestionChanges: true }),
      false,
    );
  });

  it("checks ordered completion ranges without copying the current selections", () => {
    editor.setText("abcdef");
    const first = [
      [0, 0],
      [0, 1],
    ];
    const second = [
      [0, 3],
      [0, 3],
    ];
    const primary = [
      [0, 5],
      [0, 5],
    ];
    editor.setSelectedBufferRanges([first, second, primary], { autoscroll: false });
    const owner = requestOwner();
    const context = owner.captureCompletionContext();
    const copyRanges = mock.method(editor, "getSelectedBufferRanges");

    editor.getSelections()[0].setBufferRange(first, { reversed: true, autoscroll: false });
    assert.equal(owner.isCompletionContextCurrent(context), true);

    editor.setSelectedBufferRanges([second, first, primary], { autoscroll: false });
    assert.equal(editor.getLastCursor(), context.cursor);
    assert.equal(owner.isCompletionContextCurrent(context), false);
    assert.equal(owner.isCompletionContextCurrent(context, { allowCursorMovement: true }), true);
    assert.equal(copyRanges.mock.callCount(), 0);
  });

  it("rejects a replaced primary cursor even at the captured position", () => {
    editor.setText("abcdef");
    editor.setCursorBufferPosition([0, 1]);
    editor.addCursorAtBufferPosition([0, 3]);
    const owner = requestOwner();
    const context = owner.captureCompletionContext();

    editor.getLastSelection().destroy();
    editor.addCursorAtBufferPosition(context.position);
    assert.equal(context.currentSelections(), true);
    assert.equal(owner.isCompletionContextCurrent(context), false);
  });

  it("reuses scoring for label highlights without calling the native matcher", () => {
    mock.method(lumine.tools.fuzzyMatcher, "match", () => {
      throw new Error("Native rendering match");
    });
    mock.method(lumine.tools.fuzzyMatcher, "setCandidates", () => {
      throw new Error("Native ranking match");
    });
    const item = { text: "hello" };
    const prepared = matches.matchSuggestion(item, "hlo");
    mock.method(lumine.tools.completionMatcher, "createQuery", () => {
      throw new Error("Prepared match was rescored");
    });
    assert.equal(matches.characterMatches(item, "hello", "hlo"), prepared.matchIndices);
    assert.equal(matches.characterMatches(item, "hello", "hlo"), prepared.matchIndices);
  });

  it("keeps request metadata private to its own plain frozen copy", () => {
    const { normalizeItem, getCompletionItemContext } = require("../../lib/completion-item");
    const symbol = Symbol("source");
    const source = Object.freeze({ text: "alpha", [symbol]: "label" });
    const provider = Object.freeze({});
    const item = normalizeItem(source, { prefix: "a", provider });
    const other = normalizeItem(source, { prefix: "al", provider });
    assert.ok(Object.isFrozen(item) && item !== source);
    assert.ok(Object.getPrototypeOf(item) === Object.prototype);
    assert.deepEqual(Reflect.ownKeys(item), ["text", "replacementPrefix", "provider", symbol]);
    assert.deepEqual(item, { text: "alpha", [symbol]: "label", replacementPrefix: "a", provider });
    assert.ok(getCompletionItemContext(item).source === source);
    assert.ok(getCompletionItemContext(other).source === source);
    assert.equal(getCompletionItemContext(item).prefix, "a");
    assert.equal(getCompletionItemContext(other).prefix, "al");
    assert.equal(getCompletionItemContext(source), undefined);
    assert.equal(getCompletionItemContext({ ...item }), undefined);
  });

  it("invalidates reused suggestions when prefix, filterText or display text changes", () => {
    const item = { text: "hello" };
    assert.deepEqual(matches.characterMatches(item, "hello", "hlo"), [0, 3, 4]);
    assert.deepEqual(matches.characterMatches(item, "hello", "hl"), [0, 2]);
    item.filterText = "unrelated";
    assert.equal(matches.matchSuggestion(item, "hl"), null);
    item.filterText = "hello";
    assert.deepEqual(matches.characterMatches(item, "world", "hl"), []);
    assert.deepEqual(matches.characterMatches(item, "hello", "hl"), [0, 2]);
  });

  it("keeps filterText ranking separate from label highlights and respects provider indices", () => {
    const item = { text: "@@@", filterText: "foo" };
    assert.notEqual(matches.matchSuggestion(item, "fo"), null);
    assert.deepEqual(matches.characterMatches(item, "@@@", "fo"), []);
    item.characterMatchIndices = [2];
    assert.deepEqual(matches.characterMatches(item, "@@@", "fo"), [2]);
  });

  it("reuses rejected candidates only for a compatible extension and rechecks deletion", () => {
    const item = { text: "hello" };
    assert.equal(matches.matchSuggestion(item, "hz"), null);
    const extended = lumine.tools.completionMatcher.createQuery("hzo");
    mock.method(extended, "match", () => {
      throw new Error("Rejected candidate was scored again");
    });
    assert.equal(matches.matchSuggestion(item, "hzo", extended), null);
    assert.notEqual(matches.matchSuggestion(item, "he"), null);
    item.text = "horizon";
    assert.notEqual(matches.matchSuggestion(item, "hzo"), null);
  });

  it("keeps all ranked candidates when only the leading labels retain highlight data", () => {
    const { normalizeItem, getCompletionItemContext } = require("../../lib/completion-item");
    const runtime = require("../../lib/completion-runtime");
    const source = ["alpine", "alpha", "algebra", "almanac"].map((text, index) =>
      Object.freeze({ text, sortText: String(4 - index) }),
    );
    const items = source.map((value) => normalizeItem(value, { prefix: "al" }));
    const ranked = runtime.filterSuggestions(items, { prefix: "al" }, 2);
    assert.deepEqual(
      ranked.map((r) => r.text),
      ["almanac", "algebra", "alpha", "alpine"],
    );
    assert.ok(getCompletionItemContext(ranked[0]).match);
    assert.equal(getCompletionItemContext(ranked[3]).match, undefined);
    assert.deepEqual(matches.characterMatches(ranked[3], "alpine", "al"), [0, 1]);
    assert.ok(getCompletionItemContext(ranked[3]).source === source[0]);
    const wide = runtime.filterSuggestions(items, { prefix: "al" }, 4);
    assert.ok(wide.every((item, index) => item === ranked[index]));
    assert.ok(getCompletionItemContext(wide[3]).match);
  });

  it("bounds prepared query ownership and shares matches across fresh suggestion objects", () => {
    const owner = {};
    const first = matches.queryFor(owner, "he");
    const result = matches.matchSuggestion({ text: "hello" }, "he", first);
    assert.equal(
      matches.matchSuggestion({ text: "hello" }, "he", matches.queryFor(owner, "he")),
      result,
    );
    for (let i = 0; i < 9; i++) matches.queryFor(owner, `query${i}`);
    assert.notEqual(matches.queryFor(owner, "he"), first);
  });

  it("passes cancellation to providers and skips ranking and display of an aborted response", async () => {
    const runtime = require("../../lib/completion-runtime");
    let release, signal;
    const pending = new Promise((resolve) => (release = resolve));
    const provider = {
      filterSuggestions: true,
      getSuggestions(options) {
        signal = options.signal;
        return pending;
      },
    };
    const owner = requestOwner({
      editorLabels: [],
      providerManager: { applicableProviders: () => [provider] },
      filterSuggestions: mock.fn(),
      displaySuggestions: mock.fn(),
      mergeSuggestionsFromProviders: runtime.mergeSuggestionsFromProviders,
    });
    const result = runtime.getSuggestionsFromProviders.call(owner, {
      editor: owner.editor,
      prefix: "a",
    });
    owner.suggestionAbortController.abort();
    release([{ text: "abc" }]);
    await result;
    assert.equal(signal.aborted, true);
    assert.equal(owner.filterSuggestions.mock.callCount(), 0);
    assert.equal(owner.displaySuggestions.mock.callCount(), 0);
  });

  it("releases completed requests without cancelling them on the next request", async () => {
    const runtime = require("../../lib/completion-runtime");
    const signals = [];
    const owner = requestOwner({
      editorLabels: [],
      providerManager: {
        applicableProviders: () => [
          {
            getSuggestions({ signal }) {
              signals.push(signal);
              return [{ text: "abc" }];
            },
          },
        ],
      },
      displaySuggestions: () => {},
      mergeSuggestionsFromProviders: runtime.mergeSuggestionsFromProviders,
    });
    for (const prefix of ["a", "ab", "abc"]) {
      await runtime.getSuggestionsFromProviders.call(owner, { editor: owner.editor, prefix });
      assert.equal(owner.suggestionAbortController, null);
    }
    assert.equal(
      signals.every((signal) => !signal.aborted),
      true,
    );
    owner.providerManager.applicableProviders = () => [];
    assert.equal(runtime.getSuggestionsFromProviders.call(owner, {}), undefined);
    assert.equal(owner.suggestionAbortController, null);
  });

  it("keeps publication cancellable without releasing a newer request's controller", async () => {
    const runtime = require("../../lib/completion-runtime");
    let publish, publishing, answer;
    const visible = new Promise((resolve) => {
      publishing = resolve;
    });
    const pendingAnswer = new Promise((resolve) => {
      answer = resolve;
    });
    const owner = requestOwner({
      providerManager: {
        applicableProviders: () => [
          {
            getSuggestions: ({ prefix }) => (prefix === "a" ? [{ text: "abc" }] : pendingAnswer),
          },
        ],
      },
      mergeSuggestionsFromProviders: runtime.mergeSuggestionsFromProviders,
      displaySuggestions: (_, { prefix }) =>
        prefix === "a"
          ? new Promise((resolve) => {
              publish = resolve;
              publishing();
            })
          : undefined,
    });
    const first = runtime.getSuggestionsFromProviders.call(owner, {
      editor: owner.editor,
      prefix: "a",
    });
    await visible;
    const firstController = owner.suggestionAbortController;
    const second = runtime.getSuggestionsFromProviders.call(owner, {
      editor: owner.editor,
      prefix: "ab",
    });
    const secondController = owner.suggestionAbortController;
    assert.equal(firstController.signal.aborted, true);
    publish();
    await first;
    assert.equal(owner.suggestionAbortController, secondController);
    assert.equal(secondController.signal.aborted, false);
    answer([{ text: "abc" }]);
    await second;
    assert.equal(owner.suggestionAbortController, null);
  });

  for (const synchronous of [true, false]) {
    it(`releases a ${synchronous ? "throwing" : "rejecting"} provider without cancelling its sibling`, async () => {
      const runtime = require("../../lib/completion-runtime");
      let siblingSignal, releaseSibling, notifyFailure;
      const failed = new Promise((resolve) => (notifyFailure = resolve));
      const error = new Error("provider failed");
      const owner = requestOwner({
        providerManager: {
          applicableProviders: () => [
            {
              getSuggestions({ signal }) {
                signal.addEventListener("abort", notifyFailure, { once: true });
                if (synchronous) throw error;
                return Promise.reject(error);
              },
            },
            {
              getSuggestions({ signal }) {
                siblingSignal = signal;
                return new Promise((resolve) => (releaseSibling = resolve));
              },
            },
          ],
        },
        mergeSuggestionsFromProviders: runtime.mergeSuggestionsFromProviders,
        displaySuggestions: mock.fn(),
      });
      mock.method(console, "error", () => {});
      const pending = runtime.getSuggestionsFromProviders.call(owner, {
        editor: owner.editor,
        prefix: "a",
      });
      await failed;
      assert.equal(siblingSignal.aborted, false);
      releaseSibling([{ text: "abc" }]);
      await pending;
      assert.equal(owner.suggestionAbortController, null);
      assert.equal(owner.displaySuggestions.mock.calls.at(-1).arguments[0][0].text, "abc");
      globalThis.assertCalledWith(console.error, "Unable to read completion provider", error);
    });
  }

  it("does not let a late response overwrite the prefix of a reused current suggestion", async () => {
    const runtime = require("../../lib/completion-runtime");
    const suggestion = Object.freeze({ text: "abc" });
    let release;
    const pending = new Promise((resolve) => (release = resolve));
    const provider = {
      getSuggestions: (options) => (options.prefix === "a" ? pending : [suggestion]),
    };
    const owner = requestOwner({
      editorLabels: [],
      providerManager: { applicableProviders: () => [provider] },
      displaySuggestions: mock.fn(),
      mergeSuggestionsFromProviders: runtime.mergeSuggestionsFromProviders,
    });
    const oldRequest = runtime.getSuggestionsFromProviders.call(owner, {
      editor: owner.editor,
      prefix: "a",
    });
    await runtime.getSuggestionsFromProviders.call(owner, { editor: owner.editor, prefix: "ab" });
    const shown = owner.displaySuggestions.mock.calls.at(-1).arguments[0][0];
    assert.equal(shown.replacementPrefix, "ab");
    release([suggestion]);
    await oldRequest;
    assert.equal("replacementPrefix" in suggestion, false);
    assert.equal(shown.replacementPrefix, "ab");
    assert.equal(owner.displaySuggestions.mock.callCount(), 1);
  });

  it("uses the scoring normalization for prefix tiers and first-character restrictions", () => {
    const runtime = require("../../lib/completion-runtime");
    lumine.config.set("autocomplete.firstCharacterMustMatch", true);
    const items = [{ text: "ΟΣΑ" }, { text: "Σ" }];
    assert.deepEqual(
      runtime.filterSuggestions(items, { prefix: "ς" }).map((item) => item.text),
      ["Σ"],
    );
    assert.equal(
      runtime.filterSuggestions([{ text: "ΟΣΑ" }, { text: "ΟΣ" }], { prefix: "ος" })[0].text,
      "ΟΣ",
    );
  });
});
