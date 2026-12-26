const { describe, beforeEach, afterEach, it, mock } = require("node:test");
const assert = require("node:assert/strict");
beforeEach(require("../../spec/spec-helper").prepare);
describe("Autocomplete command availability", () => {
  let main, manager, editor, other;
  beforeEach(async () => {
    const textGrammarPackage = await lumine.packages.activatePackage("language-text");
    await textGrammarPackage.resourceLoadPromise;

    globalThis.attachToDOM(lumine.workspace.getElement());
    main = (await lumine.packages.activatePackage("autocomplete")).mainModule;
    manager = main.autocompleteManager;
    editor = await lumine.workspace.open();
    editor.element.focus();
  });
  afterEach(async () => {
    other?.destroy();
    editor.destroy();
    await lumine.packages.deactivatePackage("autocomplete");
    other = null;
  });
  it("does not offer completion for an unobserved fragment", () => {
    other = lumine.workspace.buildTextEditor();
    lumine.workspace.getElement().appendChild(other.element);
    assert.equal(lumine.commands.canDispatch(other.element, "autocomplete:activate"), false);
    assert.equal(manager.editor, editor);
  });
  it("activates the watched dispatch editor even after focus moved elsewhere", async () => {
    other = await lumine.workspace.open();
    other.element.focus();
    mock.method(manager, "findSuggestions", () => {});
    await lumine.commands.dispatch(editor.element, "autocomplete:activate");
    assert.equal(manager.editor, editor);
    assert.notEqual(manager.findSuggestions.mock.callCount(), 0);
  });
  it("declines readonly activation and insertion, including a late direct insertion", () => {
    editor.setText("original");
    editor.setReadOnly(true);
    editor.element.classList.add("autocomplete-active");
    for (const name of [
      "autocomplete:activate",
      "autocomplete:confirm",
      "autocomplete:confirm-if-non-default",
    ])
      assert.equal(lumine.commands.canDispatch(editor.element, name), false);
    assert.deepEqual(
      lumine.keymaps.findKeyBindings({ target: editor.element, command: "autocomplete:activate" }),
      [],
    );
    assert.doesNotThrow(() =>
      manager.insertSuggestion({ text: "replacement" }, editor.getCursorBufferPosition()),
    );
    assert.equal(editor.getText(), "original");
    assert.equal(lumine.commands.canDispatch(editor.element, "autocomplete:cancel"), true);
  });
});
