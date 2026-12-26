const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const specDirectory = require("node:path").resolve(__dirname, "../../spec");
beforeEach(require("../../spec/spec-helper").prepare);
const { typeText } = require("../../spec/editor-input");
const { timeoutPromise, conditionPromise } = require("../../spec/spec-helper");
const path = require("path");

describe("Async providers", () => {
  let editorView, editor, mainModule, autocompleteManager, registration;

  beforeEach(async () => {
    const textGrammarPackage = await lumine.packages.activatePackage("language-text");
    await textGrammarPackage.resourceLoadPromise;
    lumine.workspace.project.setPaths([path.join(specDirectory, "fixtures")]);

    // Set to live completion
    lumine.config.set("autocomplete.enableAutoActivation", true);
    lumine.config.set("editor.fontSize", "16");

    // Set the completion delay
    lumine.config.set("autocomplete.autoActivationDelay", 100);

    let workspaceElement = lumine.views.getView(lumine.workspace);
    globalThis.attachToDOM(workspaceElement);

    editor = await lumine.workspace.open("sample.js");

    await lumine.packages.activatePackage("language-javascript");

    // Activate the package
    mainModule = (await lumine.packages.activatePackage("autocomplete")).mainModule;

    await conditionPromise(() => {
      autocompleteManager = mainModule.autocompleteManager;
      return autocompleteManager;
    });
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
