const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { openJavaScript } = require("../../spec/manager-fixture");
const { typeText } = require("../../spec/editor-input");
const { timeoutPromise, conditionPromise } = require("../../spec/spec-helper");

describe("Async providers", () => {
  let editorView, editor, autocompleteManager, registration;

  beforeEach(async (t) => {
    ({ editor, autocompleteManager } = await openJavaScript(t));
  });

  afterEach(() => {
    if (registration) {
      registration.dispose();
    }
  });

  describe("when an async provider is registered", () => {
    let testAsyncProvider;

    beforeEach(() => {
      testAsyncProvider = {
        getSuggestions(_options) {
          return new Promise((resolve) => {
            setTimeout(() => {
              resolve([
                {
                  text: "asyncProvided",
                  replacementPrefix: "asyncProvided",
                  rightLabel: "asyncProvided",
                },
              ]);
            }, 10);
          });
        },
        scopeSelector: ".source.js",
      };
      registration = lumine.packages.serviceHub.provide(
        "autocomplete.provider",
        "1.0.0",
        testAsyncProvider,
      );
    });

    it("should provide completions when a provider returns a promise that results in an array of suggestions", async () => {
      editor.moveToBottom();
      typeText(editor, "o");

      await conditionPromise(() => {
        const context = autocompleteManager.suggestionContext;
        const first = autocompleteManager.suggestionList.items?.[0];
        const view = autocompleteManager.suggestionList._suggestionListElement;
        return (
          autocompleteManager.editor === editor &&
          context?.editor === editor &&
          context.position.isEqual(editor.getCursorBufferPosition()) &&
          context.isCurrent() &&
          first?.provider === testAsyncProvider &&
          first.rightLabel === "asyncProvided" &&
          view?.element.querySelector("li .right-label")?.textContent === "asyncProvided"
        );
      });

      let suggestionListView = autocompleteManager.suggestionList.suggestionListElement;
      assert.equal(
        suggestionListView.element.querySelector("li .right-label").textContent,
        "asyncProvided",
      );
    });
  });

  describe("when a provider takes a long time to provide suggestions", () => {
    beforeEach(() => {
      let testAsyncProvider = {
        scopeSelector: ".source.js",
        getSuggestions(_options) {
          return new Promise((resolve) => {
            setTimeout(
              () =>
                resolve([
                  {
                    text: "asyncProvided",
                    replacementPrefix: "asyncProvided",
                    rightLabel: "asyncProvided",
                  },
                ]),
              1000,
            );
          });
        },
      };
      registration = lumine.packages.serviceHub.provide(
        "autocomplete.provider",
        "1.0.0",
        testAsyncProvider,
      );
    });

    it("does not show the suggestion list when it is triggered then no longer needed", async () => {
      editorView = lumine.views.getView(editor);

      editor.moveToBottom();
      typeText(editor, "o");

      // Waiting will kick off the suggestion request
      typeText(editor, "\r");
      await timeoutPromise(100);

      // Expect nothing because the provider has not come back yet
      assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));

      // Wait til the longass provider comes back
      await timeoutPromise(1000);

      assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
    });
  });
});
