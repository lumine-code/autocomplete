const { prepare } = require("./spec-helper");
async function prepareManager(t) {
  prepare(t);
  const grammar = await lumine.packages.activatePackage("language-text");
  await grammar.resourceLoadPromise;
  lumine.workspace.project.setPaths([require("node:path").join(__dirname, "fixtures")]);
  lumine.config.set("autocomplete.enableAutoActivation", true);
  lumine.config.set("editor.fontSize", "16");
  lumine.config.set("autocomplete.autoActivationDelay", 100);
  lumine.config.set("autocomplete.maxVisibleSuggestions", 10);
  lumine.config.set("autocomplete.consumeSuffix", true);
  const workspaceElement = lumine.views.getView(lumine.workspace);
  globalThis.attachToDOM(workspaceElement);
  return workspaceElement;
}

async function openWithProvider(t) {
  await prepareManager(t);
  const editor = await lumine.workspace.open("");
  const editorView = lumine.views.getView(editor);
  const { mainModule } = await lumine.packages.activatePackage("autocomplete");
  await mainModule.autocompleteManager.prepareCompletion(true);
  const provider = {
    scopeSelector: "*",
    inclusionPriority: 2,
    excludeLowerPriority: true,
    getSuggestions() {
      return ["ab", "abc", "abcd", "abcde"].map((text) => ({ text }));
    },
  };
  mainModule.consumeAutocomplete(provider, 3);
  return { mainModule, editor, editorView, provider };
}

async function openJavaScript(t) {
  await prepareManager(t);
  const grammar = await lumine.packages.activatePackage("language-javascript");
  await grammar.resourceLoadPromise;
  const editor = await lumine.workspace.open("sample.js");
  const { mainModule } = await lumine.packages.activatePackage("autocomplete");
  return { editor, autocompleteManager: mainModule.autocompleteManager };
}

module.exports = { openWithProvider, prepareManager, openJavaScript };
