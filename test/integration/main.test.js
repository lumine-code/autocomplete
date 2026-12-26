const { describe, beforeEach, it } = require("node:test");
const assert = require("node:assert/strict");
const specDirectory = require("node:path").resolve(__dirname, "../../spec");
beforeEach(require("../../spec/spec-helper").prepare);
const { typeText } = require("../../spec/editor-input");
const { conditionPromise, waitForAutocomplete } = require("../../spec/spec-helper");
const path = require("path");

describe("Autocomplete", () => {
  let editorView;
  let editor;
  let autocompleteManager;
  let mainModule;

  beforeEach(async () => {
    const textGrammarPackage = await lumine.packages.activatePackage("language-text");
    await textGrammarPackage.resourceLoadPromise;
    lumine.workspace.project.setPaths([path.join(specDirectory, "fixtures")]);

    // Set to live completion
    lumine.config.set("autocomplete.enableAutoActivation", true);
    lumine.config.set("autocomplete.fileBlacklist", [".*", "*.md"]);

    let workspaceElement = lumine.views.getView(lumine.workspace);
    globalThis.attachToDOM(workspaceElement);

    editor = await lumine.workspace.open("sample.js");
    await lumine.packages.activatePackage("language-javascript");

    // Activate the package
    mainModule = (await lumine.packages.activatePackage("autocomplete")).mainModule;

    await conditionPromise(
      () => mainModule.autocompleteManager && mainModule.autocompleteManager.ready,
    );

    autocompleteManager = mainModule.autocompleteManager;
    editorView = lumine.views.getView(editor);
  });

  describe("@activate()", () =>
    it("activates autocomplete and initializes AutocompleteManager", () => {
      assert.notEqual(autocompleteManager, undefined);
      assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
    }));

  describe("@deactivate()", () => {
    it("removes all autocomplete views", async () => {
      // Trigger an autocompletion
      editor.moveToBottom();
      typeText(editor, "A");

      await waitForAutocomplete(editor);

      assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);

      // Deactivate the package
      await lumine.packages.deactivatePackage("autocomplete");
      assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
    });
  });
});
