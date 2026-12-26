const { describe, it, mock, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { prepareManager } = require("../../spec/manager-fixture");
const { typeText } = require("../../spec/editor-input");
const {
  conditionPromise,
  timeoutPromise,
  triggerAutocompletion,
  waitForAutocomplete,
  waitForAutocompleteToDisappear,
  buildIMECompositionEvent,
} = require("../../spec/spec-helper");

let editor, editorView, mainModule, autocompleteManager;
beforeEach(prepareManager);

describe("when opening a file without a path", () => {
  beforeEach(async () => {
    editor = await lumine.workspace.open("");
    editorView = lumine.views.getView(editor);

    mainModule = (await lumine.packages.activatePackage("autocomplete")).mainModule;

    autocompleteManager = mainModule.autocompleteManager;
    assert.equal(autocompleteManager.ready, true);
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
    editor = await lumine.workspace.open("sample.js");
    editorView = lumine.views.getView(editor);

    await lumine.packages.activatePackage("language-javascript");

    mainModule = (await lumine.packages.activatePackage("autocomplete")).mainModule;

    autocompleteManager = mainModule.autocompleteManager;
    await autocompleteManager.providerManager.prepare(true);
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
      globalThis.assertCalledWith(autocompleteManager.suggestionList.changeItems, null);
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
    editor = await lumine.workspace.open("samplelong.js");

    mainModule = (await lumine.packages.activatePackage("autocomplete")).mainModule;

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
