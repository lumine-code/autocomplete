const { describe, it, mock, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { openWithProvider } = require("../../spec/manager-fixture");
const { typeText } = require("../../spec/editor-input");
const {
  triggerAutocompletion,
  waitForAutocomplete,
  waitForAutocompleteToDisappear,
} = require("../../spec/spec-helper");

let editor, editorView, mainModule, provider;
beforeEach(async (t) => {
  ({ editor, editorView, mainModule, provider } = await openWithProvider(t));
});

it("calls the provider's onDidInsertSuggestion method when it exists", async () => {
  provider.onDidInsertSuggestion = mock.fn();

  triggerAutocompletion(editor, true, "a");
  await waitForAutocomplete(editor);

  const suggestionListView = editorView.querySelector(".autocomplete autocomplete-suggestion-list");
  lumine.commands.dispatch(suggestionListView, "autocomplete:confirm");

  assert.notEqual(provider.onDidInsertSuggestion.mock.callCount(), 0);

  const {
    editor: insertedEditor,
    triggerPosition,
    suggestion,
  } = provider.onDidInsertSuggestion.mock.calls.at(-1).arguments[0];
  assert.equal(insertedEditor, editor);
  assert.deepEqual(triggerPosition.toArray(), [0, 1]);
  assert.equal(suggestion.text, "ab");
});

it("closes the suggestion list on Save As when autosave is enabled", async () => {
  lumine.config.set("autosave.enabled", true);
  const filePath = path.join(globalThis.createTempDirectory(), "completion.txt");
  await editor.saveAs(filePath);

  typeText(editor, "a");
  await waitForAutocomplete(editor);

  // Keep the backing path stable so a path change cannot dismiss the list.
  await editor.saveAs(filePath);
  assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
});

it("does not show suggestions after a word has been confirmed", async () => {
  assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
  for (let i = 0; i < "red".length; i++) {
    let c = "red"[i];
    typeText(editor, c);
  }
  await waitForAutocomplete(editor);

  assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
  lumine.commands.dispatch(editorView, "autocomplete:confirm");
  assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
});

it("works after closing one of the copied tabs", async () => {
  const copied = await lumine.workspace.copyPaneItem(editor, {
    sourcePane: lumine.workspace.paneForItem(editor),
    splitDirection: "right",
  });
  copied.pane.destroy();
  assert.equal(editor.isDestroyed(), false);
  lumine.workspace.paneForItem(editor).activate();
  editorView.focus();

  editor.insertNewline();
  typeText(editor, "f");

  await waitForAutocomplete(editor);

  assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
});

it("closes the suggestion list when entering an empty string (e.g. carriage return)", async () => {
  assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
  typeText(editor, "a");
  await waitForAutocomplete(editor);

  assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
  typeText(editor, "\r");
  assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
});

it("refocuses the editor after pressing enter", async () => {
  assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
  typeText(editor, "a");
  await waitForAutocomplete(editor);

  assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
  typeText(editor, "\n");
  assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
  assert.ok(editorView.contains(document.activeElement));
});

it("hides the suggestion list when the user keeps typing", async () => {
  provider.getSuggestions = ({ prefix }) =>
    ["acd", "ade"].filter((t) => t.startsWith(prefix)).map((t) => ({ text: t }));

  assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));

  // Trigger an autocompletion
  editor.moveToBottom();
  typeText(editor, "a");
  await waitForAutocomplete(editor);

  assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);

  typeText(editor, "b");
  await waitForAutocompleteToDisappear(editor);
});

it("does not show the suggestion list when pasting", async () => {
  assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
  typeText(editor, "red");
  await waitForAutocompleteToDisappear(editor);
});

it("only shows for the editor that currently has focus", async () => {
  let editor2 = (
    await lumine.workspace.copyPaneItem(lumine.workspace.paneForItem(editor).getActiveItem(), {
      sourcePane: lumine.workspace.paneForItem(editor),
      splitDirection: "right",
    })
  ).pane.getActiveItem();
  let editorView2 = lumine.views.getView(editor2);
  editorView.focus();

  assert.ok(editorView.contains(document.activeElement));
  assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));

  assert.ok(!editorView2.contains(document.activeElement));
  assert.ok(!(editorView2.querySelector(".autocomplete") instanceof HTMLElement));

  typeText(editor, "r");

  assert.ok(editorView.contains(document.activeElement));
  assert.ok(!editorView2.contains(document.activeElement));

  await waitForAutocomplete(editor);

  assert.ok(editorView.contains(document.activeElement));
  assert.ok(!editorView2.contains(document.activeElement));

  assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
  assert.ok(!(editorView2.querySelector(".autocomplete") instanceof HTMLElement));

  lumine.commands.dispatch(editorView, "autocomplete:confirm");

  assert.ok(editorView.contains(document.activeElement));
  assert.ok(!editorView2.contains(document.activeElement));

  assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
  assert.ok(!(editorView2.querySelector(".autocomplete") instanceof HTMLElement));
});

it("does not display empty suggestions", async () => {
  provider.getSuggestions = () => {
    let list = ["ab", "", "abcd", null];
    return list.map((text) => ({ text }));
  };

  assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
  typeText(editor, "a");
  await waitForAutocomplete(editor);

  assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
  assert.equal(editorView.querySelectorAll(".autocomplete li").length, 2);
});

describe("when the fileBlacklist option is set", () => {
  beforeEach(() => {
    lumine.config.set("autocomplete.fileBlacklist", [".*", "*.md"]);
    editor.getBuffer().setPath("blacklisted.md");
  });

  it("does not show suggestions when working with files that match the blacklist", async () => {
    typeText(editor, "a");
    await waitForAutocompleteToDisappear(editor);
  });

  it("caches the blacklist result", async () => {
    mock.method(path, "basename");

    typeText(editor, "a");
    typeText(editor, "b");
    typeText(editor, "c");

    await waitForAutocompleteToDisappear(editor);
    const currentPathCalls = globalThis
      .callArgs(path.basename)
      .filter(([filePath]) => filePath === editor.getPath());
    assert.equal(currentPathCalls.length, 1);
  });

  it("shows suggestions when the path is changed to not match the blacklist", async () => {
    typeText(editor, "a");

    await waitForAutocompleteToDisappear(editor);
    lumine.commands.dispatch(editorView, "autocomplete:cancel");

    editor.getBuffer().setPath("not-blackslisted.txt");
    typeText(editor, "a");
    await waitForAutocomplete(editor);

    assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
    lumine.commands.dispatch(editorView, "autocomplete:cancel");

    editor.getBuffer().setPath("blackslisted.md");
    typeText(editor, "a");
    await waitForAutocompleteToDisappear(editor);
  });
});

describe("when filterSuggestions option is true", () => {
  beforeEach(() => {
    provider = {
      scopeSelector: "*",
      filterSuggestions: true,
      inclusionPriority: 3,
      excludeLowerPriority: true,

      getSuggestions() {
        let list = ["ab", "abc", "abcd", "abcde"];

        return list.map((text) => ({ text }));
      },
    };
    mainModule.consumeAutocomplete(provider);
  });

  it("does not display empty suggestions", async () => {
    provider.getSuggestions = () => {
      let list = ["ab", "", "abcd", null];
      return list.map((text) => ({ text }));
    };

    assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
    typeText(editor, "a");
    await waitForAutocomplete(editor);

    assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
    assert.equal(editorView.querySelectorAll(".autocomplete li").length, 2);
  });
});

describe("when the type option has a space in it", () =>
  it("does not display empty suggestions", async () => {
    provider.getSuggestions = () => [
      { text: "ab", type: "local function" },
      { text: "abc", type: " another ~ function   " },
    ];

    assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
    typeText(editor, "a");
    await waitForAutocomplete(editor);

    assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
    let items = editorView.querySelectorAll(".autocomplete li");
    assert.equal(items.length, 2);
    assert.equal(items[0].querySelector(".icon").className, "icon local function");
    assert.equal(items[1].querySelector(".icon").className, "icon another ~ function");
  }));

it("keeps suggestions and icon types with mixed HTML class separators", async () => {
  provider.getSuggestions = () => [
    { text: "ab", className: "  custom\tlocal\ncustom  ", type: "remote\noperation" },
    { text: "abc", className: "one\u00a0token", type: "\tvariant\fmethod" },
  ];
  typeText(editor, "a");
  await waitForAutocomplete(editor);
  const items = editorView.querySelectorAll(".autocomplete li");
  assert.equal(items.length, 2);
  assert.ok(items[0].matches(".selected.custom.local"));
  assert.ok(items[0].querySelector(".icon.remote.operation"));
  assert.ok(items[1].classList.contains("one\u00a0token"));
  assert.ok(items[1].querySelector(".icon.variant.method"));
});

describe("when the className option has a space in it", () =>
  it("does not display empty suggestions", async () => {
    provider.getSuggestions = () => [
      { text: "ab", className: "local function" },
      { text: "abc", className: " another  ~ function   " },
    ];

    assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
    typeText(editor, "a");
    await waitForAutocomplete(editor);

    assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
    let items = editorView.querySelectorAll(".autocomplete li");
    assert.equal(items[0].className, "selected local function");
    assert.equal(items[1].className, "another ~ function");
  }));
