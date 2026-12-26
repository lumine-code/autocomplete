const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { openWithProvider } = require("../../spec/manager-fixture");
const { typeText, deleteText } = require("../../spec/editor-input");
const {
  triggerAutocompletion,
  waitForAutocomplete,
  waitForAutocompleteToDisappear,
} = require("../../spec/spec-helper");

let editor, editorView, provider;
beforeEach(async (t) => {
  ({ editor, editorView, provider } = await openWithProvider(t));
});

function pixelLeftForBufferPosition(position) {
  const gutter = editorView.querySelector(".gutter");
  const { left } = editorView.pixelPositionForBufferPosition(position);
  const offset =
    editorView.offsetLeft +
    gutter.offsetWidth +
    Math.round(editorView.getBoundingClientRect().left);
  return Math.round(left + offset) + "px";
}
describe("when autocomplete.suggestionListFollows is 'Cursor'", () => {
  beforeEach(() => {
    lumine.config.set("autocomplete.suggestionListFollows", "Cursor");
  });

  it("places the suggestion list at the cursor", async () => {
    provider.getSuggestions = () => [
      { text: "ab", leftLabel: "void" },
      { text: "abc", leftLabel: "void" },
    ];

    typeText(editor, "omghey ab");
    triggerAutocompletion(editor, false, "c");
    await waitForAutocomplete(editor);

    let overlayElement = editorView.querySelector(".autocomplete");
    assert.ok(overlayElement instanceof HTMLElement);
    assert.equal(overlayElement.style.left, pixelLeftForBufferPosition([0, 10]));

    let suggestionList = editorView.querySelector(".autocomplete autocomplete-suggestion-list");
    assert.ok(!suggestionList.style["margin-left"]);
  });

  it("closes the suggestion list if the user keeps typing", async () => {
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

  it("keeps the suggestion list visible if the user keeps typing", async () => {
    provider.getSuggestions = ({ prefix }) =>
      ["acd", "ade"].filter((t) => t.startsWith(prefix)).map((t) => ({ text: t }));

    assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));

    // Trigger an autocompletion
    editor.moveToBottom();
    typeText(editor, "a");
    await waitForAutocomplete(editor);

    typeText(editor, "c");
    await waitForAutocomplete(editor);
  });
});

describe("when autocomplete.suggestionListFollows is 'Word'", () => {
  beforeEach(() => {
    lumine.config.set("autocomplete.suggestionListFollows", "Word");
  });

  it("opens to the correct position, and correctly closes on cancel", async () => {
    typeText(editor, "xxxxxxxxxxx ab");
    triggerAutocompletion(editor, false, "c");
    await waitForAutocomplete(editor);

    let overlayElement = editorView.querySelector(".autocomplete");
    assert.ok(overlayElement instanceof HTMLElement);
    assert.ok(
      ((actual, expected) =>
        actual.indexOf("px") >= 1 &&
        expected.indexOf("px") >= 1 &&
        Math.abs(parseFloat(actual) - parseFloat(expected)) <= 1)(
        overlayElement.style.left,
        pixelLeftForBufferPosition([0, 12]),
      ),
    );
  });

  it("displays the suggestion list taking into account the passed back replacementPrefix", async () => {
    provider.getSuggestions = () => [
      { text: "::before", replacementPrefix: "::", leftLabel: "void" },
    ];

    typeText(editor, "xxxxxxxxxxx ab:");
    triggerAutocompletion(editor, false, ":");
    await waitForAutocomplete(editor);

    let overlayElement = editorView.querySelector(".autocomplete");
    assert.ok(overlayElement instanceof HTMLElement);
    assert.equal(overlayElement.style.left, pixelLeftForBufferPosition([0, 14]));
  });

  it("displays the suggestion list with a negative margin to align the prefix with the word-container", async () => {
    provider.getSuggestions = () => [
      { text: "ab", leftLabel: "void" },
      { text: "abc", leftLabel: "void" },
    ];

    typeText(editor, "omghey ab");
    triggerAutocompletion(editor, false, "c");
    await waitForAutocomplete(editor);

    let suggestionList = editorView.querySelector(".autocomplete autocomplete-suggestion-list");
    let wordContainer = editorView.querySelector(
      ".autocomplete autocomplete-suggestion-list .word-container",
    );
    let marginLeft = parseInt(suggestionList.style["margin-left"]);
    assert.ok(Math.abs(wordContainer.offsetLeft + marginLeft) < 2);
  });

  it("keeps the suggestion list planted at the beginning of the prefix when typing", async () => {
    let overlayElement;
    // Lots of x's to keep the margin offset away from the left of the window
    // See https://github.com/atom/autocomplete-plus/issues/399
    typeText(editor, "xxxxxxxxxx xx");
    typeText(editor, " ");
    await waitForAutocomplete(editor);

    overlayElement = editorView.querySelector(".autocomplete");
    assert.equal(overlayElement.style.left, pixelLeftForBufferPosition([0, 14]));
    typeText(editor, "a");
    await waitForAutocomplete(editor);

    assert.equal(overlayElement.style.left, pixelLeftForBufferPosition([0, 14]));

    typeText(editor, "b");
    await waitForAutocomplete(editor);

    assert.equal(overlayElement.style.left, pixelLeftForBufferPosition([0, 14]));

    deleteText(editor);
    deleteText(editor);
    await waitForAutocompleteToDisappear(editor);

    deleteText(editor);
    assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));

    typeText(editor, " ");
    typeText(editor, "a");
    typeText(editor, "b");
    typeText(editor, "c");
    await waitForAutocomplete(editor);

    overlayElement = editorView.querySelector(".autocomplete");
    assert.equal(overlayElement.style.left, pixelLeftForBufferPosition([0, 14]));
  });

  it("when broken by a non-word character, the suggestion list is positioned at the beginning of the new word", async () => {
    let overlayElement;
    typeText(editor, "xxxxxxxxxxx");
    typeText(editor, " abc");
    typeText(editor, "d");
    await waitForAutocomplete(editor);

    overlayElement = editorView.querySelector(".autocomplete");

    // TODO: See comment above.

    typeText(editor, " ");
    typeText(editor, "a");
    typeText(editor, "b");
    await waitForAutocomplete(editor);

    assert.equal(overlayElement.style.left, pixelLeftForBufferPosition([0, 17]));

    deleteText(editor);
    deleteText(editor);
    deleteText(editor);
    await waitForAutocompleteToDisappear(editor);
  });
});
