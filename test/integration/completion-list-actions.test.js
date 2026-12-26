const { describe, it, mock, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { openWithProvider } = require("../../spec/manager-fixture");
const { typeText, deleteText } = require("../../spec/editor-input");
const {
  conditionPromise,
  timeoutPromise,
  triggerAutocompletion,
  waitForAutocomplete,
} = require("../../spec/spec-helper");

let editor, editorView, provider;
beforeEach(async (t) => {
  ({ editor, editorView, provider } = await openWithProvider(t));
});

describe("select-previous event", () => {
  it("selects the previous item in the list", async () => {
    provider.getSuggestions = () => [{ text: "ab" }, { text: "abc" }, { text: "abcd" }];

    triggerAutocompletion(editor, false, "a");
    await waitForAutocomplete(editor);
    let items = editorView.querySelectorAll(".autocomplete li");
    assert.ok(items[0].classList.contains("selected"));
    assert.ok(!items[1].classList.contains("selected"));
    assert.ok(!items[2].classList.contains("selected"));

    // Select previous item
    lumine.commands.dispatch(editorView, "core:move-up");

    items = editorView.querySelectorAll(".autocomplete li");
    assert.ok(!items[0].classList.contains("selected"));
    assert.ok(!items[1].classList.contains("selected"));
    assert.ok(items[2].classList.contains("selected"));
  });

  it("closes the autocomplete when up arrow pressed when only one item displayed", async () => {
    provider.getSuggestions = ({ prefix }) =>
      [{ text: "quicksort" }, { text: "quack" }].filter((val) => val.text.startsWith(prefix));

    typeText(editor, "q");
    typeText(editor, "u");
    await waitForAutocomplete(editor);

    // two items displayed, should not close
    lumine.commands.dispatch(editorView, "core:move-up");
    await timeoutPromise(1);

    let autocomplete = editorView.querySelector(".autocomplete");
    assert.ok(autocomplete instanceof HTMLElement);

    typeText(editor, "a");
    await waitForAutocomplete(editor);

    autocomplete = editorView.querySelector(".autocomplete");
    assert.ok(autocomplete instanceof HTMLElement);

    // one item displayed, should close
    lumine.commands.dispatch(editorView, "core:move-up");
    await timeoutPromise(1);

    autocomplete = editorView.querySelector(".autocomplete");
    assert.ok(!(autocomplete instanceof HTMLElement));
  });

  it("does not close the autocomplete when up arrow pressed with multiple items displayed but triggered on one item", async () => {
    provider.getSuggestions = ({ prefix }) =>
      [{ text: "quicksort" }, { text: "quack" }].filter((val) => val.text.startsWith(prefix));

    typeText(editor, "q");
    typeText(editor, "u");
    typeText(editor, "a");
    await waitForAutocomplete(editor);

    deleteText(editor);
    await waitForAutocomplete(editor);

    let autocomplete = editorView.querySelector(".autocomplete");
    assert.ok(autocomplete instanceof HTMLElement);

    lumine.commands.dispatch(editorView, "core:move-up");

    autocomplete = editorView.querySelector(".autocomplete");
    assert.ok(autocomplete instanceof HTMLElement);
  });
});

describe("select-next event", () => {
  it("selects the next item in the list", async () => {
    triggerAutocompletion(editor, false, "a");
    await waitForAutocomplete(editor);

    let items = editorView.querySelectorAll(".autocomplete li");
    assert.ok(items[0].classList.contains("selected"));
    assert.ok(!items[1].classList.contains("selected"));
    assert.ok(!items[2].classList.contains("selected"));

    // Select next item
    lumine.commands.dispatch(editorView, "core:move-down");

    items = editorView.querySelectorAll(".autocomplete li");
    assert.ok(!items[0].classList.contains("selected"));
    assert.ok(items[1].classList.contains("selected"));
    assert.ok(!items[2].classList.contains("selected"));
  });

  it("wraps to the first item when triggered at the end of the list", async () => {
    provider.getSuggestions = () => [{ text: "ab" }, { text: "abc" }, { text: "abcd" }];

    triggerAutocompletion(editor, false, "a");
    await waitForAutocomplete(editor);

    let items = editorView.querySelectorAll(".autocomplete li");
    assert.ok(items[0].classList.contains("selected"));
    assert.ok(!items[1].classList.contains("selected"));
    assert.ok(!items[2].classList.contains("selected"));

    let suggestionListView = editorView.querySelector(".autocomplete autocomplete-suggestion-list");
    items = editorView.querySelectorAll(".autocomplete li");

    lumine.commands.dispatch(suggestionListView, "core:move-down");
    assert.ok(items[1].classList.contains("selected"));

    lumine.commands.dispatch(suggestionListView, "core:move-down");
    assert.ok(items[2].classList.contains("selected"));

    lumine.commands.dispatch(suggestionListView, "core:move-down");
    assert.ok(items[0].classList.contains("selected"));
  });
});
describe("when clicking in the suggestion list", () => {
  beforeEach(() => {
    provider.getSuggestions = () => {
      let list = ["ab", "abc", "abcd", "abcde"];
      return list.map((text) => ({ text, description: `${text} yeah ok` }));
    };
  });

  it("will select the item and confirm the selection", async () => {
    triggerAutocompletion(editor, true, "a");
    await waitForAutocomplete(editor);

    // Get the second item
    let item = editorView.querySelectorAll(".autocomplete li")[1];

    // Click the item, expect list to be hidden and text to be added
    let mouse = document.createEvent("MouseEvents");
    mouse.initMouseEvent("mousedown", true, true, window);
    item.dispatchEvent(mouse);
    mouse = document.createEvent("MouseEvents");
    mouse.initMouseEvent("mouseup", true, true, window);
    item.dispatchEvent(mouse);

    assert.ok(!(editorView.querySelector(".autocomplete") instanceof HTMLElement));
    assert.deepEqual(editor.getBuffer().getLastLine(), item.textContent.trim());
  });

  it("will not close the list when the description is clicked", async () => {
    triggerAutocompletion(editor, true, "a");
    await waitForAutocomplete(editor);

    let description = editorView.querySelector(".autocomplete .suggestion-description-content");

    // Click the description, expect list to still show
    let mouse = document.createEvent("MouseEvents");
    mouse.initMouseEvent("mousedown", true, true, window);
    description.dispatchEvent(mouse);
    mouse = document.createEvent("MouseEvents");
    mouse.initMouseEvent("mouseup", true, true, window);
    description.dispatchEvent(mouse);

    assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
  });
});

describe("Keybind to navigate to descriptionMoreLink", () => {
  it("triggers openExternal on keybind if there is a description", async () => {
    provider.getSuggestions = () => [
      {
        text: "ab",
        description: "it is ab",
        descriptionMoreURL: "https://example.com/docs",
      },
    ];
    mock.method(lumine.shell, "openExternal", async () => {});

    triggerAutocompletion(editor, true, "a");
    await waitForAutocomplete(editor);

    assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
    lumine.commands.dispatch(editorView, "autocomplete:navigate-to-description-more-link");
    assert.notEqual(lumine.shell.openExternal.mock.callCount(), 0);
  });

  it("reports a failure to open completion documentation", async () => {
    provider.getSuggestions = () => [
      {
        text: "ab",
        description: "it is ab",
        descriptionMoreURL: "https://example.com/docs",
      },
    ];
    const error = new Error("no browser");
    const openExternalResult = error;
    mock.method(lumine.shell, "openExternal", async () => {
      throw openExternalResult;
    });
    mock.method(lumine.notifications, "addWarning", () => {});

    triggerAutocompletion(editor, true, "a");
    await waitForAutocomplete(editor);
    lumine.commands.dispatch(editorView, "autocomplete:navigate-to-description-more-link");
    await conditionPromise(() => lumine.notifications.addWarning.mock.callCount() > 0);

    globalThis.assertCalledWith(
      lumine.notifications.addWarning,
      "Unable to open the completion documentation.",
      { detail: error.message, dismissable: true },
    );
  });

  it("does not trigger openExternal on keybind if there is not a description", async () => {
    provider.getSuggestions = () => [{ text: "ab" }];
    mock.method(lumine.shell, "openExternal", () => {});

    triggerAutocompletion(editor, true, "a");
    await waitForAutocomplete(editor);

    assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
    lumine.commands.dispatch(editorView, "autocomplete:navigate-to-description-more-link");
    assert.equal(lumine.shell.openExternal.mock.callCount(), 0);
  });
});
