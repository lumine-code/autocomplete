const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { openWithProvider } = require("../../spec/manager-fixture");
const { typeText } = require("../../spec/editor-input");
const {
  conditionPromise,
  triggerAutocompletion,
  waitForAutocomplete,
} = require("../../spec/spec-helper");

let editor, editorView, provider;
beforeEach(async (t) => {
  ({ editor, editorView, provider } = await openWithProvider(t));
});

function simulateClick(element) {
  element.dispatchEvent(new PointerEvent("mousedown", { bubbles: true, cancelable: true }));
  element.dispatchEvent(new PointerEvent("mouseup", { bubbles: true, cancelable: true }));
  element.dispatchEvent(new PointerEvent("click", { bubbles: true, cancelable: true }));
}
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
    let suggestionListView = editorView.querySelector(".autocomplete autocomplete-suggestion-list");
    lumine.commands.dispatch(suggestionListView, "autocomplete:confirm");

    assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
  });

  it("hides the suggestions list when a suggestion is clicked on", async () => {
    triggerAutocompletion(editor, false, "a");
    await waitForAutocomplete(editor);

    assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);

    // Accept suggestion
    let suggestionListView = editorView.querySelector(".autocomplete autocomplete-suggestion-list");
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
      provider.getSuggestions = () => [{ text: "someMethod()", replacementPrefix: "" }];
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
      provider.getSuggestions = () => [{ text: "oneomgtwo", replacementPrefix: "one" }];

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
      provider.getSuggestions = () => [{ text: "oneomgtwo", replacementPrefix: "one" }];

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
      provider.getSuggestions = () => [{ text: "oneomgtwo()", replacementPrefix: "one" }];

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

      provider.getSuggestions = () => [{ text: "oneomgtwo()", replacementPrefix: "one" }];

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
    beforeEach(
      () => (provider.getSuggestions = () => [{ text: "oneomgTwo", replacementPrefix: "one" }]),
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
