const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { openWithProvider } = require("../../spec/manager-fixture");
const { typeText } = require("../../spec/editor-input");
const {
  triggerAutocompletion,
  waitForAutocomplete,
  waitForDeferredSuggestions,
} = require("../../spec/spec-helper");

let editor, editorView, provider;
beforeEach(async (t) => {
  ({ editor, editorView, provider } = await openWithProvider(t));
});

describe("when number of suggestions > maxVisibleSuggestions", () => {
  beforeEach(() => {
    lumine.config.set("autocomplete.maxVisibleSuggestions", 2);
  });

  describe("when a suggestion description is not specified", () => {
    beforeEach(async () => {
      triggerAutocompletion(editor, true, "a");
      await waitForAutocomplete(editor);
      await waitForDeferredSuggestions(editorView, 4);
    });

    it("scrolls the list always showing the selected item", () => {
      assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
      let itemHeight = parseInt(
        getComputedStyle(editorView.querySelector(".autocomplete li")).height,
      );

      let suggestionList = editorView.querySelector(".autocomplete autocomplete-suggestion-list");
      let scroller = suggestionList.querySelector(".suggestion-list-scroller");

      assert.equal(scroller.scrollTop, 0);
      lumine.commands.dispatch(suggestionList, "core:move-down");
      assert.ok(editorView.querySelectorAll(".autocomplete li")[1].classList.contains("selected"));
      assert.equal(scroller.scrollTop, 0);

      lumine.commands.dispatch(suggestionList, "core:move-down");
      assert.ok(editorView.querySelectorAll(".autocomplete li")[2].classList.contains("selected"));
      assert.equal(scroller.scrollTop, itemHeight);

      lumine.commands.dispatch(suggestionList, "core:move-down");
      assert.ok(editorView.querySelectorAll(".autocomplete li")[3].classList.contains("selected"));
      assert.equal(scroller.scrollTop, itemHeight * 2);

      lumine.commands.dispatch(suggestionList, "core:move-down");
      assert.ok(editorView.querySelectorAll(".autocomplete li")[0].classList.contains("selected"));
      assert.equal(scroller.scrollTop, 0);

      lumine.commands.dispatch(suggestionList, "core:move-up");
      assert.ok(editorView.querySelectorAll(".autocomplete li")[3].classList.contains("selected"));
      assert.equal(scroller.scrollTop, itemHeight * 2);

      lumine.commands.dispatch(suggestionList, "core:move-up");
      assert.ok(editorView.querySelectorAll(".autocomplete li")[2].classList.contains("selected"));
      assert.equal(scroller.scrollTop, itemHeight * 2);

      lumine.commands.dispatch(suggestionList, "core:move-up");
      assert.ok(editorView.querySelectorAll(".autocomplete li")[1].classList.contains("selected"));
      assert.equal(scroller.scrollTop, itemHeight);

      lumine.commands.dispatch(suggestionList, "core:move-up");
      assert.ok(editorView.querySelectorAll(".autocomplete li")[0].classList.contains("selected"));
      assert.equal(scroller.scrollTop, 0);
    });

    it("pages up and down when core:page-up and core:page-down are used", () => {
      let itemHeight = parseInt(
        getComputedStyle(editorView.querySelector(".autocomplete li")).height,
      );
      let suggestionList = editorView.querySelector(".autocomplete autocomplete-suggestion-list");
      let scroller = suggestionList.querySelector(".suggestion-list-scroller");
      assert.equal(scroller.scrollTop, 0);

      lumine.commands.dispatch(suggestionList, "core:page-down");
      assert.ok(editorView.querySelectorAll(".autocomplete li")[2].classList.contains("selected"));

      lumine.commands.dispatch(suggestionList, "core:page-down");
      assert.ok(editorView.querySelectorAll(".autocomplete li")[3].classList.contains("selected"));

      lumine.commands.dispatch(suggestionList, "core:page-down");
      assert.ok(editorView.querySelectorAll(".autocomplete li")[3].classList.contains("selected"));
      assert.equal(scroller.scrollTop, itemHeight * 2);

      lumine.commands.dispatch(suggestionList, "core:page-up");
      assert.ok(editorView.querySelectorAll(".autocomplete li")[1].classList.contains("selected"));

      lumine.commands.dispatch(suggestionList, "core:page-up");
      assert.ok(editorView.querySelectorAll(".autocomplete li")[0].classList.contains("selected"));

      lumine.commands.dispatch(suggestionList, "core:page-up");
      assert.ok(editorView.querySelectorAll(".autocomplete li")[0].classList.contains("selected"));
      assert.equal(scroller.scrollTop, 0);
    });

    it("moves to the top and bottom when core:move-to-top and core:move-to-bottom are used", () => {
      let itemHeight = parseInt(
        getComputedStyle(editorView.querySelector(".autocomplete li")).height,
      );
      let suggestionList = editorView.querySelector(".autocomplete autocomplete-suggestion-list");
      let scroller = suggestionList.querySelector(".suggestion-list-scroller");
      assert.equal(scroller.scrollTop, 0);

      lumine.commands.dispatch(suggestionList, "core:move-to-bottom");
      assert.ok(editorView.querySelectorAll(".autocomplete li")[3].classList.contains("selected"));
      assert.equal(scroller.scrollTop, itemHeight * 2);

      lumine.commands.dispatch(suggestionList, "core:move-to-bottom");
      assert.ok(editorView.querySelectorAll(".autocomplete li")[3].classList.contains("selected"));
      assert.equal(scroller.scrollTop, itemHeight * 2);

      lumine.commands.dispatch(suggestionList, "core:move-to-top");
      assert.ok(editorView.querySelectorAll(".autocomplete li")[0].classList.contains("selected"));
      assert.equal(scroller.scrollTop, 0);

      lumine.commands.dispatch(suggestionList, "core:move-to-top");
      assert.ok(editorView.querySelectorAll(".autocomplete li")[0].classList.contains("selected"));
      assert.equal(scroller.scrollTop, 0);
    });

    it("only shows the maxVisibleSuggestions in the suggestion popup", () => {
      assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
      let itemHeight = parseInt(
        getComputedStyle(editorView.querySelector(".autocomplete li")).height,
      );
      assert.equal(editorView.querySelectorAll(".autocomplete li").length, 4);

      let suggestionList = editorView.querySelector(".autocomplete autocomplete-suggestion-list");
      assert.equal(suggestionList.offsetHeight, 2 * itemHeight);
      assert.equal(
        suggestionList.querySelector(".suggestion-list-scroller").style["max-height"],
        `${2 * itemHeight}px`,
      );
    });
  });

  describe("when a suggestion description is specified", () => {
    it("shows the maxVisibleSuggestions in the suggestion popup, but with extra height for the description", async () => {
      provider.getSuggestions = () => {
        let list = ["ab", "abc", "abcd", "abcde"];
        return list.map((text) => ({ text, description: `${text} yeah ok` }));
      };

      triggerAutocompletion(editor, true, "a");
      await waitForAutocomplete(editor);
      await waitForDeferredSuggestions(editorView, 4);

      assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
      let itemHeight = parseInt(
        getComputedStyle(editorView.querySelector(".autocomplete li")).height,
      );
      assert.equal(editorView.querySelectorAll(".autocomplete li").length, 4);

      let suggestionList = editorView.querySelector(".autocomplete autocomplete-suggestion-list");
      let descriptionHeight = parseInt(
        getComputedStyle(editorView.querySelector(".autocomplete .suggestion-description")).height,
      );
      assert.equal(suggestionList.offsetHeight, 2 * itemHeight + descriptionHeight);
      assert.equal(
        suggestionList.querySelector(".suggestion-list-scroller").style["max-height"],
        `${2 * itemHeight}px`,
      );
    });

    it("parses markdown in the description", async () => {
      provider.getSuggestions = ({ prefix }) => {
        let list = [
          { text: "ab", descriptionMarkdown: "**mmmmmmmmmmmmmmmmmmmmmmmmmm**" },
          { text: "abc", descriptionMarkdown: "**mmmmmmmmmmmmmmmmmmmmmm**" },
          { text: "abcd", descriptionMarkdown: "**mmmmmmmmmmmmmmmmmm**" },
          { text: "abcde", descriptionMarkdown: "**mmmmmmmmmmmmmm**" },
        ];
        return list.filter((item) => item.text.startsWith(prefix)).map((item) => item);
      };

      triggerAutocompletion(editor, true, "a");
      await waitForAutocomplete(editor);
      await waitForDeferredSuggestions(editorView, 4);

      let suggestionList = editorView.querySelector(".autocomplete autocomplete-suggestion-list");
      assert.ok(suggestionList instanceof HTMLElement);

      assert.deepEqual(
        editorView.querySelector(".autocomplete .suggestion-description strong").textContent,
        "mmmmmmmmmmmmmmmmmmmmmmmmmm",
      );

      typeText(editor, "b");
      typeText(editor, "c");
      await waitForAutocomplete(editor);

      suggestionList = editorView.querySelector(".autocomplete autocomplete-suggestion-list");
      assert.ok(suggestionList instanceof HTMLElement);

      assert.deepEqual(
        editorView.querySelector(".autocomplete .suggestion-description strong").textContent,
        "mmmmmmmmmmmmmmmmmmmmmm",
      );
    });

    it("adjusts the width when the description changes", async () => {
      let listWidth;
      provider.getSuggestions = ({ prefix }) => {
        let list = [
          { text: "ab", description: "mmmmmmmmmmmmmmmmmmmmmmmmmm" },
          { text: "abc", description: "mmmmmmmmmmmmmmmmmmmmmm" },
          { text: "abcd", description: "mmmmmmmmmmmmmmmmmm" },
          { text: "abcde", description: "mmmmmmmmmmmmmm" },
        ];
        return list.filter((item) => item.text.startsWith(prefix)).map((item) => item);
      };

      triggerAutocompletion(editor, true, "a");
      await waitForAutocomplete(editor);
      await waitForDeferredSuggestions(editorView, 4);

      let suggestionList = editorView.querySelector(".autocomplete autocomplete-suggestion-list");
      assert.ok(suggestionList instanceof HTMLElement);

      listWidth = parseInt(suggestionList.style.width);
      assert.ok(listWidth > 0);

      typeText(editor, "b");
      typeText(editor, "c");
      await waitForAutocomplete(editor);

      suggestionList = editorView.querySelector(".autocomplete autocomplete-suggestion-list");
      assert.ok(suggestionList instanceof HTMLElement);

      let newWidth = parseInt(suggestionList.style.width);
      assert.ok(newWidth > 0);
      assert.ok(newWidth < listWidth);
    });
  });
});

describe("when useCoreMovementCommands is toggled", () => {
  let [suggestionList] = [];

  beforeEach(async () => {
    triggerAutocompletion(editor, true, "a");
    await waitForAutocomplete(editor);

    assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
    suggestionList = editorView.querySelector(".autocomplete autocomplete-suggestion-list");
  });

  it("binds to custom commands when unset, and binds back to core commands when set", () => {
    lumine.commands.dispatch(suggestionList, "core:move-down");
    assert.ok(editorView.querySelectorAll(".autocomplete li")[1].classList.contains("selected"));

    lumine.config.set("autocomplete.useCoreMovementCommands", false);

    lumine.commands.dispatch(suggestionList, "core:move-down");
    assert.ok(editorView.querySelectorAll(".autocomplete li")[1].classList.contains("selected"));
    lumine.commands.dispatch(suggestionList, "autocomplete:move-down");
    assert.ok(editorView.querySelectorAll(".autocomplete li")[2].classList.contains("selected"));

    lumine.config.set("autocomplete.useCoreMovementCommands", true);

    lumine.commands.dispatch(suggestionList, "autocomplete:move-down");
    assert.ok(editorView.querySelectorAll(".autocomplete li")[2].classList.contains("selected"));
    lumine.commands.dispatch(suggestionList, "core:move-down");
    assert.ok(editorView.querySelectorAll(".autocomplete li")[3].classList.contains("selected"));
  });
});

describe("when useCoreMovementCommands is false", () => {
  let [suggestionList] = [];

  beforeEach(async () => {
    lumine.config.set("autocomplete.useCoreMovementCommands", false);
    triggerAutocompletion(editor, true, "a");
    await waitForAutocomplete(editor);

    assert.ok(editorView.querySelector(".autocomplete") instanceof HTMLElement);
    suggestionList = editorView.querySelector(".autocomplete autocomplete-suggestion-list");
  });

  it("responds to all the custom movement commands and to no core commands", () => {
    lumine.commands.dispatch(suggestionList, "core:move-down");
    assert.ok(editorView.querySelectorAll(".autocomplete li")[0].classList.contains("selected"));

    lumine.commands.dispatch(suggestionList, "autocomplete:move-down");
    assert.ok(editorView.querySelectorAll(".autocomplete li")[1].classList.contains("selected"));

    lumine.commands.dispatch(suggestionList, "autocomplete:move-up");
    assert.ok(editorView.querySelectorAll(".autocomplete li")[0].classList.contains("selected"));

    lumine.commands.dispatch(suggestionList, "autocomplete:page-down");
    assert.ok(!editorView.querySelectorAll(".autocomplete li")[0].classList.contains("selected"));

    lumine.commands.dispatch(suggestionList, "autocomplete:page-up");
    assert.ok(editorView.querySelectorAll(".autocomplete li")[0].classList.contains("selected"));

    lumine.commands.dispatch(suggestionList, "autocomplete:move-to-bottom");
    assert.ok(editorView.querySelectorAll(".autocomplete li")[3].classList.contains("selected"));

    lumine.commands.dispatch(suggestionList, "autocomplete:move-to-top");
    assert.ok(editorView.querySelectorAll(".autocomplete li")[0].classList.contains("selected"));
  });
});
