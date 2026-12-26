const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { openWithProvider } = require("../../spec/manager-fixture");
const { typeText } = require("../../spec/editor-input");
const {
  timeoutPromise,
  triggerAutocompletion,
  waitForAutocomplete,
} = require("../../spec/spec-helper");

let editor, editorView, provider;
beforeEach(async (t) => {
  ({ editor, editorView, provider } = await openWithProvider(t));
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
    provider.getSuggestions = () => [{ text: "omgok" }];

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
    provider.getSuggestions = () => [{ text: "omgok" }];

    triggerAutocompletion(editor);
    await timeoutPromise(100);

    assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
    lumine.commands.dispatch(editorView, "autocomplete:activate", {
      activatedManually: false,
    });
    await waitForAutocomplete(editor);
  });

  it("does not accept the suggestion if auto-confirm single suggestion is disabled", async () => {
    provider.getSuggestions = () => [{ text: "omgok" }];

    triggerAutocompletion(editor);
    await timeoutPromise(100);

    lumine.config.set("autocomplete.enableAutoConfirmSingleSuggestion", false);
    assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
    lumine.commands.dispatch(editorView, "autocomplete:activate");
    await waitForAutocomplete(editor);
  });

  it("includes the correct value for activatedManually when explicitly triggered", async () => {
    let receivedOptions;
    provider.getSuggestions = (options) => {
      receivedOptions = options;
      return [{ text: "omgok" }, { text: "ahgok" }];
    };

    triggerAutocompletion(editor);
    await timeoutPromise(100);

    assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
    lumine.commands.dispatch(editorView, "autocomplete:activate");
    await waitForAutocomplete(editor);

    assert.notEqual(receivedOptions, undefined);
    assert.equal(receivedOptions.activatedManually, true);
  });

  it("does not auto-accept a single suggestion when filtering", async () => {
    provider.getSuggestions = ({ prefix }) => {
      let list = [];
      if ("a".indexOf(prefix) === 0) {
        list.push("a");
      }
      if ("abc".indexOf(prefix) === 0) {
        list.push("abc");
      }
      return list.map((t) => ({ text: t }));
    };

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
      provider.getSuggestions = () => [{ text: "something", replacementPrefix: "bcm" }];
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
      provider.getSuggestions = () => [{ snippet: "ok(${1:omg})", replacementPrefix: "bcm" }];
      await lumine.packages.activatePackage("snippets");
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
