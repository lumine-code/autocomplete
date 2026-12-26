const { describe, beforeEach, afterEach, it, mock } = require("node:test");
const assert = require("node:assert/strict");
beforeEach(require("../../spec/spec-helper").prepare);
describe("autocomplete presentation window", () => {
  let main;
  beforeEach(async () => {
    const textGrammarPackage = await lumine.packages.activatePackage("language-text");
    await textGrammarPackage.resourceLoadPromise;

    globalThis.attachToDOM(lumine.workspace.getElement());
    main = (await lumine.packages.activatePackage("autocomplete")).mainModule;
  });
  afterEach(async () => {
    await lumine.packages.deactivatePackage("autocomplete");
    await lumine.workspace.discardEditorWindows();
  });
  it("renders and schedules rows in the local document and cancels them on transfer", async () => {
    const workspace = lumine.workspace;
    const extra = await workspace.openEditorWindow({ show: true });
    const editor = workspace.buildTextEditor();
    extra.getEditorContainer().getActivePane().activateItem(editor, { activatePane: true });
    editor.setText("a");
    editor.setCursorBufferPosition([0, 1]);
    const manager = main.autocompleteManager;
    manager.updateCurrentEditor(editor, []);
    const list = manager.suggestionList;
    list.changeItems(Array.from({ length: 180 }, (_, index) => ({ text: `answer${index}` })));
    const frame = mock.method(extra.getDocument().defaultView, "requestAnimationFrame");
    list.showAtCursorPosition(editor);
    const view = list.suggestionListElement;
    assert.equal(view.element.ownerDocument, extra.getDocument());
    assert.equal(view.domWindow, extra.getDocument().defaultView);
    await conditionPromise(() => view.ol.children.length > 0);
    view.scroller.scrollTop = view.ol.firstChild.offsetHeight;
    await conditionPromise(() => view.ol.children.length === 180);
    assert.notEqual(frame.mock.callCount(), 0);
    for (const row of view.ol.children) assert.equal(row.ownerDocument, extra.getDocument());
    const cancel = mock.method(manager, "cancelSuggestions");
    await workspace.attachWindow(extra);
    assert.notEqual(cancel.mock.callCount(), 0);
    assert.equal(list.activeEditor, null);
    list.showAtCursorPosition(editor);
    assert.equal(view.element.ownerDocument, workspace.getMainWindow().getDocument());
  });
});
