describe("Completion match ownership", () => {
  let matches, editor;
  const requestOwner = (options) => {
    const { captureCompletionContext, isCompletionContextCurrent } =
      require("../lib/autocomplete-manager").prototype;
    return { editor, captureCompletionContext, isCompletionContextCurrent, ...options };
  };
  beforeEach(async () => {
    const textGrammarPackage = await lumine.packages.activatePackage("language-text");
    await textGrammarPackage.resourceLoadPromise;
    matches = require("../lib/completion-matches");
    editor = lumine.workspace.buildTextEditor();
  });
  afterEach(() => editor.destroy());

  it("checks path revisions without rereading a stable path and rejects a round trip", () => {
    const buffer = editor.getBuffer();
    const owner = requestOwner();
    const context = owner.captureCompletionContext();
    const read = spyOn(buffer, "getPath").and.callThrough();
    for (let i = 0; i < 20; i++) expect(owner.isCompletionContextCurrent(context)).toBeTrue();
    expect(read).not.toHaveBeenCalled();
    buffer.setPath("temporary.js");
    buffer.setPath(null);
    expect(owner.isCompletionContextCurrent(context, { allowSuggestionChanges: true })).toBeFalse();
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
    const copyRanges = spyOn(editor, "getSelectedBufferRanges").and.callThrough();

    editor.getSelections()[0].setBufferRange(first, { reversed: true, autoscroll: false });
    expect(owner.isCompletionContextCurrent(context)).toBeTrue();

    editor.setSelectedBufferRanges([second, first, primary], { autoscroll: false });
    expect(editor.getLastCursor()).toBe(context.cursor);
    expect(owner.isCompletionContextCurrent(context)).toBeFalse();
    expect(owner.isCompletionContextCurrent(context, { allowCursorMovement: true })).toBeTrue();
    expect(copyRanges).not.toHaveBeenCalled();
  });

  it("rejects a replaced primary cursor even at the captured position", () => {
    editor.setText("abcdef");
    editor.setCursorBufferPosition([0, 1]);
    editor.addCursorAtBufferPosition([0, 3]);
    const owner = requestOwner();
    const context = owner.captureCompletionContext();

    editor.getLastSelection().destroy();
    editor.addCursorAtBufferPosition(context.position);
    expect(context.currentSelections()).toBeTrue();
    expect(owner.isCompletionContextCurrent(context)).toBeFalse();
  });

  it("reuses scoring for label highlights without calling the native matcher", () => {
    spyOn(lumine.tools.fuzzyMatcher, "match").and.throwError("Native rendering match");
    spyOn(lumine.tools.fuzzyMatcher, "setCandidates").and.throwError("Native ranking match");
    const item = { text: "hello" };
    const prepared = matches.matchSuggestion(item, "hlo");
    spyOn(lumine.tools.completionMatcher, "createQuery").and.throwError(
      "Prepared match was rescored",
    );
    expect(matches.characterMatches(item, "hello", "hlo")).toBe(prepared.matchIndices);
    expect(matches.characterMatches(item, "hello", "hlo")).toBe(prepared.matchIndices);
  });

  it("invalidates reused suggestions when prefix, filterText or display text changes", () => {
    const item = { text: "hello" };
    expect(matches.characterMatches(item, "hello", "hlo")).toEqual([0, 3, 4]);
    expect(matches.characterMatches(item, "hello", "hl")).toEqual([0, 2]);
    item.filterText = "unrelated";
    expect(matches.matchSuggestion(item, "hl")).toBeNull();
    item.filterText = "hello";
    expect(matches.characterMatches(item, "world", "hl")).toEqual([]);
    expect(matches.characterMatches(item, "hello", "hl")).toEqual([0, 2]);
  });

  it("keeps filterText ranking separate from label highlights and respects provider indices", () => {
    const item = { text: "@@@", filterText: "foo" };
    expect(matches.matchSuggestion(item, "fo")).not.toBeNull();
    expect(matches.characterMatches(item, "@@@", "fo")).toEqual([]);
    item.characterMatchIndices = [2];
    expect(matches.characterMatches(item, "@@@", "fo")).toEqual([2]);
  });

  it("reuses rejected candidates only for a compatible extension and rechecks deletion", () => {
    const item = { text: "hello" };
    expect(matches.matchSuggestion(item, "hz")).toBeNull();
    const extended = lumine.tools.completionMatcher.createQuery("hzo");
    spyOn(extended, "match").and.throwError("Rejected candidate was scored again");
    expect(matches.matchSuggestion(item, "hzo", extended)).toBeNull();
    expect(matches.matchSuggestion(item, "he")).not.toBeNull();
    item.text = "horizon";
    expect(matches.matchSuggestion(item, "hzo")).not.toBeNull();
  });

  it("bounds prepared query ownership and shares matches across fresh suggestion objects", () => {
    const owner = {};
    const first = matches.queryFor(owner, "he");
    const result = matches.matchSuggestion({ text: "hello" }, "he", first);
    expect(matches.matchSuggestion({ text: "hello" }, "he", matches.queryFor(owner, "he"))).toBe(
      result,
    );
    for (let i = 0; i < 9; i++) matches.queryFor(owner, `query${i}`);
    expect(matches.queryFor(owner, "he")).not.toBe(first);
  });

  it("passes cancellation to providers and skips ranking and display of an aborted response", async () => {
    const runtime = require("../lib/completion-runtime");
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
      filterSuggestions: jasmine.createSpy("obsolete ranking"),
      displaySuggestions: jasmine.createSpy("obsolete presentation"),
      mergeSuggestionsFromProviders: runtime.mergeSuggestionsFromProviders,
    });
    const result = runtime.getSuggestionsFromProviders.call(owner, {
      editor: owner.editor,
      prefix: "a",
    });
    owner.suggestionAbortController.abort();
    release([{ text: "abc" }]);
    await result;
    expect(signal.aborted).toBe(true);
    expect(owner.filterSuggestions).not.toHaveBeenCalled();
    expect(owner.displaySuggestions).not.toHaveBeenCalled();
  });

  it("releases completed requests without cancelling them on the next request", async () => {
    const runtime = require("../lib/completion-runtime");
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
      expect(owner.suggestionAbortController).toBeNull();
    }
    expect(signals.every((signal) => !signal.aborted)).toBeTrue();
    owner.providerManager.applicableProviders = () => [];
    expect(runtime.getSuggestionsFromProviders.call(owner, {})).toBeUndefined();
    expect(owner.suggestionAbortController).toBeNull();
  });

  it("keeps publication cancellable without releasing a newer request's controller", async () => {
    const runtime = require("../lib/completion-runtime");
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
    expect(firstController.signal.aborted).toBeTrue();
    publish();
    await first;
    expect(owner.suggestionAbortController).toBe(secondController);
    expect(secondController.signal.aborted).toBeFalse();
    answer([{ text: "abc" }]);
    await second;
    expect(owner.suggestionAbortController).toBeNull();
  });

  for (const synchronous of [true, false]) {
    it(`releases a ${synchronous ? "throwing" : "rejecting"} provider without cancelling its sibling`, async () => {
      const runtime = require("../lib/completion-runtime");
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
        displaySuggestions: jasmine.createSpy("failed publication"),
      });
      spyOn(console, "error");
      const pending = runtime.getSuggestionsFromProviders.call(owner, {
        editor: owner.editor,
        prefix: "a",
      });
      await failed;
      expect(siblingSignal.aborted).toBeFalse();
      releaseSibling([{ text: "abc" }]);
      await pending;
      expect(owner.suggestionAbortController).toBeNull();
      expect(owner.displaySuggestions.calls.mostRecent().args[0][0].text).toBe("abc");
      expect(console.error).toHaveBeenCalledWith("Unable to read completion provider", error);
    });
  }

  it("does not let a late response overwrite the prefix of a reused current suggestion", async () => {
    const runtime = require("../lib/completion-runtime");
    const suggestion = Object.freeze({ text: "abc" });
    let release;
    const pending = new Promise((resolve) => (release = resolve));
    const provider = {
      getSuggestions: (options) => (options.prefix === "a" ? pending : [suggestion]),
    };
    const owner = requestOwner({
      editorLabels: [],
      providerManager: { applicableProviders: () => [provider] },
      displaySuggestions: jasmine.createSpy("current presentation"),
      mergeSuggestionsFromProviders: runtime.mergeSuggestionsFromProviders,
    });
    const oldRequest = runtime.getSuggestionsFromProviders.call(owner, {
      editor: owner.editor,
      prefix: "a",
    });
    await runtime.getSuggestionsFromProviders.call(owner, { editor: owner.editor, prefix: "ab" });
    const shown = owner.displaySuggestions.calls.mostRecent().args[0][0];
    expect(shown.replacementPrefix).toBe("ab");
    release([suggestion]);
    await oldRequest;
    expect("replacementPrefix" in suggestion).toBeFalse();
    expect(shown.replacementPrefix).toBe("ab");
    expect(owner.displaySuggestions).toHaveBeenCalledTimes(1);
  });

  it("uses the scoring normalization for prefix tiers and first-character restrictions", () => {
    const runtime = require("../lib/completion-runtime");
    lumine.config.set("autocomplete.firstCharacterMustMatch", true);
    const items = [{ text: "ΟΣΑ" }, { text: "Σ" }];
    expect(runtime.filterSuggestions(items, { prefix: "ς" }).map((item) => item.text)).toEqual([
      "Σ",
    ]);
    expect(
      runtime.filterSuggestions([{ text: "ΟΣΑ" }, { text: "ΟΣ" }], { prefix: "ος" })[0].text,
    ).toBe("ΟΣ");
  });
});
