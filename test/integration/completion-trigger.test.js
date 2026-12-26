const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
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

describe("when multiple cursors are defined", () => {
  it("closes completion when a secondary cursor moves", async () => {
    editor.setText("abcdef");
    editor.setSelectedBufferRanges([
      [
        [0, 0],
        [0, 0],
      ],
      [
        [0, 2],
        [0, 2],
      ],
      [
        [0, 4],
        [0, 4],
      ],
    ]);
    lumine.commands.dispatch(editorView, "autocomplete:activate");
    await waitForAutocomplete(editor);

    const primaryPosition = editor.getLastCursor().getBufferPosition();
    editor.getCursors()[0].setBufferPosition([0, 1]);

    assert.deepEqual(editor.getLastCursor().getBufferPosition(), primaryPosition);
    await waitForAutocompleteToDisappear(editor);
  });

  it("autocompletes word when there is only a prefix", async () => {
    provider.getSuggestions = () => [{ text: "shift" }];

    editor.getBuffer().insert([0, 0], "s:extra:s");
    editor.setSelectedBufferRanges([
      [
        [0, 1],
        [0, 1],
      ],
      [
        [0, 9],
        [0, 9],
      ],
    ]);
    triggerAutocompletion(editor, false, "h");

    await waitForAutocomplete(editor);

    assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);

    lumine.commands.dispatch(editorView, "autocomplete:confirm");

    assert.equal(editor.lineTextForBufferRow(0), "shift:extra:shift");
    assert.deepEqual(editor.getCursorBufferPosition().toArray(), [0, 17]);
    assert.deepEqual(editor.getLastSelection().getBufferRange().serialize(), [
      [0, 17],
      [0, 17],
    ]);

    assert.equal(editor.getSelections().length, 2);
  });

  it("cancels the autocomplete when text differs between cursors", async () => {
    provider.getSuggestions = () => [];

    editor.getBuffer().insert([0, 0], "s:extra:a");
    editor.setCursorBufferPosition([0, 1]);
    editor.addCursorAtBufferPosition([0, 9]);
    triggerAutocompletion(editor, false, "h");

    editorView = lumine.views.getView(editor);
    lumine.commands.dispatch(editorView, "autocomplete:confirm");

    assert.equal(editor.lineTextForBufferRow(0), "sh:extra:ah");
    assert.equal(editor.getSelections().length, 2);
    assert.deepEqual(editor.getSelections()[0].getBufferRange().serialize(), [
      [0, 2],
      [0, 2],
    ]);
    assert.deepEqual(editor.getSelections()[1].getBufferRange().serialize(), [
      [0, 11],
      [0, 11],
    ]);

    await waitForAutocompleteToDisappear(editor);
  });
});

describe("suppression for editorView classes", () => {
  beforeEach(() => {
    lumine.config.set("autocomplete.suppressActivationForEditorClasses", [
      "vim-mode.command-mode",
      "vim-mode . visual-mode",
      " vim-mode.operator-pending-mode ",
      " ",
    ]);
  });

  it("shows suggestions for an unsuppressed vim insert mode", async () => {
    editorView.classList.add("vim-mode");
    editorView.classList.add("insert-mode");

    assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
    triggerAutocompletion(editor);
    await waitForAutocomplete(editor);

    assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
  });

  it("suppresses suggestions in vim command mode", async () => {
    editorView.classList.add("vim-mode");
    editorView.classList.add("command-mode");

    assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
    triggerAutocompletion(editor);
    await waitForAutocompleteToDisappear(editor);
  });

  it("suppresses suggestions in vim operator-pending mode", async () => {
    editorView.classList.add("vim-mode");
    editorView.classList.add("operator-pending-mode");

    assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
    triggerAutocompletion(editor);
    await waitForAutocompleteToDisappear(editor);
  });

  it("suppresses suggestions in vim visual mode", async () => {
    editorView.classList.add("vim-mode");
    editorView.classList.add("visual-mode");

    assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
    triggerAutocompletion(editor);
    await waitForAutocompleteToDisappear(editor);
  });

  it("shows suggestions for an unlisted vim mode", async () => {
    editorView.classList.add("vim-mode");
    editorView.classList.add("some-unforeseen-mode");

    assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
    triggerAutocompletion(editor);
    await waitForAutocomplete(editor);

    assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
  });

  it("does not match a compound suppression rule without its parent class", async () => {
    editorView.classList.add("command-mode");

    assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
    triggerAutocompletion(editor);
    await waitForAutocomplete(editor);

    assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
  });
});

describe("prefix passed to getSuggestions", () => {
  let prefix = null;
  let suggestionsPromise;

  beforeEach(() => {
    let resolveSuggestionsPromise;
    suggestionsPromise = new Promise((resolve) => {
      resolveSuggestionsPromise = resolve;
    });

    editor.setText("var something = abc");
    editor.setCursorBufferPosition([0, 10000]);
    provider.getSuggestions = (options) => {
      prefix = options.prefix;
      resolveSuggestionsPromise();
      return [];
    };
  });

  it("calls with word prefix", async () => {
    typeText(editor, "d");
    await suggestionsPromise;

    assert.equal(prefix, "abcd");
  });

  it("calls with word prefix after punctuation", async () => {
    typeText(editor, "d.okyea");
    typeText(editor, "h");
    await suggestionsPromise;

    assert.equal(prefix, "okyeah");
  });

  it("calls with word prefix containing a dash", async () => {
    typeText(editor, "-okyea");
    typeText(editor, "h");
    await suggestionsPromise;

    assert.equal(prefix, "okyeah");
  });

  it("calls with word prefix containing a number", async () => {
    typeText(editor, "4ok");
    typeText(editor, "5");
    await suggestionsPromise;

    assert.equal(prefix, "abc4ok5");
  });

  it("calls with space character", async () => {
    typeText(editor, " ");
    await suggestionsPromise;

    assert.equal(prefix, "");
  });

  it("calls with non-word prefix", async () => {
    typeText(editor, ":");
    typeText(editor, ":");
    await suggestionsPromise;

    assert.equal(prefix, "");
  });

  it("calls with non-word bracket", async () => {
    typeText(editor, "[");
    await suggestionsPromise;

    assert.equal(prefix, "");
  });

  it("calls with dot prefix", async () => {
    typeText(editor, ".");
    await suggestionsPromise;

    assert.equal(prefix, "");
  });

  it("calls with an empty prefix after a quoted assignment", async () => {
    typeText(editor, '=""');
    typeText(editor, " ");
    await suggestionsPromise;

    assert.equal(prefix, "");
  });

  it("calls with an empty prefix after a question mark", async () => {
    typeText(editor, "?");
    typeText(editor, " ");
    await suggestionsPromise;

    assert.equal(prefix, "");
  });

  describe("providers using the 4.0 API", () => {
    it("accounts for word characters of the current language", async () => {
      let prefix = null;
      const provider = {
        scopeSelector: "*",
        inclusionPriority: 2,
        excludeLowerPriority: true,
        getSuggestions({ prefix: p }) {
          prefix = p;
        },
      };

      mainModule.consumeAutocomplete(provider, 4);

      lumine.config.set("editor.nonWordCharacters", "-");
      typeText(editor, " $foo-$ba");
      typeText(editor, "r");
      await suggestionsPromise;

      assert.equal(prefix, "$bar");
    });

    it("is an empty string when the cursor does not follow a word character", async () => {
      let prefix = null;
      const provider = {
        scopeSelector: "*",
        inclusionPriority: 2,
        excludeLowerPriority: true,
        getSuggestions({ prefix: p }) {
          prefix = p;
        },
      };

      mainModule.consumeAutocomplete(provider, 4);
      typeText(editor, " foo");
      typeText(editor, ".");
      await suggestionsPromise;

      assert.equal(prefix, "");
    });
  });
});

describe("when the character entered is not at the cursor position", () => {
  it("does not show the suggestion list", async () => {
    editor.setText("some text ok");
    editor.setCursorBufferPosition([0, 7]);

    let buffer = editor.getBuffer();
    buffer.setTextInRange(
      [
        [0, 0],
        [0, 0],
      ],
      "s",
    );
    await waitForAutocompleteToDisappear(editor);
  });

  it("discards the prior suggestions on a programmatic edit away from the cursor", async () => {
    editor.setText("0\n" + "1\n");
    editor.setCursorBufferPosition([2, 0]);
    typeText(editor, "2");
    await waitForAutocomplete(editor);

    assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
    editor.setTextInBufferRange(
      [
        [0, 0],
        [0, 0],
      ],
      "*",
    );
    await waitForAutocompleteToDisappear(editor);
    editor.setTextInBufferRange(
      [
        [0, 0],
        [0, 0],
      ],
      "\n",
    );
    assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
  });
});
