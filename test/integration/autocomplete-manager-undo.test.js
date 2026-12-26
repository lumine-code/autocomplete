const { describe, beforeEach, it } = require("node:test");
const assert = require("node:assert/strict");
const specDirectory = require("node:path").resolve(__dirname, "../../spec");
beforeEach(require("../../spec/spec-helper").prepare);
const { typeText } = require("../../spec/editor-input");
const { conditionPromise, waitForAutocomplete } = require("../../spec/spec-helper");
const path = require("path");

describe("Autocomplete Manager undo transactions", () => {
  let editorView;
  let editor;
  let mainModule;

  beforeEach(async () => {
    const textGrammarPackage = await lumine.packages.activatePackage("language-text");
    await textGrammarPackage.resourceLoadPromise;
    lumine.workspace.project.setPaths([path.join(specDirectory, "fixtures")]);
    // Set to live completion
    lumine.config.set("autocomplete.enableAutoActivation", true);
    lumine.config.set("editor.fontSize", "16");

    let workspaceElement = lumine.views.getView(lumine.workspace);
    globalThis.attachToDOM(workspaceElement);
  });

  describe("Undo a completion", () => {
    beforeEach(async () => {
      lumine.config.set("autocomplete.enableAutoActivation", true);

      editor = await lumine.workspace.open("sample.js");

      await lumine.packages.activatePackage("language-javascript");

      // Activate the package
      mainModule = (await lumine.packages.activatePackage("autocomplete")).mainModule;

      await conditionPromise(
        () => mainModule.autocompleteManager && mainModule.autocompleteManager.ready,
      );
    });

    it("restores the previous state", async () => {
      // Trigger an autocompletion
      editor.moveToBottom();
      editor.moveToBeginningOfLine();
      typeText(editor, "f");

      await waitForAutocomplete(editor);

      // Accept suggestion
      editorView = lumine.views.getView(editor);
      lumine.commands.dispatch(editorView, "autocomplete:confirm");

      assert.deepEqual(editor.getBuffer().getLastLine(), "function");

      editor.undo();

      assert.deepEqual(editor.getBuffer().getLastLine(), "f");
    });
  });
});
