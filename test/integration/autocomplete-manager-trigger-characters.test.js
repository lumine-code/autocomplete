const { describe, beforeEach, it } = require("node:test");
const assert = require("node:assert/strict");
const specDirectory = require("node:path").resolve(__dirname, "../../spec");
beforeEach(require("../../spec/spec-helper").prepare);
const { typeText } = require("../../spec/editor-input");
const path = require("path");
const { conditionPromise, timeoutPromise, waitForAutocomplete } = require("../../spec/spec-helper");

describe("Autocomplete Manager trigger characters", () => {
  let editor, editorView, mainModule, provider;

  const registerProvider = (triggerCharacters) => {
    provider = {
      scopeSelector: "*",
      inclusionPriority: 2,
      excludeLowerPriority: true,
      triggerCharacters,
      requests: [],
      getSuggestions(options) {
        this.requests.push(options);
        return [{ text: "log" }, { text: "logGroup" }];
      },
    };
    mainModule.consumeAutocomplete(provider);
  };

  beforeEach(async () => {
    const textGrammarPackage = await lumine.packages.activatePackage("language-text");
    await textGrammarPackage.resourceLoadPromise;
    lumine.workspace.project.setPaths([path.join(specDirectory, "fixtures")]);

    lumine.config.set("autocomplete.autoActivationDelay", 0);
    lumine.config.set("editor.fontSize", "16");
    globalThis.attachToDOM(lumine.views.getView(lumine.workspace));

    editor = await lumine.workspace.open("");
    editorView = lumine.views.getView(editor);
    mainModule = (await lumine.packages.activatePackage("autocomplete")).mainModule;
    await conditionPromise(
      () => mainModule.autocompleteManager && mainModule.autocompleteManager.ready,
    );
  });

  describe("when suggestions on keystroke are off", () => {
    beforeEach(() => lumine.config.set("autocomplete.enableAutoActivation", false));

    it("opens the list on a character the provider declared", async () => {
      registerProvider(new Set(["."]));

      typeText(editor, "console");
      await timeoutPromise(200);
      assert.equal(editorView.querySelectorAll(".autocomplete li").length, 0);

      typeText(editor, ".");
      await waitForAutocomplete(editor);
    });

    it("leaves the list closed on a character no provider declared", async () => {
      registerProvider(new Set(["."]));

      typeText(editor, ":");
      await timeoutPromise(200);
      assert.equal(editorView.querySelectorAll(".autocomplete li").length, 0);
      assert.equal(provider.requests.length, 0);
    });

    it("leaves the list closed when the provider declares nothing", async () => {
      registerProvider(undefined);

      typeText(editor, ".");
      await timeoutPromise(200);
      assert.equal(editorView.querySelectorAll(".autocomplete li").length, 0);
      assert.equal(provider.requests.length, 0);
    });

    it("re-reads the declared characters rather than snapshotting them", async () => {
      const characters = new Set();
      registerProvider(characters);

      typeText(editor, ".");
      await timeoutPromise(200);
      assert.equal(provider.requests.length, 0);

      // A language server advertises its trigger characters only once it has
      // started, well after the provider was registered.
      characters.add(".");
      typeText(editor, ".");
      await waitForAutocomplete(editor);
    });
  });

  describe("the request it makes", () => {
    beforeEach(() => lumine.config.set("autocomplete.enableAutoActivation", true));

    it("reports the trigger character and its kind", async () => {
      registerProvider(new Set(["."]));

      typeText(editor, "l");
      await waitForAutocomplete(editor);
      assert.equal(provider.requests[0].triggerKind, 1);
      assert.equal(provider.requests[0].triggerCharacter, null);

      typeText(editor, ".");
      await conditionPromise(() => provider.requests.length > 1);
      const request = provider.requests[provider.requests.length - 1];
      assert.equal(request.triggerKind, 2);
      assert.equal(request.triggerCharacter, ".");
    });

    it("reports an invocation when the menu is asked for by hand", async () => {
      lumine.config.set("autocomplete.enableAutoConfirmSingleSuggestion", false);
      registerProvider(new Set(["."]));

      typeText(editor, ".");
      await waitForAutocomplete(editor);
      assert.equal(provider.requests[0].triggerKind, 2);

      lumine.commands.dispatch(editorView, "autocomplete:activate");
      await conditionPromise(() => provider.requests.length > 1);
      const request = provider.requests[provider.requests.length - 1];
      assert.equal(request.triggerKind, 1);
      assert.equal(request.triggerCharacter, null);
    });
  });
});
