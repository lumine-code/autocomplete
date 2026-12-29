const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { openWithProvider } = require("../../spec/manager-fixture");
const { typeText } = require("../../spec/editor-input");
const { triggerAutocompletion, waitForAutocomplete } = require("../../spec/spec-helper");

let editor, editorView, mainModule, provider;
beforeEach(async (t) => {
  ({ editor, editorView, mainModule, provider } = await openWithProvider(t));
});

describe("when match.snippet is used", () => {
  beforeEach(() => {
    provider.getSuggestions = ({ prefix }) => {
      let list = [
        "method(${1:something})",
        "method2(${1:something})",
        "method3(${1:something})",
        "namespace\\\\method4(${1:something})",
      ];
      return list.map((snippet) => ({ snippet, replacementPrefix: prefix }));
    };
  });

  describe("when the snippets package is enabled", () => {
    beforeEach(() => lumine.packages.activatePackage("snippets"));

    it("displays the snippet without the `${1:}` in its own class", async () => {
      triggerAutocompletion(editor, true, "m");
      await waitForAutocomplete(editor);

      let wordElement = editorView.querySelector(".autocomplete span.word");
      assert.equal(wordElement.textContent, "method(something)");
      assert.equal(wordElement.querySelector(".snippet-completion").textContent, "something");

      let wordElements = editorView.querySelectorAll(".autocomplete span.word");
      assert.equal(wordElements.length, 4);
    });

    it("accepts the snippet when autocomplete:confirm is triggered", async () => {
      triggerAutocompletion(editor, true, "m");
      await waitForAutocomplete(editor);

      let suggestionListView = editorView.querySelector(
        ".autocomplete autocomplete-suggestion-list",
      );
      lumine.commands.dispatch(suggestionListView, "autocomplete:confirm");
      assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
      assert.equal(editor.getSelectedText(), "something");
    });

    it("escapes \\ in list to match snippet behavior", async () => {
      triggerAutocompletion(editor, true, "m");
      await waitForAutocomplete(editor);

      // Value in list
      let wordElements = editorView.querySelectorAll(".autocomplete span.word");
      assert.equal(wordElements.length, 4);
      assert.equal(wordElements[3].textContent, "namespace\\method4(something)");

      // Select last item
      lumine.commands.dispatch(editorView, "core:move-up");

      // Value in editor
      let suggestionListView = editorView.querySelector(
        ".autocomplete autocomplete-suggestion-list",
      );
      lumine.commands.dispatch(suggestionListView, "autocomplete:confirm");
      assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
      assert.equal(editor.getText(), "namespace\\method4(something)");
    });
  });
});

describe("when the matched prefix is highlighted", () => {
  it("highlights the prefix of the word in the suggestion list", async () => {
    provider.getSuggestions = ({ prefix }) => [{ text: "items", replacementPrefix: prefix }];

    assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));

    editor.moveToBottom();
    typeText(editor, "i");
    typeText(editor, "e");
    typeText(editor, "m");

    await waitForAutocomplete(editor);

    assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);

    let word = editorView.querySelector(".autocomplete li span.word");
    assert.equal(word.childNodes.length, 4);
    assert.ok(word.childNodes[0].classList.contains("character-match"));
    assert.equal(word.childNodes[0].textContent, "i");
    assert.equal(word.childNodes[1].nodeType, Node.TEXT_NODE);
    assert.equal(word.childNodes[1].textContent, "t");
    assert.ok(word.childNodes[2].classList.contains("character-match"));
    assert.equal(word.childNodes[2].textContent, "em");
    assert.equal(word.childNodes[3].nodeType, Node.TEXT_NODE);
    assert.equal(word.childNodes[3].textContent, "s");
  });

  it("highlights repeated characters in the prefix", async () => {
    provider.getSuggestions = ({ prefix }) => [{ text: "apply", replacementPrefix: prefix }];

    assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));

    editor.moveToBottom();
    typeText(editor, "a");
    typeText(editor, "p");
    typeText(editor, "p");

    await waitForAutocomplete(editor);

    assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);

    let word = editorView.querySelector(".autocomplete li span.word");
    assert.equal(word.childNodes.length, 2);
    assert.ok(word.childNodes[0].classList.contains("character-match"));
    assert.equal(word.childNodes[0].textContent, "app");
    assert.equal(word.childNodes[1].nodeType, Node.TEXT_NODE);
    assert.equal(word.childNodes[1].textContent, "ly");
  });

  describe("when the prefix does not match the word", () => {
    it("does not render any character-match spans", async () => {
      provider.getSuggestions = ({ prefix }) => [{ text: "omgnope", replacementPrefix: prefix }];

      editor.moveToBottom();
      typeText(editor, "x");
      typeText(editor, "y");
      typeText(editor, "z");

      await waitForAutocomplete(editor);

      assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);

      let characterMatches = editorView.querySelectorAll(
        ".autocomplete li span.word .character-match",
      );
      let text = editorView.querySelector(".autocomplete li span.word").textContent;
      assert.equal(characterMatches.length, 0);
      assert.equal(text, "omgnope");
    });

    describe("when the snippets package is enabled", () => {
      beforeEach(() => lumine.packages.activatePackage("snippets"));

      it("does not highlight the snippet html; ref issue 301", async () => {
        provider.getSuggestions = () => [{ snippet: "ab(${1:c})c" }];

        editor.moveToBottom();
        typeText(editor, "c");
        await waitForAutocomplete(editor);

        let word = editorView.querySelector(".autocomplete li span.word");
        let charMatch = editorView.querySelector(".autocomplete li span.word .character-match");
        assert.equal(word.textContent, "ab(c)c");
        assert.equal(charMatch.textContent, "c");
        assert.ok(charMatch.parentNode.classList.contains("snippet-completion"));
      });

      it("highlights visible snippet characters using the shared word-boundary score", async () => {
        provider.getSuggestions = () => [{ snippet: "abcde(${1:e}, ${1:f})f" }];

        editor.moveToBottom();
        typeText(editor, "c");
        typeText(editor, "e");
        typeText(editor, "f");
        await waitForAutocomplete(editor);

        let word = editorView.querySelector(".autocomplete li span.word");
        assert.equal(word.textContent, "abcde(e, f)f");

        let charMatches = editorView.querySelectorAll(
          ".autocomplete li span.word .character-match",
        );
        assert.equal(charMatches[0].textContent, "c");
        assert.ok(charMatches[0].parentNode.classList.contains("word"));
        assert.equal(charMatches[1].textContent, "e");
        // The visible placeholder starts a subword, so its e wins over
        // the inner e in abcde. No placeholder syntax is matched.
        assert.ok(charMatches[1].parentNode.classList.contains("snippet-completion"));
        assert.equal(charMatches[2].textContent, "f");
        assert.ok(charMatches[2].parentNode.classList.contains("snippet-completion"));
      });
    });
  });
});

describe("when a replacementPrefix is not specified", () => {
  beforeEach(() => {
    provider.getSuggestions = () => [{ text: "something" }];
  });

  it("replaces with the default input prefix", async () => {
    typeText(editor, "abc");
    triggerAutocompletion(editor, false, "m");
    await waitForAutocomplete(editor);

    assert.equal(editor.getText(), "abcm");

    assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
    let suggestionListView = editorView.querySelector(".autocomplete autocomplete-suggestion-list");
    lumine.commands.dispatch(suggestionListView, "autocomplete:confirm");
    assert.equal(editor.getText(), "something");
  });

  it("does not replace non-word prefixes with the chosen suggestion", async () => {
    typeText(editor, "abc");
    typeText(editor, ".");
    await waitForAutocomplete(editor);

    assert.equal(editor.getText(), "abc.");

    assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
    let suggestionListView = editorView.querySelector(".autocomplete autocomplete-suggestion-list");
    lumine.commands.dispatch(suggestionListView, "autocomplete:confirm");
    assert.equal(editor.getText(), "abc.something");
  });

  describe("providers using the 4.0 API", () => {
    it("replaces the entire prefix by default, regardless of the characters it contains", async () => {
      lumine.config.set("editor.nonWordCharacters", "-");
      provider = {
        scopeSelector: "*",
        inclusionPriority: 100,
        excludeLowerPriority: true,
        getSuggestions() {
          return [
            {
              text: "$food",
            },
          ];
        },
      };
      mainModule.consumeAutocomplete(provider, 4);

      editor.setText("");
      typeText(editor, "$food $fo");
      typeText(editor, "o");
      await waitForAutocomplete(editor);

      assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
      let suggestionListView = editorView.querySelector(
        ".autocomplete autocomplete-suggestion-list",
      );
      lumine.commands.dispatch(suggestionListView, "autocomplete:confirm");
      assert.equal(editor.getText(), "$food $food");
    });
  });
});

describe("when the same suggestion omits a replacement prefix", () => {
  const suggestion = Object.freeze({ text: "something" });

  beforeEach(() => {
    provider.getSuggestions = () => [suggestion];
  });

  it("recomputes the replacement prefix for every request", async () => {
    const manager = mainModule.autocompleteManager;
    for (const prefix of ["som", "somet"]) {
      editor.setText(prefix);
      editor.setCursorBufferPosition([0, prefix.length]);
      lumine.commands.dispatch(editorView, "autocomplete:activate");
      await waitForAutocomplete(editor);
      assert.equal(manager.suggestionList.getSelectedItem().replacementPrefix, prefix);
      lumine.commands.dispatch(editorView, "autocomplete:confirm");
      assert.equal(editor.getText(), "something");
    }
    assert.equal("replacementPrefix" in suggestion, false);
  });
});
