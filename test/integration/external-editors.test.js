const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { TextEditor } = require("lumine");
const { prepareManager } = require("../../spec/manager-fixture");
const {
  timeoutPromise,
  triggerAutocompletion,
  waitForAutocomplete,
} = require("../../spec/spec-helper");

let editor, editorView, mainModule, autocompleteManager, workspaceElement;
beforeEach(async (t) => {
  workspaceElement = await prepareManager(t);
});

describe("when watching an external text editor for a given set of provider labels", () => {
  let bottomEditor;
  let bottomEditorView;
  let autocompleteDisposable;

  beforeEach(async () => {
    // Activate package.
    const pck = await lumine.packages.activatePackage("autocomplete");
    mainModule = pck.mainModule;

    autocompleteManager = mainModule.autocompleteManager;

    // Create external providers with labels.
    let bottomProvider = {
      labels: ["bottom-label"],
      scopeSelector: "*",
      getSuggestions(_) {
        return [{ text: "bottom" }];
      },
    };
    mainModule.consumeAutocomplete(bottomProvider);

    let centerProvider = {
      labels: ["workspace-center"],
      scopeSelector: "*",
      getSuggestions(_) {
        return [{ text: "center" }];
      },
    };
    mainModule.consumeAutocomplete(centerProvider);

    editor = await lumine.workspace.open("");
    editorView = lumine.views.getView(editor);

    // Create an editor in the bottom panel,
    // requesting autocompletions from a given label.
    bottomEditor = new TextEditor();

    bottomEditor.setGrammar(lumine.grammars.grammarForScopeName("text.plain"));
    bottomEditorView = lumine.views.getView(bottomEditor);
    lumine.workspace.addBottomPanel({ item: bottomEditorView, visible: true });
    autocompleteDisposable = autocompleteManager.watchEditor(bottomEditor, ["bottom-label"]);
  });

  it("provides appropriate autocompletions when each editor is focused.", async () => {
    bottomEditorView.focus();
    triggerAutocompletion(bottomEditor);
    await waitForAutocomplete(bottomEditor);

    assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));

    let items = bottomEditorView.querySelectorAll(".autocomplete li");
    assert.deepEqual(items.length, 1);
    assert.deepEqual(items[0].innerText.trim(), "bottom");

    editorView.focus();
    triggerAutocompletion(editor);
    await waitForAutocomplete(editor);

    assert.ok(!(bottomEditorView.querySelector(".autocomplete") instanceof HTMLElement));

    items = editorView.querySelectorAll(".autocomplete li");
    assert.deepEqual(items.length, 1);
    assert.deepEqual(items[0].innerText.trim(), "center");
  });

  it("stops providing autocompletions when disposed.", async () => {
    autocompleteDisposable.dispose();
    bottomEditorView.focus();
    triggerAutocompletion(bottomEditor);
    await timeoutPromise(100);
    assert.ok(!(bottomEditorView.querySelector(".autocomplete") instanceof HTMLElement));
  });

  it("ignores autocomplete:activate dispatched from an editor it is not watching.", async () => {
    // Regression test: the handler read this.editor without checking the
    // dispatch target, so activating from an unwatched editor (a prompt a
    // package built itself, like git-panel's commit box) raised the overlay
    // in whichever watched editor held focus last.
    editorView.focus();

    const strayEditor = new TextEditor();

    strayEditor.setGrammar(lumine.grammars.grammarForScopeName("text.plain"));
    const strayView = lumine.views.getView(strayEditor);
    lumine.workspace.addBottomPanel({ item: strayView, visible: true });
    strayView.focus();

    lumine.commands.dispatch(strayView, "autocomplete:activate");
    await timeoutPromise(100);

    assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
    assert.ok(!(strayView.querySelector(".autocomplete") instanceof HTMLElement));
    strayEditor.destroy();
  });

  it("shows the suggestion overlay on screen for a mini editor in a panel.", async () => {
    // Regression test: mini editors keep the stylesheet `contain` value
    // (pane editors get an inline `contain: size` from the component). With
    // layout/paint containment on lumine-text-editor, the editor became the
    // containing block for its position-fixed lumine-overlay child and
    // paint-clipped it, so the suggestion list of a panel editor (e.g. the
    // search-panel find field) was confirmed "blind" — active but invisible.
    // The suite attaches the workspace without a height, which collapses it
    // to a zero-height scroller; focusing anything inside then scrolls it,
    // and a scrolled `contain: strict` ancestor drags every "fixed" overlay
    // with it. A real workspace always fills the window, so give it one —
    // the assertions below still catch any re-rooting or containment leak.
    workspaceElement.style.height = "400px";

    const miniEditor = new TextEditor({ mini: true });

    miniEditor.setGrammar(lumine.grammars.grammarForScopeName("text.plain"));
    const miniView = lumine.views.getView(miniEditor);
    const container = document.createElement("div");
    container.appendChild(miniView);
    lumine.workspace.addBottomPanel({ item: container, visible: true });
    autocompleteManager.watchEditor(miniEditor, ["bottom-label"]);

    miniView.focus();
    triggerAutocompletion(miniEditor, false, "b");
    await waitForAutocomplete(miniEditor);

    const contain = getComputedStyle(miniView).contain;
    assert.equal(contain.includes("layout"), false);
    assert.equal(contain.includes("paint"), false);
    assert.equal(contain.includes("content"), false); // content = layout paint

    // The overlay wrapper is position: fixed with viewport coordinates; the
    // editor must not re-root it, so its client rect matches its style.
    const overlay = miniView.querySelector("lumine-overlay");
    assert.ok(overlay instanceof HTMLElement);
    const overlayRect = overlay.getBoundingClientRect();
    assert.ok(overlayRect.height > 0);
    assert.ok(Math.abs(overlayRect.top - parseFloat(overlay.style.top)) < 2);
    assert.ok(Math.abs(overlayRect.left - parseFloat(overlay.style.left)) < 2);
    assert.ok(overlayRect.top >= 0);
    assert.ok(overlayRect.bottom <= window.innerHeight);

    workspaceElement.style.height = "";
  });
});
