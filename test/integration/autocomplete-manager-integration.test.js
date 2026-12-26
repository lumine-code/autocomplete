const { describe, beforeEach, it, mock } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const specDirectory = require("node:path").resolve(__dirname, "../../spec");
beforeEach(require("../../spec/spec-helper").prepare);
const { typeText, deleteText } = require("../../spec/editor-input");
const { TextEditor } = require("lumine");
const {
  conditionPromise,
  timeoutPromise,
  triggerAutocompletion,
  waitForAutocomplete,
  waitForAutocompleteToDisappear,
  waitForDeferredSuggestions,
  buildIMECompositionEvent,
} = require("../../spec/spec-helper");
let temp = require("@lumine-code/fs-temp").track();
const path = require("path");
const SNIPPETS_PATH = path.join(specDirectory, "..", "..", "snippets");

let NodeTypeText = 3;

function simulateClick(element) {
  element.dispatchEvent(new PointerEvent("mousedown", { bubbles: true, cancelable: true }));
  element.dispatchEvent(new PointerEvent("mouseup", { bubbles: true, cancelable: true }));
  element.dispatchEvent(new PointerEvent("click", { bubbles: true, cancelable: true }));
}

describe("Autocomplete Manager integration", () => {
  let autocompleteManager, editor, editorView, gutterWidth, mainModule, workspaceElement;

  let pixelLeftForBufferPosition = (bufferPosition) => {
    const gutter = editorView.querySelector(".gutter");

    gutterWidth = gutter.offsetWidth;
    let left = editorView.pixelPositionForBufferPosition(bufferPosition).left;
    left += editorView.offsetLeft;
    left += gutterWidth;
    left += Math.round(editorView.getBoundingClientRect().left);
    return `${Math.round(left)}px`;
  };

  beforeEach(async () => {
    const textGrammarPackage = await lumine.packages.activatePackage("language-text");
    await textGrammarPackage.resourceLoadPromise;
    lumine.workspace.project.setPaths([path.join(specDirectory, "fixtures")]);

    gutterWidth = null;
    // Set to live completion
    lumine.config.set("autocomplete.enableAutoActivation", true);
    lumine.config.set("editor.fontSize", "16");

    // Set the completion delay
    lumine.config.set("autocomplete.autoActivationDelay", 100);

    workspaceElement = lumine.views.getView(lumine.workspace);
    globalThis.attachToDOM(workspaceElement);

    lumine.config.set("autocomplete.maxVisibleSuggestions", 10);
    lumine.config.set("autocomplete.consumeSuffix", true);
  });

  describe("when an external provider is registered", () => {
    let provider;

    beforeEach(async () => {
      editor = await lumine.workspace.open("");
      editorView = lumine.views.getView(editor);
      mainModule = (await lumine.packages.activatePackage("autocomplete")).mainModule;
      await conditionPromise(() => mainModule.autocompleteManager);
      await mainModule.autocompleteManager.prepareCompletion();

      provider = {
        scopeSelector: "*",
        inclusionPriority: 2,
        excludeLowerPriority: true,
        getSuggestions() {
          let list = ["ab", "abc", "abcd", "abcde"];
          return list.map((text) => ({ text }));
        },
      };
      mainModule.consumeAutocomplete(provider, 3);
    });

    it("calls the provider's onDidInsertSuggestion method when it exists", async () => {
      provider.onDidInsertSuggestion = mock.fn();

      triggerAutocompletion(editor, true, "a");
      await waitForAutocomplete(editor);

      const suggestionListView = editorView.querySelector(
        ".autocomplete autocomplete-suggestion-list",
      );
      lumine.commands.dispatch(suggestionListView, "autocomplete:confirm");

      assert.notEqual(provider.onDidInsertSuggestion.mock.callCount(), 0);

      const {
        editor: insertedEditor,
        triggerPosition,
        suggestion,
      } = provider.onDidInsertSuggestion.mock.calls.at(-1).arguments[0];
      assert.equal(insertedEditor, editor);
      assert.deepEqual(triggerPosition.toArray(), [0, 1]);
      assert.equal(suggestion.text, "ab");
    });

    it("closes the suggestion list on Save As when autosave is enabled", async () => {
      lumine.config.set("autosave.enabled", true);
      const filePath = path.join(temp.mkdirSync(), "completion.txt");
      await editor.saveAs(filePath);

      typeText(editor, "a");
      await waitForAutocomplete(editor);

      // Keep the backing path stable so a path change cannot dismiss the list.
      await editor.saveAs(filePath);
      assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
    });

    it("does not show suggestions after a word has been confirmed", async () => {
      assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
      for (let i = 0; i < "red".length; i++) {
        let c = "red"[i];
        typeText(editor, c);
      }
      await waitForAutocomplete(editor);

      assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
      lumine.commands.dispatch(editorView, "autocomplete:confirm");
      assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
    });

    it("works after closing one of the copied tabs", async () => {
      const copied = await lumine.workspace.copyPaneItem(editor, {
        sourcePane: lumine.workspace.paneForItem(editor),
        splitDirection: "right",
      });
      copied.pane.destroy();
      assert.equal(editor.isDestroyed(), false);
      lumine.workspace.paneForItem(editor).activate();
      editorView.focus();

      editor.insertNewline();
      typeText(editor, "f");

      await waitForAutocomplete(editor);

      assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
    });

    it("closes the suggestion list when entering an empty string (e.g. carriage return)", async () => {
      assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
      typeText(editor, "a");
      await waitForAutocomplete(editor);

      assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
      typeText(editor, "\r");
      assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
    });

    it("it refocuses the editor after pressing enter", async () => {
      assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
      typeText(editor, "a");
      await waitForAutocomplete(editor);

      assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
      typeText(editor, "\n");
      assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
      assert.ok(editorView.contains(document.activeElement));
    });

    it("it hides the suggestion list when the user keeps typing", async () => {
      mock.method(provider, "getSuggestions", ({ prefix }) =>
        ["acd", "ade"].filter((t) => t.startsWith(prefix)).map((t) => ({ text: t })),
      );

      assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));

      // Trigger an autocompletion
      editor.moveToBottom();
      typeText(editor, "a");
      await waitForAutocomplete(editor);

      assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);

      typeText(editor, "b");
      await waitForAutocompleteToDisappear(editor);
    });

    it("does not show the suggestion list when pasting", async () => {
      assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
      typeText(editor, "red");
      await waitForAutocompleteToDisappear(editor);
    });

    it("only shows for the editor that currently has focus", async () => {
      let editor2 = (
        await lumine.workspace.copyPaneItem(lumine.workspace.paneForItem(editor).getActiveItem(), {
          sourcePane: lumine.workspace.paneForItem(editor),
          splitDirection: "right",
        })
      ).pane.getActiveItem();
      let editorView2 = lumine.views.getView(editor2);
      editorView.focus();

      assert.ok(editorView.contains(document.activeElement));
      assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));

      assert.ok(!editorView2.contains(document.activeElement));
      assert.ok(!(editorView2.querySelector(".autocomplete") instanceof HTMLElement));

      typeText(editor, "r");

      assert.ok(editorView.contains(document.activeElement));
      assert.ok(!editorView2.contains(document.activeElement));

      await waitForAutocomplete(editor);

      assert.ok(editorView.contains(document.activeElement));
      assert.ok(!editorView2.contains(document.activeElement));

      assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
      assert.ok(!(editorView2.querySelector(".autocomplete") instanceof HTMLElement));

      lumine.commands.dispatch(editorView, "autocomplete:confirm");

      assert.ok(editorView.contains(document.activeElement));
      assert.ok(!editorView2.contains(document.activeElement));

      assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
      assert.ok(!(editorView2.querySelector(".autocomplete") instanceof HTMLElement));
    });

    it("does not display empty suggestions", async () => {
      mock.method(provider, "getSuggestions", () => {
        let list = ["ab", "", "abcd", null];
        return list.map((text) => ({ text }));
      });

      assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
      typeText(editor, "a");
      await waitForAutocomplete(editor);

      assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
      assert.equal(editorView.querySelectorAll(".autocomplete li").length, 2);
    });

    describe("when the fileBlacklist option is set", () => {
      beforeEach(() => {
        lumine.config.set("autocomplete.fileBlacklist", [".*", "*.md"]);
        editor.getBuffer().setPath("blacklisted.md");
      });

      it("does not show suggestions when working with files that match the blacklist", async () => {
        typeText(editor, "a");
        await waitForAutocompleteToDisappear(editor);
      });

      it("caches the blacklist result", async () => {
        mock.method(path, "basename");

        typeText(editor, "a");
        typeText(editor, "b");
        typeText(editor, "c");

        await waitForAutocompleteToDisappear(editor);
        const currentPathCalls = path.basename.mock.calls
          .map((call) => call.arguments)
          .filter(([filePath]) => filePath === editor.getPath());
        assert.equal(currentPathCalls.length, 1);
      });

      it("shows suggestions when the path is changed to not match the blacklist", async () => {
        typeText(editor, "a");

        await waitForAutocompleteToDisappear(editor);
        lumine.commands.dispatch(editorView, "autocomplete:cancel");

        editor.getBuffer().setPath("not-blackslisted.txt");
        typeText(editor, "a");
        await waitForAutocomplete(editor);

        assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
        lumine.commands.dispatch(editorView, "autocomplete:cancel");

        editor.getBuffer().setPath("blackslisted.md");
        typeText(editor, "a");
        await waitForAutocompleteToDisappear(editor);
      });
    });

    describe("when filterSuggestions option is true", () => {
      beforeEach(() => {
        provider = {
          scopeSelector: "*",
          filterSuggestions: true,
          inclusionPriority: 3,
          excludeLowerPriority: true,

          getSuggestions() {
            let list = ["ab", "abc", "abcd", "abcde"];

            return list.map((text) => ({ text }));
          },
        };
        mainModule.consumeAutocomplete(provider);
      });

      it("does not display empty suggestions", async () => {
        mock.method(provider, "getSuggestions", () => {
          let list = ["ab", "", "abcd", null];
          return list.map((text) => ({ text }));
        });

        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
        typeText(editor, "a");
        await waitForAutocomplete(editor);

        assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
        assert.equal(editorView.querySelectorAll(".autocomplete li").length, 2);
      });
    });

    describe("when the type option has a space in it", () =>
      it("does not display empty suggestions", async () => {
        mock.method(provider, "getSuggestions", () => [
          { text: "ab", type: "local function" },
          { text: "abc", type: " another ~ function   " },
        ]);

        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
        typeText(editor, "a");
        await waitForAutocomplete(editor);

        assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
        let items = editorView.querySelectorAll(".autocomplete li");
        assert.equal(items.length, 2);
        assert.equal(items[0].querySelector(".icon").className, "icon local function");
        assert.equal(items[1].querySelector(".icon").className, "icon another ~ function");
      }));

    describe("when the className option has a space in it", () =>
      it("does not display empty suggestions", async () => {
        mock.method(provider, "getSuggestions", () => [
          { text: "ab", className: "local function" },
          { text: "abc", className: " another  ~ function   " },
        ]);

        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
        typeText(editor, "a");
        await waitForAutocomplete(editor);

        assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
        let items = editorView.querySelectorAll(".autocomplete li");
        assert.equal(items[0].className, "selected local function");
        assert.equal(items[1].className, "another ~ function");
      }));

    describe("when multiple cursors are defined", () => {
      it("closes completion when a secondary cursor moves", async () => {
        editor.setText("abcdef");
        editor.setSelectedBufferRanges([
          [
            [0, 0],
            [0, 0],
          ],
          [
            [0, 2],
            [0, 2],
          ],
          [
            [0, 4],
            [0, 4],
          ],
        ]);
        lumine.commands.dispatch(editorView, "autocomplete:activate");
        await waitForAutocomplete(editor);

        const primaryPosition = editor.getLastCursor().getBufferPosition();
        editor.getCursors()[0].setBufferPosition([0, 1]);

        assert.deepEqual(editor.getLastCursor().getBufferPosition(), primaryPosition);
        await waitForAutocompleteToDisappear(editor);
      });

      it("autocompletes word when there is only a prefix", async () => {
        mock.method(provider, "getSuggestions", () => [{ text: "shift" }]);

        editor.getBuffer().insert([0, 0], "s:extra:s");
        editor.setSelectedBufferRanges([
          [
            [0, 1],
            [0, 1],
          ],
          [
            [0, 9],
            [0, 9],
          ],
        ]);
        triggerAutocompletion(editor, false, "h");

        await waitForAutocomplete(editor);

        ({ autocompleteManager } = mainModule);
        assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);

        lumine.commands.dispatch(editorView, "autocomplete:confirm");

        assert.equal(editor.lineTextForBufferRow(0), "shift:extra:shift");
        assert.deepEqual(editor.getCursorBufferPosition().toArray(), [0, 17]);
        assert.deepEqual(editor.getLastSelection().getBufferRange().serialize(), [
          [0, 17],
          [0, 17],
        ]);

        assert.deepEqual(editor.getSelections().length, 2);
      });

      it("cancels the autocomplete when text differs between cursors", async () => {
        mock.method(provider, "getSuggestions", () => []);

        editor.getBuffer().insert([0, 0], "s:extra:a");
        editor.setCursorBufferPosition([0, 1]);
        editor.addCursorAtBufferPosition([0, 9]);
        triggerAutocompletion(editor, false, "h");

        ({ autocompleteManager } = mainModule);
        editorView = lumine.views.getView(editor);
        lumine.commands.dispatch(editorView, "autocomplete:confirm");

        assert.equal(editor.lineTextForBufferRow(0), "sh:extra:ah");
        assert.deepEqual(editor.getSelections().length, 2);
        assert.deepEqual(editor.getSelections()[0].getBufferRange().serialize(), [
          [0, 2],
          [0, 2],
        ]);
        assert.deepEqual(editor.getSelections()[1].getBufferRange().serialize(), [
          [0, 11],
          [0, 11],
        ]);

        await waitForAutocompleteToDisappear(editor);
      });
    });

    describe("suppression for editorView classes", () => {
      beforeEach(() => {
        lumine.config.set("autocomplete.suppressActivationForEditorClasses", [
          "vim-mode.command-mode",
          "vim-mode . visual-mode",
          " vim-mode.operator-pending-mode ",
          " ",
        ]);
      });

      it("shows suggestions for an unsuppressed vim insert mode", async () => {
        editorView.classList.add("vim-mode");
        editorView.classList.add("insert-mode");

        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
        triggerAutocompletion(editor);
        await waitForAutocomplete(editor);

        assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
      });

      it("suppresses suggestions in vim command mode", async () => {
        editorView.classList.add("vim-mode");
        editorView.classList.add("command-mode");

        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
        triggerAutocompletion(editor);
        await waitForAutocompleteToDisappear(editor);
      });

      it("suppresses suggestions in vim operator-pending mode", async () => {
        editorView.classList.add("vim-mode");
        editorView.classList.add("operator-pending-mode");

        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
        triggerAutocompletion(editor);
        await waitForAutocompleteToDisappear(editor);
      });

      it("suppresses suggestions in vim visual mode", async () => {
        editorView.classList.add("vim-mode");
        editorView.classList.add("visual-mode");

        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
        triggerAutocompletion(editor);
        await waitForAutocompleteToDisappear(editor);
      });

      it("shows suggestions for an unlisted vim mode", async () => {
        editorView.classList.add("vim-mode");
        editorView.classList.add("some-unforeseen-mode");

        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
        triggerAutocompletion(editor);
        await waitForAutocomplete(editor);

        assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
      });

      it("does not match a compound suppression rule without its parent class", async () => {
        editorView.classList.add("command-mode");

        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
        triggerAutocompletion(editor);
        await waitForAutocomplete(editor);

        assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
      });
    });

    describe("prefix passed to getSuggestions", () => {
      let prefix = null;
      let suggestionsPromise;

      beforeEach(() => {
        let resolveSuggestionsPromise;
        suggestionsPromise = new Promise((resolve) => {
          resolveSuggestionsPromise = resolve;
        });

        editor.setText("var something = abc");
        editor.setCursorBufferPosition([0, 10000]);
        mock.method(provider, "getSuggestions", (options) => {
          prefix = options.prefix;
          resolveSuggestionsPromise();
          return [];
        });
      });

      it("calls with word prefix", async () => {
        typeText(editor, "d");
        await suggestionsPromise;

        assert.equal(prefix, "abcd");
      });

      it("calls with word prefix after punctuation", async () => {
        typeText(editor, "d.okyea");
        typeText(editor, "h");
        await suggestionsPromise;

        assert.equal(prefix, "okyeah");
      });

      it("calls with word prefix containing a dash", async () => {
        typeText(editor, "-okyea");
        typeText(editor, "h");
        await suggestionsPromise;

        assert.equal(prefix, "okyeah");
      });

      it("calls with word prefix containing a number", async () => {
        typeText(editor, "4ok");
        typeText(editor, "5");
        await suggestionsPromise;

        assert.equal(prefix, "abc4ok5");
      });

      it("calls with space character", async () => {
        typeText(editor, " ");
        await suggestionsPromise;

        assert.equal(prefix, "");
      });

      it("calls with non-word prefix", async () => {
        typeText(editor, ":");
        typeText(editor, ":");
        await suggestionsPromise;

        assert.equal(prefix, "");
      });

      it("calls with non-word bracket", async () => {
        typeText(editor, "[");
        await suggestionsPromise;

        assert.equal(prefix, "");
      });

      it("calls with dot prefix", async () => {
        typeText(editor, ".");
        await suggestionsPromise;

        assert.equal(prefix, "");
      });

      it("calls with an empty prefix after a quoted assignment", async () => {
        typeText(editor, '=""');
        typeText(editor, " ");
        await suggestionsPromise;

        assert.equal(prefix, "");
      });

      it("calls with an empty prefix after a question mark", async () => {
        typeText(editor, "?");
        typeText(editor, " ");
        await suggestionsPromise;

        assert.equal(prefix, "");
      });

      describe("providers using the 4.0 API", () => {
        it("accounts for word characters of the current language", async () => {
          let prefix = null;
          const provider = {
            scopeSelector: "*",
            inclusionPriority: 2,
            excludeLowerPriority: true,
            getSuggestions({ prefix: p }) {
              prefix = p;
            },
          };

          mainModule.consumeAutocomplete(provider, 4);

          lumine.config.set("editor.nonWordCharacters", "-");
          typeText(editor, " $foo-$ba");
          typeText(editor, "r");
          await suggestionsPromise;

          assert.equal(prefix, "$bar");
        });

        it("is an empty string when the cursor does not follow a word character", async () => {
          let prefix = null;
          const provider = {
            scopeSelector: "*",
            inclusionPriority: 2,
            excludeLowerPriority: true,
            getSuggestions({ prefix: p }) {
              prefix = p;
            },
          };

          mainModule.consumeAutocomplete(provider, 4);
          typeText(editor, " foo");
          typeText(editor, ".");
          await suggestionsPromise;

          assert.equal(prefix, "");
        });
      });
    });

    describe("when the character entered is not at the cursor position", () => {
      it("does not show the suggestion list", async () => {
        editor.setText("some text ok");
        editor.setCursorBufferPosition([0, 7]);

        let buffer = editor.getBuffer();
        buffer.setTextInRange(
          [
            [0, 0],
            [0, 0],
          ],
          "s",
        );
        await waitForAutocompleteToDisappear(editor);
      });

      it("discards the prior suggestions on a programmatic edit away from the cursor", async () => {
        editor.setText("0\n" + "1\n");
        editor.setCursorBufferPosition([2, 0]);
        typeText(editor, "2");
        await waitForAutocomplete(editor);

        assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
        editor.setTextInBufferRange(
          [
            [0, 0],
            [0, 0],
          ],
          "*",
        );
        await waitForAutocompleteToDisappear(editor);
        editor.setTextInBufferRange(
          [
            [0, 0],
            [0, 0],
          ],
          "\n",
        );
        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
      });
    });

    describe("when number of suggestions > maxVisibleSuggestions", () => {
      beforeEach(() => {
        lumine.config.set("autocomplete.maxVisibleSuggestions", 2);
      });

      describe("when a suggestion description is not specified", () => {
        beforeEach(async () => {
          triggerAutocompletion(editor, true, "a");
          await waitForAutocomplete(editor);
          await waitForDeferredSuggestions(editorView, 4);
        });

        it("scrolls the list always showing the selected item", async () => {
          assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
          let itemHeight = parseInt(
            getComputedStyle(editorView.querySelector(".autocomplete li")).height,
          );

          let suggestionList = editorView.querySelector(
            ".autocomplete autocomplete-suggestion-list",
          );
          let scroller = suggestionList.querySelector(".suggestion-list-scroller");

          assert.equal(scroller.scrollTop, 0);
          lumine.commands.dispatch(suggestionList, "core:move-down");
          assert.ok(
            editorView.querySelectorAll(".autocomplete li")[1].classList.contains("selected"),
          );
          assert.equal(scroller.scrollTop, 0);

          lumine.commands.dispatch(suggestionList, "core:move-down");
          assert.ok(
            editorView.querySelectorAll(".autocomplete li")[2].classList.contains("selected"),
          );
          assert.equal(scroller.scrollTop, itemHeight);

          lumine.commands.dispatch(suggestionList, "core:move-down");
          assert.ok(
            editorView.querySelectorAll(".autocomplete li")[3].classList.contains("selected"),
          );
          assert.equal(scroller.scrollTop, itemHeight * 2);

          lumine.commands.dispatch(suggestionList, "core:move-down");
          assert.ok(
            editorView.querySelectorAll(".autocomplete li")[0].classList.contains("selected"),
          );
          assert.equal(scroller.scrollTop, 0);

          lumine.commands.dispatch(suggestionList, "core:move-up");
          assert.ok(
            editorView.querySelectorAll(".autocomplete li")[3].classList.contains("selected"),
          );
          assert.equal(scroller.scrollTop, itemHeight * 2);

          lumine.commands.dispatch(suggestionList, "core:move-up");
          assert.ok(
            editorView.querySelectorAll(".autocomplete li")[2].classList.contains("selected"),
          );
          assert.equal(scroller.scrollTop, itemHeight * 2);

          lumine.commands.dispatch(suggestionList, "core:move-up");
          assert.ok(
            editorView.querySelectorAll(".autocomplete li")[1].classList.contains("selected"),
          );
          assert.equal(scroller.scrollTop, itemHeight);

          lumine.commands.dispatch(suggestionList, "core:move-up");
          assert.ok(
            editorView.querySelectorAll(".autocomplete li")[0].classList.contains("selected"),
          );
          assert.equal(scroller.scrollTop, 0);
        });

        it("pages up and down when core:page-up and core:page-down are used", () => {
          let itemHeight = parseInt(
            getComputedStyle(editorView.querySelector(".autocomplete li")).height,
          );
          let suggestionList = editorView.querySelector(
            ".autocomplete autocomplete-suggestion-list",
          );
          let scroller = suggestionList.querySelector(".suggestion-list-scroller");
          assert.equal(scroller.scrollTop, 0);

          lumine.commands.dispatch(suggestionList, "core:page-down");
          assert.ok(
            editorView.querySelectorAll(".autocomplete li")[2].classList.contains("selected"),
          );

          lumine.commands.dispatch(suggestionList, "core:page-down");
          assert.ok(
            editorView.querySelectorAll(".autocomplete li")[3].classList.contains("selected"),
          );

          lumine.commands.dispatch(suggestionList, "core:page-down");
          assert.ok(
            editorView.querySelectorAll(".autocomplete li")[3].classList.contains("selected"),
          );
          assert.equal(scroller.scrollTop, itemHeight * 2);

          lumine.commands.dispatch(suggestionList, "core:page-up");
          assert.ok(
            editorView.querySelectorAll(".autocomplete li")[1].classList.contains("selected"),
          );

          lumine.commands.dispatch(suggestionList, "core:page-up");
          assert.ok(
            editorView.querySelectorAll(".autocomplete li")[0].classList.contains("selected"),
          );

          lumine.commands.dispatch(suggestionList, "core:page-up");
          assert.ok(
            editorView.querySelectorAll(".autocomplete li")[0].classList.contains("selected"),
          );
          assert.equal(scroller.scrollTop, 0);
        });

        it("moves to the top and bottom when core:move-to-top and core:move-to-bottom are used", () => {
          let itemHeight = parseInt(
            getComputedStyle(editorView.querySelector(".autocomplete li")).height,
          );
          let suggestionList = editorView.querySelector(
            ".autocomplete autocomplete-suggestion-list",
          );
          let scroller = suggestionList.querySelector(".suggestion-list-scroller");
          assert.equal(scroller.scrollTop, 0);

          lumine.commands.dispatch(suggestionList, "core:move-to-bottom");
          assert.ok(
            editorView.querySelectorAll(".autocomplete li")[3].classList.contains("selected"),
          );
          assert.equal(scroller.scrollTop, itemHeight * 2);

          lumine.commands.dispatch(suggestionList, "core:move-to-bottom");
          assert.ok(
            editorView.querySelectorAll(".autocomplete li")[3].classList.contains("selected"),
          );
          assert.equal(scroller.scrollTop, itemHeight * 2);

          lumine.commands.dispatch(suggestionList, "core:move-to-top");
          assert.ok(
            editorView.querySelectorAll(".autocomplete li")[0].classList.contains("selected"),
          );
          assert.equal(scroller.scrollTop, 0);

          lumine.commands.dispatch(suggestionList, "core:move-to-top");
          assert.ok(
            editorView.querySelectorAll(".autocomplete li")[0].classList.contains("selected"),
          );
          assert.equal(scroller.scrollTop, 0);
        });

        it("only shows the maxVisibleSuggestions in the suggestion popup", () => {
          assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
          let itemHeight = parseInt(
            getComputedStyle(editorView.querySelector(".autocomplete li")).height,
          );
          assert.equal(editorView.querySelectorAll(".autocomplete li").length, 4);

          let suggestionList = editorView.querySelector(
            ".autocomplete autocomplete-suggestion-list",
          );
          assert.equal(suggestionList.offsetHeight, 2 * itemHeight);
          assert.equal(
            suggestionList.querySelector(".suggestion-list-scroller").style["max-height"],
            `${2 * itemHeight}px`,
          );
        });
      });

      describe("when a suggestion description is specified", () => {
        it("shows the maxVisibleSuggestions in the suggestion popup, but with extra height for the description", async () => {
          mock.method(provider, "getSuggestions", () => {
            let list = ["ab", "abc", "abcd", "abcde"];
            return list.map((text) => ({ text, description: `${text} yeah ok` }));
          });

          triggerAutocompletion(editor, true, "a");
          await waitForAutocomplete(editor);
          await waitForDeferredSuggestions(editorView, 4);

          assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
          let itemHeight = parseInt(
            getComputedStyle(editorView.querySelector(".autocomplete li")).height,
          );
          assert.equal(editorView.querySelectorAll(".autocomplete li").length, 4);

          let suggestionList = editorView.querySelector(
            ".autocomplete autocomplete-suggestion-list",
          );
          let descriptionHeight = parseInt(
            getComputedStyle(editorView.querySelector(".autocomplete .suggestion-description"))
              .height,
          );
          assert.equal(suggestionList.offsetHeight, 2 * itemHeight + descriptionHeight);
          assert.equal(
            suggestionList.querySelector(".suggestion-list-scroller").style["max-height"],
            `${2 * itemHeight}px`,
          );
        });

        it("parses markdown in the description", async () => {
          mock.method(provider, "getSuggestions", ({ prefix }) => {
            let list = [
              { text: "ab", descriptionMarkdown: "**mmmmmmmmmmmmmmmmmmmmmmmmmm**" },
              { text: "abc", descriptionMarkdown: "**mmmmmmmmmmmmmmmmmmmmmm**" },
              { text: "abcd", descriptionMarkdown: "**mmmmmmmmmmmmmmmmmm**" },
              { text: "abcde", descriptionMarkdown: "**mmmmmmmmmmmmmm**" },
            ];
            return list.filter((item) => item.text.startsWith(prefix)).map((item) => item);
          });

          triggerAutocompletion(editor, true, "a");
          await waitForAutocomplete(editor);
          await waitForDeferredSuggestions(editorView, 4);

          let suggestionList = editorView.querySelector(
            ".autocomplete autocomplete-suggestion-list",
          );
          assert.ok(suggestionList instanceof HTMLElement);

          assert.deepEqual(
            editorView.querySelector(".autocomplete .suggestion-description strong").textContent,
            "mmmmmmmmmmmmmmmmmmmmmmmmmm",
          );

          typeText(editor, "b");
          typeText(editor, "c");
          await waitForAutocomplete(editor);

          suggestionList = editorView.querySelector(".autocomplete autocomplete-suggestion-list");
          assert.ok(suggestionList instanceof HTMLElement);

          assert.deepEqual(
            editorView.querySelector(".autocomplete .suggestion-description strong").textContent,
            "mmmmmmmmmmmmmmmmmmmmmm",
          );
        });

        it("adjusts the width when the description changes", async () => {
          let listWidth;
          mock.method(provider, "getSuggestions", ({ prefix }) => {
            let list = [
              { text: "ab", description: "mmmmmmmmmmmmmmmmmmmmmmmmmm" },
              { text: "abc", description: "mmmmmmmmmmmmmmmmmmmmmm" },
              { text: "abcd", description: "mmmmmmmmmmmmmmmmmm" },
              { text: "abcde", description: "mmmmmmmmmmmmmm" },
            ];
            return list.filter((item) => item.text.startsWith(prefix)).map((item) => item);
          });

          triggerAutocompletion(editor, true, "a");
          await waitForAutocomplete(editor);
          await waitForDeferredSuggestions(editorView, 4);

          let suggestionList = editorView.querySelector(
            ".autocomplete autocomplete-suggestion-list",
          );
          assert.ok(suggestionList instanceof HTMLElement);

          listWidth = parseInt(suggestionList.style.width);
          assert.ok(listWidth > 0);

          typeText(editor, "b");
          typeText(editor, "c");
          await waitForAutocomplete(editor);

          suggestionList = editorView.querySelector(".autocomplete autocomplete-suggestion-list");
          assert.ok(suggestionList instanceof HTMLElement);

          let newWidth = parseInt(suggestionList.style.width);
          assert.ok(newWidth > 0);
          assert.ok(newWidth < listWidth);
        });
      });
    });

    describe("when useCoreMovementCommands is toggled", () => {
      let [suggestionList] = [];

      beforeEach(async () => {
        triggerAutocompletion(editor, true, "a");
        await waitForAutocomplete(editor);

        assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
        suggestionList = editorView.querySelector(".autocomplete autocomplete-suggestion-list");
      });

      it("binds to custom commands when unset, and binds back to core commands when set", () => {
        lumine.commands.dispatch(suggestionList, "core:move-down");
        assert.ok(
          editorView.querySelectorAll(".autocomplete li")[1].classList.contains("selected"),
        );

        lumine.config.set("autocomplete.useCoreMovementCommands", false);

        lumine.commands.dispatch(suggestionList, "core:move-down");
        assert.ok(
          editorView.querySelectorAll(".autocomplete li")[1].classList.contains("selected"),
        );
        lumine.commands.dispatch(suggestionList, "autocomplete:move-down");
        assert.ok(
          editorView.querySelectorAll(".autocomplete li")[2].classList.contains("selected"),
        );

        lumine.config.set("autocomplete.useCoreMovementCommands", true);

        lumine.commands.dispatch(suggestionList, "autocomplete:move-down");
        assert.ok(
          editorView.querySelectorAll(".autocomplete li")[2].classList.contains("selected"),
        );
        lumine.commands.dispatch(suggestionList, "core:move-down");
        assert.ok(
          editorView.querySelectorAll(".autocomplete li")[3].classList.contains("selected"),
        );
      });
    });

    describe("when useCoreMovementCommands is false", () => {
      let [suggestionList] = [];

      beforeEach(async () => {
        lumine.config.set("autocomplete.useCoreMovementCommands", false);
        triggerAutocompletion(editor, true, "a");
        await waitForAutocomplete(editor);

        assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
        suggestionList = editorView.querySelector(".autocomplete autocomplete-suggestion-list");
      });

      it("responds to all the custom movement commands and to no core commands", () => {
        lumine.commands.dispatch(suggestionList, "core:move-down");
        assert.ok(
          editorView.querySelectorAll(".autocomplete li")[0].classList.contains("selected"),
        );

        lumine.commands.dispatch(suggestionList, "autocomplete:move-down");
        assert.ok(
          editorView.querySelectorAll(".autocomplete li")[1].classList.contains("selected"),
        );

        lumine.commands.dispatch(suggestionList, "autocomplete:move-up");
        assert.ok(
          editorView.querySelectorAll(".autocomplete li")[0].classList.contains("selected"),
        );

        lumine.commands.dispatch(suggestionList, "autocomplete:page-down");
        assert.ok(
          !editorView.querySelectorAll(".autocomplete li")[0].classList.contains("selected"),
        );

        lumine.commands.dispatch(suggestionList, "autocomplete:page-up");
        assert.ok(
          editorView.querySelectorAll(".autocomplete li")[0].classList.contains("selected"),
        );

        lumine.commands.dispatch(suggestionList, "autocomplete:move-to-bottom");
        assert.ok(
          editorView.querySelectorAll(".autocomplete li")[3].classList.contains("selected"),
        );

        lumine.commands.dispatch(suggestionList, "autocomplete:move-to-top");
        assert.ok(
          editorView.querySelectorAll(".autocomplete li")[0].classList.contains("selected"),
        );
      });
    });

    describe("when match.snippet is used", () => {
      beforeEach(() => {
        mock.method(provider, "getSuggestions", ({ prefix }) => {
          let list = [
            "method(${1:something})",
            "method2(${1:something})",
            "method3(${1:something})",
            "namespace\\\\method4(${1:something})",
          ];
          return list.map((snippet) => ({ snippet, replacementPrefix: prefix }));
        });
      });

      describe("when the snippets package is enabled", () => {
        beforeEach(() => lumine.packages.activatePackage(SNIPPETS_PATH));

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
        mock.method(provider, "getSuggestions", ({ prefix }) => [
          { text: "items", replacementPrefix: prefix },
        ]);

        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));

        editor.moveToBottom();
        typeText(editor, "i");
        typeText(editor, "e");
        typeText(editor, "m");

        await waitForAutocomplete(editor);

        assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);

        let word = editorView.querySelector(".autocomplete li span.word");
        assert.equal(word.childNodes.length, 5);
        assert.ok(word.childNodes[0].classList.contains("character-match"));
        assert.equal(word.childNodes[1].nodeType, NodeTypeText);
        assert.ok(word.childNodes[2].classList.contains("character-match"));
        assert.ok(word.childNodes[3].classList.contains("character-match"));
        assert.equal(word.childNodes[4].nodeType, NodeTypeText);
      });

      it("highlights repeated characters in the prefix", async () => {
        mock.method(provider, "getSuggestions", ({ prefix }) => [
          { text: "apply", replacementPrefix: prefix },
        ]);

        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));

        editor.moveToBottom();
        typeText(editor, "a");
        typeText(editor, "p");
        typeText(editor, "p");

        await waitForAutocomplete(editor);

        assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);

        let word = editorView.querySelector(".autocomplete li span.word");
        assert.equal(word.childNodes.length, 4);
        assert.ok(word.childNodes[0].classList.contains("character-match"));
        assert.ok(word.childNodes[1].classList.contains("character-match"));
        assert.ok(word.childNodes[2].classList.contains("character-match"));
        assert.equal(word.childNodes[3].nodeType, 3); // text
        assert.equal(word.childNodes[3].textContent, "ly");
      });

      describe("when the prefix does not match the word", () => {
        it("does not render any character-match spans", async () => {
          mock.method(provider, "getSuggestions", ({ prefix }) => [
            { text: "omgnope", replacementPrefix: prefix },
          ]);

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
          beforeEach(() => lumine.packages.activatePackage(SNIPPETS_PATH));

          it("does not highlight the snippet html; ref issue 301", async () => {
            mock.method(provider, "getSuggestions", () => [{ snippet: "ab(${1:c})c" }]);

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
            mock.method(provider, "getSuggestions", () => [{ snippet: "abcde(${1:e}, ${1:f})f" }]);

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
        mock.method(provider, "getSuggestions", () => [{ text: "something" }]);
      });

      it("replaces with the default input prefix", async () => {
        typeText(editor, "abc");
        triggerAutocompletion(editor, false, "m");
        await waitForAutocomplete(editor);

        assert.equal(editor.getText(), "abcm");

        assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
        let suggestionListView = editorView.querySelector(
          ".autocomplete autocomplete-suggestion-list",
        );
        lumine.commands.dispatch(suggestionListView, "autocomplete:confirm");
        assert.equal(editor.getText(), "something");
      });

      it("does not replace non-word prefixes with the chosen suggestion", async () => {
        typeText(editor, "abc");
        typeText(editor, ".");
        await waitForAutocomplete(editor);

        assert.equal(editor.getText(), "abc.");

        assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
        let suggestionListView = editorView.querySelector(
          ".autocomplete autocomplete-suggestion-list",
        );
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
        mock.method(provider, "getSuggestions", () => [suggestion]);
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

    describe("when autocomplete.suggestionListFollows is 'Cursor'", () => {
      beforeEach(() => {
        lumine.config.set("autocomplete.suggestionListFollows", "Cursor");
      });

      it("places the suggestion list at the cursor", async () => {
        mock.method(provider, "getSuggestions", (_) => [
          { text: "ab", leftLabel: "void" },
          { text: "abc", leftLabel: "void" },
        ]);

        typeText(editor, "omghey ab");
        triggerAutocompletion(editor, false, "c");
        await waitForAutocomplete(editor);

        let overlayElement = editorView.querySelector(".autocomplete");
        assert.ok(overlayElement instanceof HTMLElement);
        assert.equal(overlayElement.style.left, pixelLeftForBufferPosition([0, 10]));

        let suggestionList = editorView.querySelector(".autocomplete autocomplete-suggestion-list");
        assert.ok(!suggestionList.style["margin-left"]);
      });

      it("closes the suggestion list if the user keeps typing", async () => {
        mock.method(provider, "getSuggestions", ({ prefix }) =>
          ["acd", "ade"].filter((t) => t.startsWith(prefix)).map((t) => ({ text: t })),
        );

        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));

        // Trigger an autocompletion
        editor.moveToBottom();
        typeText(editor, "a");
        await waitForAutocomplete(editor);

        assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);

        typeText(editor, "b");
        await waitForAutocompleteToDisappear(editor);
      });

      it("keeps the suggestion list visible if the user keeps typing", async () => {
        mock.method(provider, "getSuggestions", ({ prefix }) =>
          ["acd", "ade"].filter((t) => t.startsWith(prefix)).map((t) => ({ text: t })),
        );

        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));

        // Trigger an autocompletion
        editor.moveToBottom();
        typeText(editor, "a");
        await waitForAutocomplete(editor);

        typeText(editor, "c");
        await waitForAutocomplete(editor);
      });
    });

    describe("when autocomplete.suggestionListFollows is 'Word'", () => {
      beforeEach(() => {
        lumine.config.set("autocomplete.suggestionListFollows", "Word");
      });

      it("opens to the correct position, and correctly closes on cancel", async () => {
        typeText(editor, "xxxxxxxxxxx ab");
        triggerAutocompletion(editor, false, "c");
        await waitForAutocomplete(editor);

        let overlayElement = editorView.querySelector(".autocomplete");
        assert.ok(overlayElement instanceof HTMLElement);
        assert.ok(
          ((actual, expected) =>
            actual.indexOf("px") >= 1 &&
            expected.indexOf("px") >= 1 &&
            Math.abs(parseFloat(actual) - parseFloat(expected)) <= 1)(
            overlayElement.style.left,
            pixelLeftForBufferPosition([0, 12]),
          ),
        );
      });

      it("displays the suggestion list taking into account the passed back replacementPrefix", async () => {
        mock.method(provider, "getSuggestions", (_) => [
          { text: "::before", replacementPrefix: "::", leftLabel: "void" },
        ]);

        typeText(editor, "xxxxxxxxxxx ab:");
        triggerAutocompletion(editor, false, ":");
        await waitForAutocomplete(editor);

        let overlayElement = editorView.querySelector(".autocomplete");
        assert.ok(overlayElement instanceof HTMLElement);
        assert.equal(overlayElement.style.left, pixelLeftForBufferPosition([0, 14]));
      });

      it("displays the suggestion list with a negative margin to align the prefix with the word-container", async () => {
        mock.method(provider, "getSuggestions", (_) => [
          { text: "ab", leftLabel: "void" },
          { text: "abc", leftLabel: "void" },
        ]);

        typeText(editor, "omghey ab");
        triggerAutocompletion(editor, false, "c");
        await waitForAutocomplete(editor);

        let suggestionList = editorView.querySelector(".autocomplete autocomplete-suggestion-list");
        let wordContainer = editorView.querySelector(
          ".autocomplete autocomplete-suggestion-list .word-container",
        );
        let marginLeft = parseInt(suggestionList.style["margin-left"]);
        assert.ok(Math.abs(wordContainer.offsetLeft + marginLeft) < 2);
      });

      it("keeps the suggestion list planted at the beginning of the prefix when typing", async () => {
        let overlayElement;
        // Lots of x's to keep the margin offset away from the left of the window
        // See https://github.com/atom/autocomplete-plus/issues/399
        typeText(editor, "xxxxxxxxxx xx");
        typeText(editor, " ");
        await waitForAutocomplete(editor);

        overlayElement = editorView.querySelector(".autocomplete");
        assert.equal(overlayElement.style.left, pixelLeftForBufferPosition([0, 14]));
        typeText(editor, "a");
        await waitForAutocomplete(editor);

        assert.equal(overlayElement.style.left, pixelLeftForBufferPosition([0, 14]));

        typeText(editor, "b");
        await waitForAutocomplete(editor);

        assert.equal(overlayElement.style.left, pixelLeftForBufferPosition([0, 14]));

        deleteText(editor);
        deleteText(editor);
        await waitForAutocompleteToDisappear(editor);

        deleteText(editor);
        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));

        typeText(editor, " ");
        typeText(editor, "a");
        typeText(editor, "b");
        typeText(editor, "c");
        await waitForAutocomplete(editor);

        overlayElement = editorView.querySelector(".autocomplete");
        assert.equal(overlayElement.style.left, pixelLeftForBufferPosition([0, 14]));
      });

      it("when broken by a non-word character, the suggestion list is positioned at the beginning of the new word", async () => {
        let overlayElement;
        typeText(editor, "xxxxxxxxxxx");
        typeText(editor, " abc");
        typeText(editor, "d");
        await waitForAutocomplete(editor);

        overlayElement = editorView.querySelector(".autocomplete");

        // TODO: See comment above.

        typeText(editor, " ");
        typeText(editor, "a");
        typeText(editor, "b");
        await waitForAutocomplete(editor);

        assert.equal(overlayElement.style.left, pixelLeftForBufferPosition([0, 17]));

        deleteText(editor);
        deleteText(editor);
        deleteText(editor);
        await waitForAutocompleteToDisappear(editor);
      });
    });

    describe("accepting suggestions", () => {
      beforeEach(() => {
        editor.setText("ok then ");
        editor.setCursorBufferPosition([0, 20]);
      });

      it("hides the suggestions list when a suggestion is confirmed", async () => {
        triggerAutocompletion(editor, false, "a");
        await waitForAutocomplete(editor);

        assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);

        // Accept suggestion
        let suggestionListView = editorView.querySelector(
          ".autocomplete autocomplete-suggestion-list",
        );
        lumine.commands.dispatch(suggestionListView, "autocomplete:confirm");

        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
      });

      it("hides the suggestions list when a suggestion is clicked on", async () => {
        triggerAutocompletion(editor, false, "a");
        await waitForAutocomplete(editor);

        assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);

        // Accept suggestion
        let suggestionListView = editorView.querySelector(
          ".autocomplete autocomplete-suggestion-list",
        );
        let firstOption = suggestionListView.querySelector("li");

        // Pressing the row prevents the browser's default focus transfer.
        simulateClick(firstOption);

        // Ensure the menu is closed…
        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
        // …and our editor still has focus.
        await conditionPromise(() => {
          return document.activeElement.closest("lumine-text-editor") === editorView;
        });
      });

      describe("when the replacementPrefix is empty", () => {
        beforeEach(() => {
          mock.method(provider, "getSuggestions", () => [
            { text: "someMethod()", replacementPrefix: "" },
          ]);
        });

        it("will insert the text without replacing anything", async () => {
          typeText(editor, "a");
          triggerAutocompletion(editor, false, ".");
          await waitForAutocomplete(editor);

          let suggestionListView = editorView.querySelector(
            ".autocomplete autocomplete-suggestion-list",
          );
          lumine.commands.dispatch(suggestionListView, "autocomplete:confirm");

          assert.equal(editor.getText(), "ok then a.someMethod()");
        });
      });

      describe("when the alternate keyboard integration is used", () => {
        beforeEach(() =>
          lumine.config.set(
            "autocomplete.confirmCompletion",
            "tab always, enter when suggestion explicitly selected",
          ),
        );

        it("inserts the word on tab and moves the cursor to the end of the word", async () => {
          triggerAutocompletion(editor, false, "a");
          await waitForAutocomplete(editor);

          let key = lumine.keymaps.constructor.buildKeydownEvent("tab", {
            target: document.activeElement,
          });
          lumine.keymaps.handleKeyboardEvent(key);

          assert.equal(editor.getText(), "ok then ab");

          let bufferPosition = editor.getCursorBufferPosition();
          assert.deepEqual(bufferPosition.row, 0);
          assert.deepEqual(bufferPosition.column, 10);
        });

        it("does not insert the word on enter", async () => {
          triggerAutocompletion(editor, false, "a");
          await waitForAutocomplete(editor);

          let key = lumine.keymaps.constructor.buildKeydownEvent("enter", {
            keyCode: 13,
            target: document.activeElement,
          });
          lumine.keymaps.handleKeyboardEvent(key);
          assert.equal(editor.getText(), "ok then a\n");
        });

        it("inserts the word on enter after the selection has been changed and moves the cursor to the end of the word", async () => {
          triggerAutocompletion(editor, false, "a");
          await waitForAutocomplete(editor);

          editorView = lumine.views.getView(editor);
          lumine.commands.dispatch(editorView, "core:move-down");
          let key = lumine.keymaps.constructor.buildKeydownEvent("enter", {
            keyCode: 13,
            target: document.activeElement,
          });
          lumine.keymaps.handleKeyboardEvent(key);

          assert.equal(editor.getText(), "ok then abc");

          let bufferPosition = editor.getCursorBufferPosition();
          assert.deepEqual(bufferPosition.row, 0);
          assert.deepEqual(bufferPosition.column, 11);
        });
      });

      describe("when tab is used to accept suggestions", () => {
        beforeEach(() => lumine.config.set("autocomplete.confirmCompletion", "tab"));

        it("inserts the word and moves the cursor to the end of the word", async () => {
          triggerAutocompletion(editor, false, "a");
          await waitForAutocomplete(editor);

          let key = lumine.keymaps.constructor.buildKeydownEvent("tab", {
            target: document.activeElement,
          });
          lumine.keymaps.handleKeyboardEvent(key);

          assert.equal(editor.getText(), "ok then ab");

          let bufferPosition = editor.getCursorBufferPosition();
          assert.deepEqual(bufferPosition.row, 0);
          assert.deepEqual(bufferPosition.column, 10);
        });

        it("does not insert the word when enter completion not enabled", async () => {
          triggerAutocompletion(editor, false, "a");
          await waitForAutocomplete(editor);

          let key = lumine.keymaps.constructor.buildKeydownEvent("enter", {
            keyCode: 13,
            target: document.activeElement,
          });
          lumine.keymaps.handleKeyboardEvent(key);
          assert.equal(editor.getText(), "ok then a\n");
        });
      });

      describe("when enter is used to accept suggestions", () => {
        beforeEach(() => lumine.config.set("autocomplete.confirmCompletion", "enter"));

        it("inserts the word and moves the cursor to the end of the word", async () => {
          triggerAutocompletion(editor, false, "a");
          await waitForAutocomplete(editor);

          let key = lumine.keymaps.constructor.buildKeydownEvent("enter", {
            target: document.activeElement,
          });
          lumine.keymaps.handleKeyboardEvent(key);

          assert.equal(editor.getText(), "ok then ab");

          let bufferPosition = editor.getCursorBufferPosition();
          assert.deepEqual(bufferPosition.row, 0);
          assert.deepEqual(bufferPosition.column, 10);
        });

        it("does not insert the word when tab completion not enabled", async () => {
          triggerAutocompletion(editor, false, "a");
          await waitForAutocomplete(editor);

          let key = lumine.keymaps.constructor.buildKeydownEvent("tab", {
            keyCode: 13,
            target: document.activeElement,
          });
          lumine.keymaps.handleKeyboardEvent(key);
          assert.equal(editor.getText(), "ok then a ");
        });
      });

      describe("when a suffix of the replacement matches the text after the cursor", () => {
        it("overwrites that existing text with the replacement", async () => {
          mock.method(provider, "getSuggestions", () => [
            { text: "oneomgtwo", replacementPrefix: "one" },
          ]);

          editor.setText("ontwothree");
          editor.setCursorBufferPosition([0, 2]);
          triggerAutocompletion(editor, false, "e");
          await waitForAutocomplete(editor);

          let suggestionListView = editorView.querySelector(
            ".autocomplete autocomplete-suggestion-list",
          );
          lumine.commands.dispatch(suggestionListView, "autocomplete:confirm");

          assert.equal(editor.getText(), "oneomgtwothree");
        });

        it('does not overwrite any text if the "consumeSuffix" setting is disabled', async () => {
          mock.method(provider, "getSuggestions", () => [
            { text: "oneomgtwo", replacementPrefix: "one" },
          ]);

          lumine.config.set("autocomplete.consumeSuffix", false);

          editor.setText("ontwothree");
          editor.setCursorBufferPosition([0, 2]);
          triggerAutocompletion(editor, false, "e");
          await waitForAutocomplete(editor);

          let suggestionListView = editorView.querySelector(
            ".autocomplete autocomplete-suggestion-list",
          );
          lumine.commands.dispatch(suggestionListView, "autocomplete:confirm");

          assert.equal(editor.getText(), "oneomgtwotwothree");
        });

        it("does not overwrite non-word characters", async () => {
          mock.method(provider, "getSuggestions", () => [
            { text: "oneomgtwo()", replacementPrefix: "one" },
          ]);

          editor.setText("(on)three");
          editor.setCursorBufferPosition([0, 3]);
          triggerAutocompletion(editor, false, "e");
          await waitForAutocomplete(editor);

          let suggestionListView = editorView.querySelector(
            ".autocomplete autocomplete-suggestion-list",
          );
          lumine.commands.dispatch(suggestionListView, "autocomplete:confirm");

          assert.equal(editor.getText(), "(oneomgtwo())three");
        });

        it("reads the word characters of the language at the cursor", async () => {
          // `)` is a non-word character globally, but not in this language's
          // set. Reading the setting unscoped ignored the override and left
          // the suffix untouched.
          const scopeSelector = `.${editor.getRootScopeDescriptor().getScopesArray()[0]}`;
          lumine.config.set("editor.nonWordCharacters", "(", { scopeSelector });

          mock.method(provider, "getSuggestions", () => [
            { text: "oneomgtwo()", replacementPrefix: "one" },
          ]);

          editor.setText("(on)three");
          editor.setCursorBufferPosition([0, 3]);
          triggerAutocompletion(editor, false, "e");
          await waitForAutocomplete(editor);

          let suggestionListView = editorView.querySelector(
            ".autocomplete autocomplete-suggestion-list",
          );
          lumine.commands.dispatch(suggestionListView, "autocomplete:confirm");

          assert.equal(editor.getText(), "(oneomgtwo()three");
        });
      });

      describe("when the cursor suffix does not match the replacement", () => {
        beforeEach(() =>
          mock.method(provider, "getSuggestions", () => [
            { text: "oneomgTwo", replacementPrefix: "one" },
          ]),
        );

        it("replaces the suffix with the replacement", async () => {
          editor.setText("ontwothree");
          editor.setCursorBufferPosition([0, 2]);
          triggerAutocompletion(editor, false, "e");
          await waitForAutocomplete(editor);

          let suggestionListView = editorView.querySelector(
            ".autocomplete autocomplete-suggestion-list",
          );
          lumine.commands.dispatch(suggestionListView, "autocomplete:confirm");

          assert.equal(editor.getText(), "oneomgTwotwothree");
        });
      });
    });

    describe("when auto-activation is disabled", () => {
      beforeEach(() => {
        lumine.config.set("autocomplete.enableAutoActivation", false);
      });

      it("does not show suggestions after a delay", async () => {
        triggerAutocompletion(editor);
        await timeoutPromise(100);
        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
      });

      it("shows suggestions when explicitly triggered", async () => {
        triggerAutocompletion(editor);
        await timeoutPromise(100);

        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
        lumine.commands.dispatch(editorView, "autocomplete:activate");
        await waitForAutocomplete(editor);

        assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
      });

      it("stays open when typing", async () => {
        triggerAutocompletion(editor, false, "a");
        await timeoutPromise(100);

        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
        lumine.commands.dispatch(editorView, "autocomplete:activate");
        await waitForAutocomplete(editor);

        typeText(editor, "b");
        assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
      });

      it("accepts the suggestion if there is one and auto-confirm single suggestion is enabled", async () => {
        lumine.config.set("autocomplete.enableAutoConfirmSingleSuggestion", true);
        mock.method(provider, "getSuggestions", (_) => [{ text: "omgok" }]);

        triggerAutocompletion(editor);
        await timeoutPromise(100);

        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
        lumine.commands.dispatch(editorView, "autocomplete:activate");
        await timeoutPromise(100);

        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
        assert.equal(editor.getText(), "omgok");
      });

      it("does not accept the suggestion if the event detail is activatedManually: false", async () => {
        lumine.config.set("autocomplete.enableAutoConfirmSingleSuggestion", true);
        mock.method(provider, "getSuggestions", (_) => [{ text: "omgok" }]);

        triggerAutocompletion(editor);
        await timeoutPromise(100);

        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
        lumine.commands.dispatch(editorView, "autocomplete:activate", {
          activatedManually: false,
        });
        await waitForAutocomplete(editor);
      });

      it("does not accept the suggestion if auto-confirm single suggestion is disabled", async () => {
        mock.method(provider, "getSuggestions", (_) => [{ text: "omgok" }]);

        triggerAutocompletion(editor);
        await timeoutPromise(100);

        lumine.config.set("autocomplete.enableAutoConfirmSingleSuggestion", false);
        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
        lumine.commands.dispatch(editorView, "autocomplete:activate");
        await waitForAutocomplete(editor);
      });

      it("includes the correct value for activatedManually when explicitly triggered", async () => {
        let receivedOptions;
        mock.method(provider, "getSuggestions", (options) => {
          receivedOptions = options;
          return [{ text: "omgok" }, { text: "ahgok" }];
        });

        triggerAutocompletion(editor);
        await timeoutPromise(100);

        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
        lumine.commands.dispatch(editorView, "autocomplete:activate");
        await waitForAutocomplete(editor);

        assert.notEqual(receivedOptions, undefined);
        assert.equal(receivedOptions.activatedManually, true);
      });

      it("does not auto-accept a single suggestion when filtering", async () => {
        mock.method(provider, "getSuggestions", ({ prefix }) => {
          let list = [];
          if ("a".indexOf(prefix) === 0) {
            list.push("a");
          }
          if ("abc".indexOf(prefix) === 0) {
            list.push("abc");
          }
          return list.map((t) => ({ text: t }));
        });

        typeText(editor, "a");
        lumine.commands.dispatch(editorView, "autocomplete:activate");
        await waitForAutocomplete(editor);

        assert.equal(editorView.querySelectorAll(".autocomplete li").length, 2);

        typeText(editor, "b");
        await waitForAutocomplete(editor);
      });
    });

    describe("when the replacementPrefix doesnt match the actual prefix", () => {
      describe("when snippets are not used", () => {
        beforeEach(() => {
          mock.method(provider, "getSuggestions", () => [
            { text: "something", replacementPrefix: "bcm" },
          ]);
        });

        it("only replaces the suggestion at cursors whos prefix matches the replacementPrefix", async () => {
          editor.setText(`abc abc
def`);
          editor.setCursorBufferPosition([0, 3]);
          editor.addCursorAtBufferPosition([0, 7]);
          editor.addCursorAtBufferPosition([1, 3]);
          triggerAutocompletion(editor, false, "m");
          await waitForAutocomplete(editor);

          assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
          let suggestionListView = editorView.querySelector(
            ".autocomplete autocomplete-suggestion-list",
          );
          lumine.commands.dispatch(suggestionListView, "autocomplete:confirm");
          assert.equal(
            editor.getText(),
            `asomething asomething
defm`,
          );
        });
      });

      describe("when snippets are used", () => {
        beforeEach(async () => {
          mock.method(provider, "getSuggestions", () => [
            { snippet: "ok(${1:omg})", replacementPrefix: "bcm" },
          ]);
          await lumine.packages.activatePackage(SNIPPETS_PATH);
        });

        it("only replaces the suggestion at cursors whos prefix matches the replacementPrefix", async () => {
          editor.setText(`abc abc
def`);
          editor.setCursorBufferPosition([0, 3]);
          editor.addCursorAtBufferPosition([0, 7]);
          editor.addCursorAtBufferPosition([1, 3]);
          triggerAutocompletion(editor, false, "m");
          await waitForAutocomplete(editor);

          assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
          let suggestionListView = editorView.querySelector(
            ".autocomplete autocomplete-suggestion-list",
          );
          lumine.commands.dispatch(suggestionListView, "autocomplete:confirm");
          assert.equal(
            editor.getText(),
            `aok(omg) aok(omg)
defm`,
          );
        });
      });
    });

    describe("select-previous event", () => {
      it("selects the previous item in the list", async () => {
        mock.method(provider, "getSuggestions", () => [
          { text: "ab" },
          { text: "abc" },
          { text: "abcd" },
        ]);

        triggerAutocompletion(editor, false, "a");
        await waitForAutocomplete(editor);
        let items = editorView.querySelectorAll(".autocomplete li");
        assert.ok(items[0].classList.contains("selected"));
        assert.ok(!items[1].classList.contains("selected"));
        assert.ok(!items[2].classList.contains("selected"));

        // Select previous item
        lumine.commands.dispatch(editorView, "core:move-up");

        items = editorView.querySelectorAll(".autocomplete li");
        assert.ok(!items[0].classList.contains("selected"));
        assert.ok(!items[1].classList.contains("selected"));
        assert.ok(items[2].classList.contains("selected"));
      });

      it("closes the autocomplete when up arrow pressed when only one item displayed", async () => {
        mock.method(provider, "getSuggestions", ({ prefix }) =>
          [{ text: "quicksort" }, { text: "quack" }].filter((val) => val.text.startsWith(prefix)),
        );

        typeText(editor, "q");
        typeText(editor, "u");
        await waitForAutocomplete(editor);

        // two items displayed, should not close
        lumine.commands.dispatch(editorView, "core:move-up");
        await timeoutPromise(1);

        let autocomplete = editorView.querySelector(".autocomplete");
        assert.ok(autocomplete instanceof HTMLElement);

        typeText(editor, "a");
        await waitForAutocomplete(editor);

        autocomplete = editorView.querySelector(".autocomplete");
        assert.ok(autocomplete instanceof HTMLElement);

        // one item displayed, should close
        lumine.commands.dispatch(editorView, "core:move-up");
        await timeoutPromise(1);

        autocomplete = editorView.querySelector(".autocomplete");
        assert.ok(!(autocomplete instanceof HTMLElement));
      });

      it("does not close the autocomplete when up arrow pressed with multiple items displayed but triggered on one item", async () => {
        mock.method(provider, "getSuggestions", ({ prefix }) =>
          [{ text: "quicksort" }, { text: "quack" }].filter((val) => val.text.startsWith(prefix)),
        );

        typeText(editor, "q");
        typeText(editor, "u");
        typeText(editor, "a");
        await waitForAutocomplete(editor);

        deleteText(editor);
        await waitForAutocomplete(editor);

        let autocomplete = editorView.querySelector(".autocomplete");
        assert.ok(autocomplete instanceof HTMLElement);

        lumine.commands.dispatch(editorView, "core:move-up");

        autocomplete = editorView.querySelector(".autocomplete");
        assert.ok(autocomplete instanceof HTMLElement);
      });
    });

    describe("select-next event", () => {
      it("selects the next item in the list", async () => {
        triggerAutocompletion(editor, false, "a");
        await waitForAutocomplete(editor);

        let items = editorView.querySelectorAll(".autocomplete li");
        assert.ok(items[0].classList.contains("selected"));
        assert.ok(!items[1].classList.contains("selected"));
        assert.ok(!items[2].classList.contains("selected"));

        // Select next item
        lumine.commands.dispatch(editorView, "core:move-down");

        items = editorView.querySelectorAll(".autocomplete li");
        assert.ok(!items[0].classList.contains("selected"));
        assert.ok(items[1].classList.contains("selected"));
        assert.ok(!items[2].classList.contains("selected"));
      });

      it("wraps to the first item when triggered at the end of the list", async () => {
        mock.method(provider, "getSuggestions", () => [
          { text: "ab" },
          { text: "abc" },
          { text: "abcd" },
        ]);

        triggerAutocompletion(editor, false, "a");
        await waitForAutocomplete(editor);

        let items = editorView.querySelectorAll(".autocomplete li");
        assert.ok(items[0].classList.contains("selected"));
        assert.ok(!items[1].classList.contains("selected"));
        assert.ok(!items[2].classList.contains("selected"));

        let suggestionListView = editorView.querySelector(
          ".autocomplete autocomplete-suggestion-list",
        );
        items = editorView.querySelectorAll(".autocomplete li");

        lumine.commands.dispatch(suggestionListView, "core:move-down");
        assert.ok(items[1].classList.contains("selected"));

        lumine.commands.dispatch(suggestionListView, "core:move-down");
        assert.ok(items[2].classList.contains("selected"));

        lumine.commands.dispatch(suggestionListView, "core:move-down");
        assert.ok(items[0].classList.contains("selected"));
      });
    });

    describe("label rendering", () => {
      describe("when no labels are specified", () => {
        beforeEach(() => {
          mock.method(provider, "getSuggestions", (_) => [{ text: "ok" }]);
        });

        it("displays the text in the suggestion", async () => {
          triggerAutocompletion(editor);
          await waitForAutocomplete(editor);
          let iconContainer = editorView.querySelector(".autocomplete li .icon-container");
          let leftLabel = editorView.querySelector(".autocomplete li .right-label");
          let rightLabel = editorView.querySelector(".autocomplete li .right-label");

          assert.equal(iconContainer.childNodes.length, 0);
          assert.equal(leftLabel.childNodes.length, 0);
          assert.equal(rightLabel.childNodes.length, 0);
        });
      });

      describe("when `type` is specified", () => {
        beforeEach(() => {
          mock.method(provider, "getSuggestions", (_) => [{ text: "ok", type: "omg" }]);
        });

        it("displays an icon in the icon-container", async () => {
          triggerAutocompletion(editor);
          await waitForAutocomplete(editor);

          let icon = editorView.querySelector(".autocomplete li .icon-container .icon");
          assert.equal(icon.textContent, "o");
        });
      });

      describe("when the `type` specified has a default icon", () => {
        beforeEach(() => {
          mock.method(provider, "getSuggestions", (_) => [{ text: "ok", type: "snippet" }]);
        });

        it("displays the default icon in the icon-container", async () => {
          triggerAutocompletion(editor);
          await waitForAutocomplete(editor);

          let icon = editorView.querySelector(".autocomplete li .icon-container .icon i");
          assert.ok(icon.classList.contains("icon-move-right"));
        });
      });

      describe("when `type` is an empty string", () => {
        beforeEach(() => {
          mock.method(provider, "getSuggestions", (_) => [{ text: "ok", type: "" }]);
        });

        it("does not display an icon in the icon-container", async () => {
          triggerAutocompletion(editor);
          await waitForAutocomplete(editor);

          let iconContainer = editorView.querySelector(".autocomplete li .icon-container");
          assert.equal(iconContainer.childNodes.length, 0);
        });
      });

      describe("when `iconHTML` is specified", () => {
        beforeEach(() => {
          mock.method(provider, "getSuggestions", (_) => [
            { text: "ok", iconHTML: '<i class="omg"></i>' },
          ]);
        });

        it("displays an icon in the icon-container", async () => {
          triggerAutocompletion(editor);
          await waitForAutocomplete(editor);

          let icon = editorView.querySelector(".autocomplete li .icon-container .icon .omg");
          assert.ok(icon instanceof HTMLElement);
        });
      });

      describe("when `iconHTML` is false", () => {
        beforeEach(() => {
          mock.method(provider, "getSuggestions", (_) => [
            { text: "ok", type: "something", iconHTML: false },
          ]);
        });

        it("does not display an icon in the icon-container", async () => {
          triggerAutocompletion(editor);
          await waitForAutocomplete(editor);

          let iconContainer = editorView.querySelector(".autocomplete li .icon-container");
          assert.equal(iconContainer.childNodes.length, 0);
        });
      });

      describe("when `iconHTML` is not a string and a `type` is specified", () => {
        beforeEach(() => {
          mock.method(provider, "getSuggestions", (_) => [
            { text: "ok", type: "something", iconHTML: true },
          ]);
        });

        it("displays the default icon in the icon-container", async () => {
          triggerAutocompletion(editor);
          await waitForAutocomplete(editor);

          let icon = editorView.querySelector(".autocomplete li .icon-container .icon");
          assert.equal(icon.textContent, "s");
        });
      });

      describe("when `iconHTML` is not a string and no type is specified", () => {
        beforeEach(() => {
          mock.method(provider, "getSuggestions", (_) => [{ text: "ok", iconHTML: true }]);
        });

        it("it does not display an icon", async () => {
          triggerAutocompletion(editor);
          await waitForAutocomplete(editor);

          let iconContainer = editorView.querySelector(".autocomplete li .icon-container");
          assert.equal(iconContainer.childNodes.length, 0);
        });
      });

      describe("when `rightLabel` is specified", () => {
        beforeEach(() => {
          mock.method(provider, "getSuggestions", (_) => [
            { text: "ok", rightLabel: '<i class="something">sometext</i>' },
          ]);
        });

        it("displays the text in the suggestion", async () => {
          triggerAutocompletion(editor);
          await waitForAutocomplete(editor);

          let label = editorView.querySelector(".autocomplete li .right-label");
          assert.equal(label.textContent, '<i class="something">sometext</i>');
        });
      });

      describe("when `rightLabelHTML` is specified", () => {
        beforeEach(() => {
          mock.method(provider, "getSuggestions", (_) => [
            { text: "ok", rightLabelHTML: '<i class="something">sometext</i>' },
          ]);
        });

        it("displays the text in the suggestion", async () => {
          triggerAutocompletion(editor);
          await waitForAutocomplete(editor);

          let label = editorView.querySelector(".autocomplete li .right-label .something");
          assert.equal(label.textContent, "sometext");
        });
      });

      describe("when `leftLabel` is specified", () => {
        beforeEach(() => {
          mock.method(provider, "getSuggestions", (_) => [
            { text: "ok", leftLabel: '<i class="something">sometext</i>' },
          ]);
        });

        it("displays the text in the suggestion", async () => {
          triggerAutocompletion(editor);
          await waitForAutocomplete(editor);

          let label = editorView.querySelector(".autocomplete li .left-label");
          assert.equal(label.textContent, '<i class="something">sometext</i>');
        });
      });

      describe("when `leftLabelHTML` is specified", () => {
        beforeEach(() => {
          mock.method(provider, "getSuggestions", (_) => [
            { text: "ok", leftLabelHTML: '<i class="something">sometext</i>' },
          ]);
        });

        it("displays the text in the suggestion", async () => {
          triggerAutocompletion(editor);
          await waitForAutocomplete(editor);

          let label = editorView.querySelector(".autocomplete li .left-label .something");
          assert.equal(label.textContent, "sometext");
        });
      });
    });

    describe("when clicking in the suggestion list", () => {
      beforeEach(() => {
        mock.method(provider, "getSuggestions", () => {
          let list = ["ab", "abc", "abcd", "abcde"];
          return list.map((text) => ({ text, description: `${text} yeah ok` }));
        });
      });

      it("will select the item and confirm the selection", async () => {
        triggerAutocompletion(editor, true, "a");
        await waitForAutocomplete(editor);

        // Get the second item
        let item = editorView.querySelectorAll(".autocomplete li")[1];

        // Click the item, expect list to be hidden and text to be added
        let mouse = document.createEvent("MouseEvents");
        mouse.initMouseEvent("mousedown", true, true, window);
        item.dispatchEvent(mouse);
        mouse = document.createEvent("MouseEvents");
        mouse.initMouseEvent("mouseup", true, true, window);
        item.dispatchEvent(mouse);

        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
        assert.deepEqual(editor.getBuffer().getLastLine(), item.textContent.trim());
      });

      it("will not close the list when the description is clicked", async () => {
        triggerAutocompletion(editor, true, "a");
        await waitForAutocomplete(editor);

        let description = editorView.querySelector(".autocomplete .suggestion-description-content");

        // Click the description, expect list to still show
        let mouse = document.createEvent("MouseEvents");
        mouse.initMouseEvent("mousedown", true, true, window);
        description.dispatchEvent(mouse);
        mouse = document.createEvent("MouseEvents");
        mouse.initMouseEvent("mouseup", true, true, window);
        description.dispatchEvent(mouse);

        assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
      });
    });

    describe("Keybind to navigate to descriptionMoreLink", () => {
      it("triggers openExternal on keybind if there is a description", async () => {
        mock.method(provider, "getSuggestions", () => [
          {
            text: "ab",
            description: "it is ab",
            descriptionMoreURL: "https://example.com/docs",
          },
        ]);
        mock.method(lumine.shell, "openExternal", async () => {});

        triggerAutocompletion(editor, true, "a");
        await waitForAutocomplete(editor);

        assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
        lumine.commands.dispatch(editorView, "autocomplete:navigate-to-description-more-link");
        assert.notEqual(lumine.shell.openExternal.mock.callCount(), 0);
      });

      it("reports a failure to open completion documentation", async () => {
        mock.method(provider, "getSuggestions", () => [
          {
            text: "ab",
            description: "it is ab",
            descriptionMoreURL: "https://example.com/docs",
          },
        ]);
        const error = new Error("no browser");
        const openExternalResult = error;
        mock.method(lumine.shell, "openExternal", async () => {
          throw openExternalResult;
        });
        mock.method(lumine.notifications, "addWarning", () => {});

        triggerAutocompletion(editor, true, "a");
        await waitForAutocomplete(editor);
        lumine.commands.dispatch(editorView, "autocomplete:navigate-to-description-more-link");
        await conditionPromise(() => lumine.notifications.addWarning.mock.callCount() > 0);

        assert.ok(
          lumine.notifications.addWarning.mock.calls.some((call) =>
            isDeepStrictEqual(call.arguments, [
              "Unable to open the completion documentation.",
              { detail: error.message, dismissable: true },
            ]),
          ),
        );
      });

      it("does not trigger openExternal on keybind if there is not a description", async () => {
        mock.method(provider, "getSuggestions", () => [{ text: "ab" }]);
        mock.method(lumine.shell, "openExternal", () => {});

        triggerAutocompletion(editor, true, "a");
        await waitForAutocomplete(editor);

        assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
        lumine.commands.dispatch(editorView, "autocomplete:navigate-to-description-more-link");
        assert.equal(lumine.shell.openExternal.mock.callCount(), 0);
      });
    });
  });

  describe("when opening a file without a path", () => {
    beforeEach(async () => {
      editor = await lumine.workspace.open("");
      editorView = lumine.views.getView(editor);

      await lumine.packages.activatePackage("language-text");

      // Activate the package
      mainModule = (await lumine.packages.activatePackage("autocomplete")).mainModule;

      await conditionPromise(() => {
        return mainModule && mainModule.autocompleteManager && mainModule.autocompleteManager.ready;
      });

      ({ autocompleteManager } = mainModule);
      mock.method(autocompleteManager, "findSuggestions");
      mock.method(autocompleteManager, "displaySuggestions");
    });

    describe("when strict matching is used", () => {
      beforeEach(() => lumine.config.set("autocomplete.strictMatching", true));

      it("using strict matching does not cause issues when typing", async () => {
        editor.moveToBottom();
        typeText(editor, "h");
        typeText(editor, "e");
        typeText(editor, "l");
        typeText(editor, "l");
        typeText(editor, "o");

        await conditionPromise(() => autocompleteManager.findSuggestions.mock.callCount() === 1);
      });
    });
  });

  describe("when opening a javascript file", () => {
    beforeEach(async () => {
      lumine.config.set("autocomplete.enableAutoActivation", true);

      editor = await lumine.workspace.open("sample.js");
      editorView = lumine.views.getView(editor);

      await lumine.packages.activatePackage("language-javascript");

      mainModule = (await lumine.packages.activatePackage("autocomplete")).mainModule;

      await conditionPromise(() => {
        autocompleteManager = mainModule.autocompleteManager;
        return autocompleteManager;
      });

      await timeoutPromise(
        autocompleteManager.providerManager.defaultProvider.deferBuildWordListInterval + 100,
      );
    });

    describe("when the built-in provider is disabled", () =>
      it("should not show the suggestion list", async () => {
        lumine.config.set("autocomplete.enableBuiltinProvider", false);
        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
        triggerAutocompletion(editor);
        await timeoutPromise(100);

        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
      }));

    describe("when the buffer changes", () => {
      it("should show the suggestion list when suggestions are found", async () => {
        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
        triggerAutocompletion(editor);
        await waitForAutocomplete(editor);

        assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);

        // Check suggestions
        let suggestions = ["function", "if", "left", "shift"];
        let s = editorView.querySelectorAll(".autocomplete li span.word");
        for (let i = 0; i < s.length; i++) {
          let item = s[i];
          assert.deepEqual(item.innerText, suggestions[i]);
        }
      });

      it("should not show the suggestion list when no suggestions are found", async () => {
        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));

        editor.moveToBottom();
        typeText(editor, "x");

        await waitForAutocompleteToDisappear(editor);
      });

      it("shows the suggestion list on backspace if allowed", async () => {
        lumine.config.set("autocomplete.backspaceTriggersAutocomplete", true);
        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));

        editor.moveToBottom();
        typeText(editor, "f");
        typeText(editor, "u");
        await waitForAutocomplete(editor);

        assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
        typeText(editor, "\r");
        await waitForAutocompleteToDisappear(editor);

        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
        let key = lumine.keymaps.constructor.buildKeydownEvent("backspace", {
          target: document.activeElement,
        });
        lumine.keymaps.handleKeyboardEvent(key);
        await timeoutPromise(100);

        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
        key = lumine.keymaps.constructor.buildKeydownEvent("backspace", {
          target: document.activeElement,
        });
        lumine.keymaps.handleKeyboardEvent(key);
        await waitForAutocomplete(editor);

        assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
        assert.equal(editor.lineTextForBufferRow(13), "f");
      });

      it("does not shows the suggestion list on backspace if disallowed", async () => {
        lumine.config.set("autocomplete.backspaceTriggersAutocomplete", false);
        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));

        editor.moveToBottom();
        typeText(editor, "f");
        typeText(editor, "u");
        await waitForAutocomplete(editor);

        assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
        typeText(editor, "\r");

        await waitForAutocompleteToDisappear(editor);
        let key = lumine.keymaps.constructor.buildKeydownEvent("backspace", {
          target: document.activeElement,
        });
        lumine.keymaps.handleKeyboardEvent(key);

        await waitForAutocompleteToDisappear(editor);
        key = lumine.keymaps.constructor.buildKeydownEvent("backspace", {
          target: document.activeElement,
        });
        lumine.keymaps.handleKeyboardEvent(key);
        await timeoutPromise(100);

        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
        assert.equal(editor.lineTextForBufferRow(13), "f");
      });

      it("keeps the suggestion list open when it's already open on backspace", async () => {
        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));

        editor.moveToBottom();
        typeText(editor, "f");
        typeText(editor, "u");
        await waitForAutocomplete(editor);
        assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);

        let key = lumine.keymaps.constructor.buildKeydownEvent("backspace", {
          target: document.activeElement,
        });
        lumine.keymaps.handleKeyboardEvent(key);
        await waitForAutocomplete(editor);

        assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
        assert.equal(editor.lineTextForBufferRow(13), "f");
      });

      it("does not open the suggestion on backspace when it's closed", async () => {
        lumine.config.set("autocomplete.backspaceTriggersAutocomplete", false);
        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));

        editor.setCursorBufferPosition([2, 39]); // at the end of `items`

        let key = lumine.keymaps.constructor.buildKeydownEvent("backspace", {
          target: document.activeElement,
        });
        lumine.keymaps.handleKeyboardEvent(key);

        await timeoutPromise(100);
        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
      });

      it("hides completion during IME composition and resumes after composition ends", async () => {
        const activeElement = editorView.querySelector("input");
        mock.method(autocompleteManager.suggestionList, "changeItems");

        editor.moveToBottom();
        typeText(editor, "q");
        typeText(editor, "u");

        await waitForAutocomplete(editor);

        assert.notEqual(autocompleteManager.suggestionList.changeItems.mock.callCount(), 0);
        assert.equal(
          autocompleteManager.suggestionList.changeItems.mock.calls.at(-1).arguments[0][0].text,
          "quicksort",
        );
        autocompleteManager.suggestionList.changeItems.mock.resetCalls();

        activeElement.dispatchEvent(
          buildIMECompositionEvent("compositionstart", { data: "i", target: activeElement }),
        );
        assert.equal(autocompleteManager.suggestionList.isActive(), false);
        activeElement.dispatchEvent(
          buildIMECompositionEvent("compositionupdate", { data: "i", target: activeElement }),
        );
        await timeoutPromise(50);
        assert.equal(
          autocompleteManager.suggestionList.changeItems.mock.calls.every(
            (call) => call.arguments[0] === null,
          ),
          true,
        );
        autocompleteManager.suggestionList.changeItems.mock.resetCalls();

        activeElement.dispatchEvent(
          buildIMECompositionEvent("compositionupdate", { data: "ï", target: activeElement }),
        );
        await timeoutPromise(50);
        assert.ok(
          autocompleteManager.suggestionList.changeItems.mock.calls.some((call) =>
            isDeepStrictEqual(call.arguments, [null]),
          ),
        );
        assert.equal(
          autocompleteManager.suggestionList.changeItems.mock.calls.every(
            (call) => call.arguments[0] === null,
          ),
          true,
        );
        activeElement.dispatchEvent(
          buildIMECompositionEvent("compositionend", { target: activeElement }),
        );
        assert.equal(autocompleteManager.compositionInProgress, false);
        // Composition updates replace the selected composing text themselves.
        // Commit the final character, as Chromium's following textInput does.
        typeText(editor, "i");
        await waitForAutocomplete(editor);
        assert.equal(
          autocompleteManager.suggestionList.items.some((item) => item.text === "quicksort"),
          true,
        );
      });

      it("does not show the suggestion list when it is triggered then no longer needed", async () => {
        editor.moveToBottom();
        typeText(editor, "f");
        typeText(editor, "u");
        typeText(editor, "\r");

        await timeoutPromise(100);

        assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
      });
    });

    describe(".cancel()", () => {
      it("unbinds autocomplete event handlers for move-up and move-down", () => {
        triggerAutocompletion(editor, false);

        autocompleteManager.hideSuggestionList();
        editorView = lumine.views.getView(editor);
        lumine.commands.dispatch(editorView, "core:move-down");
        assert.equal(editor.getCursorBufferPosition().row, 1);

        lumine.commands.dispatch(editorView, "core:move-up");
        assert.equal(editor.getCursorBufferPosition().row, 0);
      });
    });
  });

  describe("when a long completion exists", () => {
    beforeEach(async () => {
      lumine.config.set("autocomplete.enableAutoActivation", true);

      editor = await lumine.workspace.open("samplelong.js");

      // Activate the package
      mainModule = (await lumine.packages.activatePackage("autocomplete")).mainModule;

      await conditionPromise(() => mainModule.autocompleteManager);
      autocompleteManager = mainModule.autocompleteManager;
    });

    it("sets the width of the view to be wide enough to contain the longest completion without scrolling", async () => {
      editor.moveToBottom();
      editor.insertNewline();
      typeText(editor, "t");

      await waitForAutocomplete(editor);

      let suggestionListView = autocompleteManager.suggestionList.suggestionListElement;
      assert.equal(suggestionListView.scrollWidth, suggestionListView.offsetWidth);
    });
  });

  describe("when watching an external text editor for a given set of provider labels", () => {
    let bottomEditor;
    let bottomEditorView;
    let autocompleteDisposable;

    beforeEach(async () => {
      // Activate package.
      const pck = await lumine.packages.activatePackage("autocomplete");
      mainModule = pck.mainModule;

      autocompleteManager = mainModule.autocompleteManager;

      // Create external providers with labels.
      let bottomProvider = {
        labels: ["bottom-label"],
        scopeSelector: "*",
        getSuggestions(_) {
          return [{ text: "bottom" }];
        },
      };
      mainModule.consumeAutocomplete(bottomProvider);

      let centerProvider = {
        labels: ["workspace-center"],
        scopeSelector: "*",
        getSuggestions(_) {
          return [{ text: "center" }];
        },
      };
      mainModule.consumeAutocomplete(centerProvider);

      editor = await lumine.workspace.open("");
      editorView = lumine.views.getView(editor);

      // Create an editor in the bottom panel,
      // requesting autocompletions from a given label.
      bottomEditor = new TextEditor();

      bottomEditor.setGrammar(lumine.grammars.grammarForScopeName("text.plain"));
      bottomEditorView = lumine.views.getView(bottomEditor);
      lumine.workspace.addBottomPanel({ item: bottomEditorView, visible: true });
      autocompleteDisposable = autocompleteManager.watchEditor(bottomEditor, ["bottom-label"]);
    });

    it("provides appropriate autocompletions when each editor is focused.", async () => {
      bottomEditorView.focus();
      triggerAutocompletion(bottomEditor);
      await waitForAutocomplete(bottomEditor);

      assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));

      let items = bottomEditorView.querySelectorAll(".autocomplete li");
      assert.deepEqual(items.length, 1);
      assert.deepEqual(items[0].innerText.trim(), "bottom");

      editorView.focus();
      triggerAutocompletion(editor);
      await waitForAutocomplete(editor);

      assert.ok(!(bottomEditorView.querySelector(".autocomplete") instanceof HTMLElement));

      items = editorView.querySelectorAll(".autocomplete li");
      assert.deepEqual(items.length, 1);
      assert.deepEqual(items[0].innerText.trim(), "center");
    });

    it("stops providing autocompletions when disposed.", async () => {
      autocompleteDisposable.dispose();
      bottomEditorView.focus();
      triggerAutocompletion(bottomEditor);
      await timeoutPromise(100);
      assert.ok(!(bottomEditorView.querySelector(".autocomplete") instanceof HTMLElement));
    });

    it("ignores autocomplete:activate dispatched from an editor it is not watching.", async () => {
      // Regression test: the handler read this.editor without checking the
      // dispatch target, so activating from an unwatched editor (a prompt a
      // package built itself, like git-panel's commit box) raised the overlay
      // in whichever watched editor held focus last.
      editorView.focus();

      const strayEditor = new TextEditor();

      strayEditor.setGrammar(lumine.grammars.grammarForScopeName("text.plain"));
      const strayView = lumine.views.getView(strayEditor);
      lumine.workspace.addBottomPanel({ item: strayView, visible: true });
      strayView.focus();

      lumine.commands.dispatch(strayView, "autocomplete:activate");
      await timeoutPromise(100);

      assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
      assert.ok(!(strayView.querySelector(".autocomplete") instanceof HTMLElement));
      strayEditor.destroy();
    });

    it("shows the suggestion overlay on screen for a mini editor in a panel.", async () => {
      // Regression test: mini editors keep the stylesheet `contain` value
      // (pane editors get an inline `contain: size` from the component). With
      // layout/paint containment on lumine-text-editor, the editor became the
      // containing block for its position-fixed lumine-overlay child and
      // paint-clipped it, so the suggestion list of a panel editor (e.g. the
      // search-panel find field) was confirmed "blind" — active but invisible.
      // The suite attaches the workspace without a height, which collapses it
      // to a zero-height scroller; focusing anything inside then scrolls it,
      // and a scrolled `contain: strict` ancestor drags every "fixed" overlay
      // with it. A real workspace always fills the window, so give it one —
      // the assertions below still catch any re-rooting or containment leak.
      workspaceElement.style.height = "400px";

      const miniEditor = new TextEditor({ mini: true });

      miniEditor.setGrammar(lumine.grammars.grammarForScopeName("text.plain"));
      const miniView = lumine.views.getView(miniEditor);
      const container = document.createElement("div");
      container.appendChild(miniView);
      lumine.workspace.addBottomPanel({ item: container, visible: true });
      autocompleteManager.watchEditor(miniEditor, ["bottom-label"]);

      miniView.focus();
      triggerAutocompletion(miniEditor, false, "b");
      await waitForAutocomplete(miniEditor);

      const contain = getComputedStyle(miniView).contain;
      assert.equal(contain.includes("layout"), false);
      assert.equal(contain.includes("paint"), false);
      assert.equal(contain.includes("content"), false); // content = layout paint

      // The overlay wrapper is position: fixed with viewport coordinates; the
      // editor must not re-root it, so its client rect matches its style.
      const overlay = miniView.querySelector("lumine-overlay");
      assert.ok(overlay instanceof HTMLElement);
      const overlayRect = overlay.getBoundingClientRect();
      assert.ok(overlayRect.height > 0);
      assert.ok(Math.abs(overlayRect.top - parseFloat(overlay.style.top)) < 2);
      assert.ok(Math.abs(overlayRect.left - parseFloat(overlay.style.left)) < 2);
      assert.ok(overlayRect.top >= 0);
      assert.ok(overlayRect.bottom <= window.innerHeight);

      workspaceElement.style.height = "";
    });
  });
});
