const { describe, beforeEach, mock, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
beforeEach(require("../../spec/spec-helper").prepare);
describe("Additional completion edit targets", () => {
  let editor, main, manager, lease;

  beforeEach(async () => {
    const textGrammarPackage = await lumine.packages.activatePackage("language-text");
    await textGrammarPackage.resourceLoadPromise;
    for (const method of ["openExternal", "openPath", "showItemInFolder", "openApplication"])
      mock.method(
        lumine.shell,
        method,
        (
          (value) => () =>
            value
        )(Promise.resolve()),
      );
    const openWindowResult = Promise.resolve();
    mock.method(lumine.application, "openWindow", () => openWindowResult);
    lumine.config.set("autocomplete.enableBuiltinProvider", false);
    lumine.config.set("autocomplete.enableAutoActivation", false);
    lumine.config.set("autocomplete.enableAutoConfirmSingleSuggestion", false);
    globalThis.attachToDOM(lumine.workspace.getElement());
    main = (await lumine.packages.activatePackage("autocomplete")).mainModule;
    manager = main.autocompleteManager;
    editor = await lumine.workspace.open();
    editor.getElement().focus();
  });

  afterEach(() => {
    lease?.dispose();
    editor?.destroy();
    for (const setting of [
      "enableBuiltinProvider",
      "enableAutoActivation",
      "enableAutoConfirmSingleSuggestion",
    ])
      lumine.config.unset(`autocomplete.${setting}`);
    lease = editor = main = manager = null;
  });

  async function show(suggestion) {
    lease = lumine.packages.serviceHub.provide("autocomplete.provider", "1.0.0", {
      scopeSelector: "*",
      getSuggestions: () => [suggestion],
    });
    lumine.commands.dispatch(editor.getElement(), "autocomplete:activate");
    await waitForFrames(() => manager.suggestionList.items?.length === 1);
    return manager.suggestionList.items[0];
  }

  async function complete(suggestion) {
    return manager.confirm(await show(suggestion));
  }

  it("applies an import once while replacing the main prefix at both cursors", async () => {
    editor.setText("a a");
    editor.setCursorBufferPosition([0, 1]);
    editor.addCursorAtBufferPosition([0, 3]);
    await complete({
      text: "alpha",
      textEdit: {
        range: [
          [0, 2],
          [0, 3],
        ],
        newText: "alpha",
      },
      additionalTextEdits: [
        {
          range: [
            [0, 0],
            [0, 0],
          ],
          newText: "imported\n",
        },
      ],
    });
    assert.equal(editor.getText(), "imported\nalpha alpha");
    editor.undo();
    assert.equal(editor.getText(), "a a");
  });

  it("preserves a different word at another cursor when applying an explicit edit", async () => {
    editor.setText("xy co");
    editor.setCursorBufferPosition([0, 2]);
    editor.addCursorAtBufferPosition([0, 5]);
    await complete({
      text: "console",
      textEdit: {
        range: [
          [0, 3],
          [0, 5],
        ],
        newText: "console",
      },
    });
    assert.equal(editor.getText(), "xy console");
  });

  it("rejects a visible explicit edit after a different view has changed its coordinates", async () => {
    editor.setText("header\nco");
    editor.setCursorBufferPosition([1, 2]);
    const choice = await show({
      text: "console",
      textEdit: {
        range: [
          [1, 0],
          [1, 2],
        ],
        newText: "console",
      },
    });
    editor.getBuffer().insert([0, 0], "before\n");
    assert.equal(await manager.confirm(choice), false);
    assert.equal(editor.getText(), "before\nheader\nco");
  });

  it("uses buffer coordinates to replace a prefix containing a tab", async () => {
    editor.setText("Xa\tb");
    editor.setCursorBufferPosition([0, 4]);
    await complete({ text: "done", replacementPrefix: "a\tb" });
    assert.equal(editor.getText(), "Xdone");
  });

  it("validates overlapping edits before inserting anything", async () => {
    editor.setText("header\nco");
    editor.setCursorBufferPosition([1, 2]);
    const choice = await show({
      text: "console",
      textEdit: {
        range: [
          [1, 0],
          [1, 2],
        ],
        newText: "console",
      },
      additionalTextEdits: [
        {
          range: [
            [0, 0],
            [0, 0],
          ],
          newText: "imported\n",
        },
        {
          range: [
            [1, 1],
            [1, 2],
          ],
          newText: "overlap",
        },
      ],
    });
    assert.throws(() => manager.confirm(choice), RangeError);
    assert.equal(editor.getText(), "header\nco");
  });

  it("sorts mixed range and oldRange additional edits in original buffer coordinates", async () => {
    editor.setText("header\na");
    editor.setCursorBufferPosition([1, 1]);
    await complete({
      text: "alpha",
      textEdit: {
        oldRange: [
          [1, 0],
          [1, 1],
        ],
        newText: "alpha",
      },
      additionalTextEdits: [
        {
          range: [
            [0, 6],
            [0, 6],
          ],
          newText: ";",
        },
        {
          oldRange: [
            [0, 0],
            [0, 6],
          ],
          newText: "imported",
        },
      ],
    });
    assert.equal(editor.getText(), "imported;\nalpha");
    editor.undo();
    assert.equal(editor.getText(), "header\na");
  });

  it("preserves an adjacent insertion when another additional edit replaces its preceding text", async () => {
    editor.setText("header\na");
    editor.setCursorBufferPosition([1, 1]);
    await complete({
      text: "alpha",
      textEdit: {
        range: [
          [1, 0],
          [1, 1],
        ],
        newText: "alpha",
      },
      additionalTextEdits: [
        {
          range: [
            [0, 6],
            [0, 6],
          ],
          newText: ";",
        },
        {
          range: [
            [0, 0],
            [0, 6],
          ],
          newText: "imported",
        },
      ],
    });
    assert.equal(editor.getText(), "imported;\nalpha");
    editor.undo();
    assert.equal(editor.getText(), "header\na");
  });
});
