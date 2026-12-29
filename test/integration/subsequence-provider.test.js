const { describe, beforeEach, afterEach, it, mock } = require("node:test");
const assert = require("node:assert/strict");
const specDirectory = require("node:path").resolve(__dirname, "../../spec");
beforeEach(require("../../spec/spec-helper").prepare);
const { TextEditor } = require("lumine");
const { conditionPromise } = require("../../spec/spec-helper");
const path = require("path");

let suggestionsForPrefix = async (provider, editor, prefix, options) => {
  await editor.whenGrammarSettled();
  let bufferPosition = editor.getCursorBufferPosition();
  const [scopeDescriptor] = await editor.getScopeDescriptorsForBufferPositions([bufferPosition]);
  let suggestions = provider.getSuggestions({ editor, bufferPosition, prefix, scopeDescriptor });
  if (options && options.raw) {
    return suggestions;
  } else {
    if (suggestions) {
      return (await suggestions).map((sug) => sug.text);
    } else {
      return [];
    }
  }
};

describe("SubsequenceProvider", () => {
  let [editor, mainModule, provider] = [];

  beforeEach(async () => {
    const textGrammarPackage = await lumine.packages.activatePackage("language-text");
    await textGrammarPackage.resourceLoadPromise;
    lumine.workspace.project.setPaths([path.join(specDirectory, "fixtures")]);

    // Set to live completion
    lumine.config.set("autocomplete.enableAutoActivation", true);
    lumine.config.set("autocomplete.defaultProvider", "Subsequence");

    // Set the completion delay
    lumine.config.set("autocomplete.autoActivationDelay", 100);

    // Disable locality bonus
    lumine.config.set("autocomplete.useLocalityBonus", false);

    let workspaceElement = lumine.views.getView(lumine.workspace);
    globalThis.attachToDOM(workspaceElement);

    editor = await lumine.workspace.open("sample.js");
    await lumine.packages.activatePackage("language-javascript");
    mainModule = (await lumine.packages.activatePackage("autocomplete")).mainModule;

    await conditionPromise(
      () => mainModule.autocompleteManager && mainModule.autocompleteManager.ready,
    );
    // This suite exercises the buffer-search implementation. The manager's
    // built-in provider is a lazy service facade, covered by integration specs.
    const SubsequenceProvider = require("../../lib/subsequence-provider");
    provider = new SubsequenceProvider();
  });

  afterEach(() => provider?.dispose());

  it("never scans null-grammar buffers as completion sources for another document", async () => {
    const source = lumine.workspace.buildTextEditor();
    source.setText("quicksuspendedword");
    const registration = lumine.textEditors.add(source, { role: "document" });
    const scan = mock.method(source.getBuffer(), "findWordCandidates");
    try {
      source.setGrammar(lumine.grammars.nullGrammar);
      lumine.config.set("autocomplete.includeCompletionsFromAllBuffers", true);
      assert.ok(
        !(await suggestionsForPrefix(provider, editor, "quick")).includes("quicksuspendedword"),
      );
      assert.equal(scan.mock.callCount(), 0);
      source.setGrammar(editor.getGrammar());
      assert.ok(
        (await suggestionsForPrefix(provider, editor, "quick")).includes("quicksuspendedword"),
      );
      assert.notEqual(scan.mock.callCount(), 0);
    } finally {
      registration.dispose();
      source.destroy();
    }
  });

  it("aborts a source scan and drops its words when None is selected", async () => {
    let finish;
    const findWordCandidatesResult = new Promise((resolve) => {
      finish = resolve;
    });
    const scan = mock.method(
      editor.getBuffer(),
      "findWordCandidates",
      () => findWordCandidatesResult,
    );
    const pending = provider.bufferToSubsequenceMatches("quick", "", editor, editor.getBuffer());
    const signal = scan.mock.calls.at(-1).arguments[1].signal;
    editor.setGrammar(lumine.grammars.nullGrammar);
    assert.equal(signal.aborted, true);
    finish([{ word: "quicksuspendedword" }]);
    assert.deepEqual(await pending, []);
  });

  it("skips empty remote scans only for refinements of the same search window", async () => {
    const source = lumine.workspace.buildTextEditor();
    source.setGrammar(editor.getGrammar());
    source.setText("qzabCandidate" + "\n".repeat(12) + "other");
    source.moveToBottom();
    const registration = lumine.textEditors.add(source, { role: "fragment" });
    const buffer = source.getBuffer();
    const scan = mock.method(buffer, "findWordCandidates");
    provider.maxSearchRowDelta = 2;
    const find = (prefix, extra = "") =>
      provider.bufferToSubsequenceMatches(prefix, extra, editor, buffer);
    try {
      assert.deepEqual(await find("qz"), []);
      assert.deepEqual(await find("qza"), []);
      assert.deepEqual(await find("qzab"), []);
      assert.equal(scan.mock.callCount(), 1);
      assert.deepEqual(await find("q"), []);
      assert.deepEqual(await find("qz", "_"), []);
      assert.equal(scan.mock.callCount(), 3);

      source.moveToTop();
      assert.equal((await find("qza", "_"))[0].word, "qzabCandidate");
      assert.deepEqual(await find("xyz"), []);
      source.setText("xyzabc" + "\n".repeat(12) + "other");
      source.moveToTop();
      assert.equal((await find("xyza"))[0].word, "xyzabc");
    } finally {
      registration.dispose();
      source.destroy();
    }
  });

  it("does not treat an aborted remote search as a completed miss", async () => {
    const source = lumine.workspace.buildTextEditor();
    source.setGrammar(editor.getGrammar());
    source.setText("qzabCandidate");
    const registration = lumine.textEditors.add(source, { role: "fragment" });
    const buffer = source.getBuffer();
    const controller = new AbortController();
    try {
      const request = provider.bufferToSubsequenceMatches(
        "qz",
        "",
        editor,
        buffer,
        controller.signal,
      );
      controller.abort();
      assert.deepEqual(await request, []);
      const matches = await provider.bufferToSubsequenceMatches("qza", "", editor, buffer);
      assert.equal(matches[0].word, "qzabCandidate");
    } finally {
      registration.dispose();
      source.destroy();
    }
  });

  it("runs a completion ", async () => {
    const suggestions = await suggestionsForPrefix(provider, editor, "quick");
    assert.ok(suggestions.includes("quicksort"));
  });

  it("searches around the requesting cursor when another split is thousands of rows away", async () => {
    editor.setText("distantCandidate\n" + "\n".repeat(9000) + "nearbyCandidate\n");
    const split = editor.copy();
    const registration = lumine.textEditors.add(split, { role: "document" });
    try {
      split.setCursorBufferPosition([1, 0]);
      editor.setCursorBufferPosition([9002, 0]);
      assert.ok(
        (await suggestionsForPrefix(provider, editor, "nearby")).includes("nearbyCandidate"),
      );
      assert.ok(
        (await suggestionsForPrefix(provider, split, "distant")).includes("distantCandidate"),
      );
    } finally {
      registration.dispose();
      split.destroy();
    }
  });

  it("drops a closing split without enumerating unrelated editors", async () => {
    const split = editor.copy();
    const registration = lumine.textEditors.add(split, { role: "document" });
    const all = mock.method(lumine.textEditors, "getEditors");
    try {
      provider.unwatchBuffer(split);
      assert.equal(all.mock.callCount(), 0);
      assert.ok((await suggestionsForPrefix(provider, editor, "quick")).includes("quicksort"));
    } finally {
      registration.dispose();
      split.destroy();
    }
  });

  it("drops a late candidate after the last source is unregistered and reopened", async () => {
    const source = lumine.workspace.buildTextEditor();
    source.setGrammar(editor.getGrammar());
    const buffer = source.getBuffer();
    const pending = Promise.withResolvers();
    mock.method(buffer, "findWordCandidates", () => pending.promise);
    let lease = lumine.textEditors.add(source, { role: "fragment" });
    try {
      const request = provider.bufferToSubsequenceMatches("quick", "", editor, buffer);
      lease.dispose();
      lease = lumine.textEditors.add(source, { role: "fragment" });
      pending.resolve([{ word: "quickStaleCandidate" }]);
      assert.deepEqual(await request, []);
    } finally {
      lease.dispose();
      source.destroy();
    }
  });

  for (const change of ["reopened", "edited", "switched to None"]) {
    it(`drops completed words from a source ${change} while waiting for a different buffer`, async () => {
      const source = lumine.workspace.buildTextEditor();
      source.setGrammar(editor.getGrammar());
      const buffer = source.getBuffer();
      const slow = Promise.withResolvers();
      const scanned = Promise.withResolvers();
      let lease = lumine.textEditors.add(source, { role: "fragment" });
      mock.method(provider, "bufferToSubsequenceMatches", (_prefix, _extra, _editor, target) => {
        if (target !== buffer) return slow.promise;
        scanned.resolve();
        return Promise.resolve([{ word: "quickRetiredSource", score: 1 }]);
      });
      lumine.config.set("autocomplete.includeCompletionsFromAllBuffers", true);
      try {
        const suggestions = suggestionsForPrefix(provider, editor, "quick");
        await scanned.promise;
        if (change === "reopened") {
          lease.dispose();
          lease = lumine.textEditors.add(source, { role: "fragment" });
        } else if (change === "edited") source.setText("new text");
        else source.setGrammar(lumine.grammars.nullGrammar);
        slow.resolve([]);
        assert.ok(!(await suggestions).includes("quickRetiredSource"));
      } finally {
        slow.resolve([]);
        lease.dispose();
        source.destroy();
      }
    });
  }

  it("uses absolute source coordinates when the search window starts far from row zero", async () => {
    const lines = Array(8000).fill("");
    lines[6999] = "targetWord";
    editor.setText(lines.join("\n"));
    editor.setCursorBufferPosition([7000, 0]);
    await editor.whenGrammarSettled();
    const batchedScopes = Boolean(editor.getBuffer().getLanguageMode().asynchronousSyntax);
    const scope = mock.method(
      editor,
      batchedScopes ? "getScopeDescriptorsForBufferPositions" : "scopeDescriptorForBufferPosition",
    );
    assert.ok((await suggestionsForPrefix(provider, editor, "taw")).includes("targetWord"));
    assert.equal(
      globalThis
        .callArgs(scope)
        .some(([positions]) =>
          (batchedScopes ? positions : [positions]).some(
            (position) => position.row === 6999 && position.column === 0,
          ),
        ),
      true,
    );
  });

  it("releases owned buffer observers and discards pending results on disposal", async () => {
    const { subscription } = provider.watchedBuffers.get(editor.getBuffer());
    const pending = suggestionsForPrefix(provider, editor, "quick");
    provider.dispose();
    assert.equal(subscription.disposed, true);
    assert.equal(provider.watchedBuffers.size, 0);
    assert.deepEqual(await pending, []);
  });

  it("adds words to the symbol list after they have been written", async () => {
    let suggestions = await suggestionsForPrefix(provider, editor, "anew");
    assert.ok(!suggestions.includes("aNewFunction"));

    editor.insertText("function aNewFunction(){};");
    editor.insertText(" ");
    suggestions = await suggestionsForPrefix(provider, editor, "anew");

    assert.ok(suggestions.includes("aNewFunction"));
  });

  it("adds words after they have been added to a scope that is not a direct match for the selector", async () => {
    let suggestions = await suggestionsForPrefix(provider, editor, "some");
    assert.ok(!suggestions.includes("somestring"));

    editor.insertText('abc = "somestring"');
    editor.insertText(" ");
    suggestions = await suggestionsForPrefix(provider, editor, "some");

    assert.ok(suggestions.includes("somestring"));
  });

  it("removes words from the symbol list when they do not exist in the buffer", async () => {
    editor.moveToBottom();
    editor.moveToBeginningOfLine();

    let suggestions = await suggestionsForPrefix(provider, editor, "anew");
    assert.ok(!suggestions.includes("aNewFunction"));

    editor.insertText("function aNewFunction(){};");
    editor.moveToEndOfLine();
    suggestions = await suggestionsForPrefix(provider, editor, "anew");

    assert.ok(suggestions.includes("aNewFunction"));

    editor.setCursorBufferPosition([13, 21]);
    editor.backspace();
    editor.moveToTop();
    suggestions = await suggestionsForPrefix(provider, editor, "anew");

    assert.ok(suggestions.includes("aNewFunctio"));
    assert.ok(!suggestions.includes("aNewFunction"));
  });

  it("does not return the prefix as a suggestion", async () => {
    lumine.config.set("editor.nonWordCharacters", "-");
    lumine.config.set("autocomplete.extraWordCharacters", "-");

    editor.moveToBottom();
    editor.insertText("--qu");

    let suggestions = await suggestionsForPrefix(provider, editor, "--qu");

    assert.ok(!suggestions.includes("--qu"));
  });

  it("does not return the word under the cursors when are multiple cursors", async () => {
    editor.moveToBottom();
    editor.setText("\n\n\n");
    editor.setCursorBufferPosition([0, 0]);
    editor.addCursorAtBufferPosition([1, 0]);
    editor.addCursorAtBufferPosition([2, 0]);
    editor.insertText("omg");

    const suggestions = await suggestionsForPrefix(provider, editor, "omg");
    assert.ok(!suggestions.includes("omg"));
  });

  it("does not output suggestions from the other buffer", async () => {
    await lumine.packages.activatePackage("language-text");
    const otherEditor = await lumine.workspace.open("other-buffer.txt");
    const suggestions = await suggestionsForPrefix(provider, otherEditor, "item");

    assert.equal(suggestions.length, 0);
  });

  describe("search range", () => {
    it("includes the full range when the buffer is smaller than the max range", () => {
      const range = provider.clampedRange(500, 25, 100);
      assert.ok(range.start.row < 0);
      assert.ok(range.end.row > 100);
    });

    it("returns the expected result when cursor is close to end of large buffer", () => {
      const range = provider.clampedRange(100, 450, 500);
      assert.ok(range.start.row < 350);
    });

    it("returns the expected result when cursor is close to beginning of large buffer", () => {
      const range = provider.clampedRange(100, 50, 500);
      assert.ok(range.end.row > 100);
    });
  });

  describe("when autocomplete.minimumWordLength is > 1", () => {
    beforeEach(() => lumine.config.set("autocomplete.minimumWordLength", 3));

    it("only returns results when the prefix is at least the min word length", async () => {
      editor.insertText("function aNewFunction(){};");

      const results = await Promise.all(
        ["", "a", "an", "ane", "anew"].map((text) => suggestionsForPrefix(provider, editor, text)),
      );

      assert.ok(!results[0].includes("aNewFunction"));
      assert.ok(!results[1].includes("aNewFunction"));
      assert.ok(!results[2].includes("aNewFunction"));
      assert.ok(results[3].includes("aNewFunction"));
      assert.ok(results[4].includes("aNewFunction"));
    });
  });

  describe("when autocomplete.minimumWordLength is 0", () => {
    beforeEach(() => lumine.config.set("autocomplete.minimumWordLength", 0));

    it("only returns results when the prefix is at least the min word length", async () => {
      editor.insertText("function aNewFunction(){};");
      const testResultPairs = [
        ["", false],
        ["a", true],
        ["an", true],
        ["ane", true],
        ["anew", true],
      ];

      const results = await Promise.all(
        testResultPairs.map((t) => suggestionsForPrefix(provider, editor, t[0])),
      );

      results.forEach((result, idx) => {
        if (testResultPairs[idx][1]) {
          assert.ok(result.includes("aNewFunction"));
        } else {
          assert.ok(!result.includes("aNewFunction"));
        }
      });
    });
  });

  describe("when the editor's path changes", () => {
    it("continues to track changes on the new path", async () => {
      let buffer = editor.getBuffer();

      assert.equal(provider.watchedBuffers.get(buffer).editors.has(editor), true);

      let suggestions = await suggestionsForPrefix(provider, editor, "qu");
      assert.ok(suggestions.includes("quicksort"));
      buffer.setPath("cats.js");
      assert.equal(provider.watchedBuffers.get(buffer).editors.has(editor), true);
      editor.moveToBottom();
      editor.moveToBeginningOfLine();

      const results = await Promise.all([
        suggestionsForPrefix(provider, editor, "qu"),
        suggestionsForPrefix(provider, editor, "anew"),
      ]);

      assert.ok(results[0].includes("quicksort"));
      assert.ok(!results[1].includes("aNewFunction"));
      editor.insertText("function aNewFunction(){};");
      suggestions = await suggestionsForPrefix(provider, editor, "anew");

      assert.ok(suggestions.includes("aNewFunction"));
    });
  });

  describe("when editor.nonWordCharacters changes", () => {
    it("includes characters that are included in the `autocomplete.extraWordCharacters` setting or not excluded in the `editor.nonWordCharacters` setting", async () => {
      const scopeSelector = editor.getRootScopeDescriptor().getScopeChain();
      editor.insertText("good$noodles good-beef ");

      lumine.config.set("editor.nonWordCharacters", "$-", { scopeSelector });
      let sugs = await suggestionsForPrefix(provider, editor, "good");
      assert.ok(!sugs.includes("good$noodles"));
      assert.ok(!sugs.includes("good-beef"));

      lumine.config.set("autocomplete.extraWordCharacters", "-", { scopeSelector });
      sugs = await suggestionsForPrefix(provider, editor, "good");
      assert.ok(sugs.includes("good-beef"));
      assert.ok(!sugs.includes("good$noodles"));

      lumine.config.set("editor.nonWordCharacters", "-", { scopeSelector });
      sugs = await suggestionsForPrefix(provider, editor, "good");
      assert.ok(sugs.includes("good-beef"));
      assert.ok(sugs.includes("good$noodles"));
    });
  });

  describe("when includeCompletionsFromAllBuffers is enabled", () => {
    beforeEach(async () => {
      lumine.config.set("autocomplete.includeCompletionsFromAllBuffers", true);

      await lumine.packages.activatePackage("language-text");
      editor = await lumine.workspace.open("other-buffer.txt");
    });

    afterEach(() => {
      lumine.config.set("autocomplete.includeCompletionsFromAllBuffers", false);
    });

    it("outputs unique suggestions", async () => {
      editor.setCursorBufferPosition([7, 0]);

      const suggestions = await suggestionsForPrefix(provider, editor, "qu");
      assert.equal(suggestions.length, 2);
    });

    it("outputs suggestions from the other buffer", async () => {
      editor.setCursorBufferPosition([7, 0]);

      const suggestions = await suggestionsForPrefix(provider, editor, "item");
      assert.equal(suggestions[0], "items");
    });
  });

  describe("when the symbols config contains a list of suggestion objects", () => {
    beforeEach(() => {
      editor.setText("// abcomment");

      let commentConfig = {
        comment: { selector: ".comment" },
        builtin: {
          suggestions: [
            { nope: "nope1", rightLabel: "will not be added to the suggestions" },
            { text: "abcd", rightLabel: "one", type: "function" },
            [],
          ],
        },
      };
      lumine.config.set("autocomplete.symbols", commentConfig, {
        scopeSelector: ".source.js .comment",
      });
    });

    it("adds the suggestion objects to the results", async () => {
      // Using the comment config
      editor.setCursorBufferPosition([0, 2]);

      const suggestions = await suggestionsForPrefix(provider, editor, "ab", { raw: true });

      assert.equal(suggestions.length, 2);
      assert.equal(suggestions[0].text, "abcd");
      assert.equal(suggestions[0].type, "function");
      assert.equal(suggestions[0].rightLabel, "one");
      assert.equal(suggestions[1].text, "abcomment");
      assert.equal(suggestions[1].type, "comment");
    });
  });

  describe("when the legacy completions array is used", () => {
    beforeEach(() => {
      editor.setText("// abcomment");
      lumine.config.set("editor.completions", ["abcd", "abcde", "abcdef"], {
        scopeSelector: ".source.js .comment",
      });
    });

    it("uses the config for the scope under the cursor", async () => {
      // Using the comment config
      editor.setCursorBufferPosition([0, 2]);

      const suggestions = await suggestionsForPrefix(provider, editor, "ab", { raw: true });

      assert.equal(suggestions.length, 4);
      assert.equal(suggestions[0].text, "abcd");
      assert.equal(suggestions[0].type, "builtin");
      assert.equal(suggestions[3].text, "abcomment");
      assert.equal(suggestions[3].type, "");
    });
  });

  it("adds words to the wordlist with unicode characters", async () => {
    lumine.config.set("autocomplete.enableExtendedUnicodeSupport", true);

    let suggestions = await suggestionsForPrefix(provider, editor, "somē", { raw: true });
    assert.equal(suggestions.length, 0);

    editor.insertText("somēthingNew");
    editor.insertText(" ");
    suggestions = await suggestionsForPrefix(provider, editor, "somē", { raw: true });

    assert.equal(suggestions.length, 1);
  });

  it("does not throw errors when findWordsWithSubsequence jobs are cancelled due to rapid buffer changes", async () => {
    editor.setText("");

    const promises = [];
    for (let i = 0; i < 50; i++) {
      editor.insertText("x");
      promises.push(suggestionsForPrefix(provider, editor, editor.getText(), { raw: true }));
    }

    await Promise.all(promises);
  });

  describe("when using a non-workspace editor", () => {
    it("completes from the editor's own buffer and the open workspace buffers", async () => {
      // Create a TextEditor that is NOT part of the workspace
      // (e.g., a search field or a watch pane editor)
      const nonWorkspaceEditor = new TextEditor();
      try {
        nonWorkspaceEditor.setGrammar(lumine.grammars.grammarForScopeName("text.plain"));
        nonWorkspaceEditor.setText("function testWord() {}");

        const suggestions = await suggestionsForPrefix(provider, nonWorkspaceEditor, "test");
        assert.ok(suggestions.includes("testWord"));

        // Words from open workspace buffers are offered too, since the panel
        // editor's own buffer holds only the entry being typed.
        const workspaceSuggestions = await suggestionsForPrefix(
          provider,
          nonWorkspaceEditor,
          "quick",
        );
        assert.ok(workspaceSuggestions.includes("quicksort"));
      } finally {
        nonWorkspaceEditor.destroy();
      }
    });

    it("does not crash when includeCompletionsFromAllBuffers includes untracked buffers", async () => {
      lumine.config.set("autocomplete.includeCompletionsFromAllBuffers", true);

      // Create a non-workspace editor
      const nonWorkspaceEditor = new TextEditor();
      try {
        nonWorkspaceEditor.setGrammar(lumine.grammars.grammarForScopeName("text.plain"));
        nonWorkspaceEditor.setText("untrackedWord");

        // Get suggestions from the workspace editor - this should not crash
        // even though there's a non-workspace editor with an untracked buffer
        const suggestions = await suggestionsForPrefix(provider, editor, "quick");

        assert.ok(suggestions.includes("quicksort"));

        lumine.config.set("autocomplete.includeCompletionsFromAllBuffers", false);
      } finally {
        nonWorkspaceEditor.destroy();
      }
    });

    it("shares words between fragment editors, like notebook cells", async () => {
      const cellA = new TextEditor();
      cellA.setGrammar(lumine.grammars.grammarForScopeName("text.plain"));
      cellA.setText("cable = 1");
      const registrationA = lumine.textEditors.add(cellA, { role: "fragment" });
      const cellB = new TextEditor();
      cellB.setGrammar(lumine.grammars.grammarForScopeName("text.plain"));
      const registrationB = lumine.textEditors.add(cellB, { role: "fragment" });

      const suggestions = await suggestionsForPrefix(provider, cellB, "cab");
      assert.ok(suggestions.includes("cable"));

      registrationA.dispose();
      registrationB.dispose();
      cellA.destroy();
      cellB.destroy();
    });

    it("does not source completions from viewers or inputs", async () => {
      const viewer = new TextEditor();
      viewer.setGrammar(lumine.grammars.grammarForScopeName("text.plain"));
      viewer.setText("backstageword = 1");
      const viewerRegistration = lumine.textEditors.add(viewer, { role: "viewer" });
      const mini = new TextEditor({ mini: true });
      mini.setGrammar(lumine.grammars.grammarForScopeName("text.plain"));
      mini.setText("minifiedword");
      const miniRegistration = lumine.textEditors.add(mini, { role: "input" });
      const input = new TextEditor();
      input.setGrammar(lumine.grammars.grammarForScopeName("text.plain"));
      input.setText("formfieldword");
      const inputRegistration = lumine.textEditors.add(input, { role: "input" });

      const asker = new TextEditor();

      asker.setGrammar(lumine.grammars.grammarForScopeName("text.plain"));
      assert.ok(
        !(await suggestionsForPrefix(provider, asker, "backstage")).includes("backstageword"),
      );
      assert.ok(
        !(await suggestionsForPrefix(provider, asker, "minified")).includes("minifiedword"),
      );
      assert.ok(
        !(await suggestionsForPrefix(provider, asker, "formfield")).includes("formfieldword"),
      );

      viewerRegistration.dispose();
      miniRegistration.dispose();
      inputRegistration.dispose();
      viewer.destroy();
      mini.destroy();
      input.destroy();
      asker.destroy();
    });

    it("stops sourcing a fragment's buffer when it is unregistered", async () => {
      const cell = new TextEditor();
      cell.setGrammar(lumine.grammars.grammarForScopeName("text.plain"));
      cell.setText("cadence = 1");
      const registration = lumine.textEditors.add(cell, { role: "fragment" });

      const asker = new TextEditor();

      asker.setGrammar(lumine.grammars.grammarForScopeName("text.plain"));
      assert.ok((await suggestionsForPrefix(provider, asker, "caden")).includes("cadence"));

      registration.dispose();
      assert.ok(!(await suggestionsForPrefix(provider, asker, "caden")).includes("cadence"));

      cell.destroy();
      asker.destroy();
    });

    it("handles bufferToSubsequenceMatches gracefully for an untracked buffer", async () => {
      const nonWorkspaceEditor = new TextEditor();
      try {
        nonWorkspaceEditor.setGrammar(lumine.grammars.grammarForScopeName("text.plain"));
        nonWorkspaceEditor.setText("function anotherTestWord() {}");

        // An untracked buffer that does not belong to the requesting editor
        // yields no matches instead of throwing
        const matches = await provider.bufferToSubsequenceMatches(
          "another",
          "",
          editor,
          nonWorkspaceEditor.getBuffer(),
        );
        assert.equal(Array.isArray(matches), true);
        assert.equal(matches.length, 0);

        // The requesting editor's own untracked buffer is searched directly
        const ownMatches = await provider.bufferToSubsequenceMatches(
          "another",
          "",
          nonWorkspaceEditor,
          nonWorkspaceEditor.getBuffer(),
        );
        assert.ok(ownMatches.map((m) => m.word).includes("anotherTestWord"));
      } finally {
        nonWorkspaceEditor.destroy();
      }
    });
  });
});
