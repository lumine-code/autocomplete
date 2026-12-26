const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
beforeEach(require("../../spec/spec-helper").prepare);
let clock;
beforeEach((t) => {
  clock = t.mock.timers;
  clock.enable({ apis: ["Date", "setTimeout", "setInterval"] });
});
const SuggestionList = require("../../lib/suggestion-list");

describe("Autocomplete documentation during selection", () => {
  let model, view, provider, first, second, third;
  const description = "Documentation for the first completion.";
  const moreURL = "https://example.com/first";
  const runDocumentUpdate = (callback) => callback();

  const expectPendingDescription = () => {
    assert.equal(view.descriptionContainer.style.display, "block");
    assert.equal(view.descriptionContent.textContent, description);
    assert.equal(view.descriptionContainer.inert, true);
    assert.equal(view.descriptionContainer.getAttribute("aria-busy"), "true");
  };
  const expectEmptyDescription = () => {
    assert.equal(view.descriptionContainer.style.display, "none");
    assert.equal(view.descriptionContent.childElementCount, 0);
    assert.equal(view.descriptionContent.textContent, "");
    assert.equal(view.descriptionContainer.inert, false);
    assert.equal(view.descriptionContainer.hasAttribute("aria-busy"), false);
  };

  beforeEach(() => {
    lumine.config.set("autocomplete.maxVisibleSuggestions", 10);
    lumine.config.set("autocomplete.maxSuggestions", 200);
    const grammar = {};
    model = new SuggestionList();
    model.initialize();
    model.activeEditor = {
      getCursorBufferPosition: () => ({ row: 0, column: 1 }),
      getGrammar: () => grammar,
    };
    view = model.suggestionListElement;
    globalThis.attachToDOM(view.element);
    provider = { getSuggestionDetailsOnSelect() {} };
    first = { text: "first", provider, description, descriptionMoreURL: moreURL };
    second = { text: "second", provider };
    third = { text: "third", provider };
    model.changeItems([first, second, third]);
  });

  afterEach(() => {
    model?.dispose();
    model = null;
  });

  it("keeps the previous documentation for at most 50 ms while selected details are pending", () => {
    view.setSelectedIndex(1);
    expectPendingDescription();
    assert.equal(view.descriptionMoreLink.getAttribute("href"), moreURL);
    clock.tick(49);
    expectPendingDescription();
    clock.tick(1);
    expectEmptyDescription();
  });

  it("replaces held documentation as soon as the selected details arrive", () => {
    view.setSelectedIndex(1);
    clock.tick(20);
    model.replaceItem(second, {
      ...second,
      description: "Documentation for the second completion.",
    });

    assert.equal(view.descriptionContainer.style.display, "block");
    assert.equal(view.descriptionContent.textContent, "Documentation for the second completion.");
    assert.equal(view.descriptionContainer.inert, false);
    assert.equal(view.descriptionContainer.hasAttribute("aria-busy"), false);
    clock.tick(200);
    assert.equal(view.descriptionContent.textContent, "Documentation for the second completion.");
  });

  it("clears held documentation immediately when the selected resolve explicitly has none", () => {
    view.setSelectedIndex(1);
    expectPendingDescription();
    clock.tick(20);
    model.replaceItem(second, { ...second });
    expectEmptyDescription();
  });

  it("does not wait for a completion whose provider cannot resolve documentation", () => {
    second.provider = {};
    view.setSelectedIndex(1);
    expectEmptyDescription();
  });

  it("keeps the latest selection's grace period through rapid movement and an earlier resolve", () => {
    view.setSelectedIndex(1);
    clock.tick(30);
    view.setSelectedIndex(2);
    clock.tick(20);
    expectPendingDescription();
    model.replaceItem(second, { ...second, description: "Late second documentation." });
    expectPendingDescription();
    clock.tick(29);
    expectPendingDescription();
    clock.tick(1);
    expectEmptyDescription();
  });

  it("does not overwrite the latest resolved description with an earlier response or timer", () => {
    view.setSelectedIndex(1);
    clock.tick(20);
    view.setSelectedIndex(2);
    model.replaceItem(third, { ...third, description: "Third documentation." });
    model.replaceItem(second, { ...second, description: "Late second documentation." });
    clock.tick(300);

    assert.equal(view.descriptionContent.textContent, "Third documentation.");
    assert.equal(view.descriptionContainer.inert, false);
  });

  it("makes identical documentation and its More link usable when the new selection resolves", () => {
    view.setSelectedIndex(1);
    expectPendingDescription();
    model.replaceItem(second, { ...second, description, descriptionMoreURL: moreURL });

    assert.equal(view.descriptionContent.textContent, description);
    assert.equal(view.descriptionContainer.inert, false);
    assert.equal(view.descriptionContainer.hasAttribute("aria-busy"), false);
    assert.equal(view.descriptionMoreLink.style.display, "inline");
    assert.equal(view.descriptionMoreLink.getAttribute("href"), moreURL);
    clock.tick(200);
    assert.equal(view.descriptionContainer.style.display, "block");
  });

  it("restores an already documented selection and cancels the intervening timer", () => {
    view.setSelectedIndex(1);
    clock.tick(20);
    view.setSelectedIndex(0);

    assert.equal(view.descriptionContent.textContent, description);
    assert.equal(view.descriptionContainer.inert, false);
    assert.equal(view.descriptionContainer.hasAttribute("aria-busy"), false);
    assert.equal(view.descriptionMoreLink.style.display, "inline");
    assert.equal(view.descriptionMoreLink.getAttribute("href"), moreURL);
    clock.tick(200);
    assert.equal(view.descriptionContainer.style.display, "block");
  });

  for (const outcome of ["selected resolve", "return to a ready selection", "refresh"]) {
    it(`keeps held links inert until queued document writes commit on ${outcome}`, () => {
      view.setSelectedIndex(1);
      expectPendingDescription();
      const writes = [];
      const reads = [];
      lumine.views.updateDocument.mock.mockImplementation((callback) => writes.push(callback));
      lumine.views.readDocument.mock.mockImplementation((callback) => reads.push(callback));
      const nextDescription = "Documentation for the next completion.";
      const nextURL = "https://example.com/next";
      if (outcome === "selected resolve") {
        model.replaceItem(second, {
          ...second,
          description: nextDescription,
          descriptionMoreURL: nextURL,
        });
      } else if (outcome === "return to a ready selection") {
        view.setSelectedIndex(0);
      } else {
        model.changeItems([
          { ...third, description: nextDescription, descriptionMoreURL: nextURL },
        ]);
      }

      assert.ok(writes.length > 0);
      expectPendingDescription();
      assert.equal(view.descriptionMoreLink.getAttribute("href"), moreURL);

      lumine.views.updateDocument.mock.mockImplementation(runDocumentUpdate);
      for (const callback of writes) callback();
      const returning = outcome === "return to a ready selection";
      assert.equal(view.descriptionContainer.style.display, "block");
      assert.equal(view.descriptionContent.textContent, returning ? description : nextDescription);
      assert.equal(view.descriptionMoreLink.getAttribute("href"), returning ? moreURL : nextURL);
      assert.equal(view.descriptionContainer.inert, false);
      assert.equal(view.descriptionContainer.hasAttribute("aria-busy"), false);
      lumine.views.readDocument.mock.mockImplementation(runDocumentUpdate);
      for (const callback of reads) callback();
      clock.tick(200);
      assert.equal(view.descriptionContent.textContent, returning ? description : nextDescription);
    });
  }

  it("ignores an expiry already queued for a selection that has changed", () => {
    view.setSelectedIndex(1);
    const writes = [];
    lumine.views.updateDocument.mock.mockImplementation((callback) => writes.push(callback));
    clock.tick(50);
    assert.ok(writes.length > 0);
    lumine.views.updateDocument.mock.mockImplementation(runDocumentUpdate);
    view.setSelectedIndex(0);
    for (const callback of writes) callback();

    assert.equal(view.descriptionContainer.style.display, "block");
    assert.equal(view.descriptionContent.textContent, description);
    assert.equal(view.descriptionContainer.inert, false);
  });

  it("does not retain the previous symbol's documentation when a pending selection is refreshed", () => {
    view.setSelectedIndex(1);
    expectPendingDescription();
    const refreshed = { ...second };
    model.changeItems([refreshed]);
    expectEmptyDescription();
    clock.tick(200);
    expectEmptyDescription();
    model.replaceItem(refreshed, { ...refreshed, description: "Refreshed second documentation." });
    assert.equal(view.descriptionContent.textContent, "Refreshed second documentation.");
  });

  it("does not restore held documentation after dismissal, a late response, or reopening", () => {
    view.setSelectedIndex(1);
    model.changeItems(null);
    model.replaceItem(second, { ...second, description: "Late second documentation." });
    clock.tick(300);
    expectEmptyDescription();
    model.changeItems([{ ...third }]);
    expectEmptyDescription();
  });

  it("does not restore held documentation after disposal with an expiry already queued", () => {
    view.setSelectedIndex(1);
    const writes = [];
    lumine.views.updateDocument.mock.mockImplementation((callback) => writes.push(callback));
    clock.tick(50);
    lumine.views.updateDocument.mock.mockImplementation(runDocumentUpdate);
    model.dispose();
    model = null;
    for (const callback of writes) callback();

    assert.equal(view.element.isConnected, false);
    assert.equal(view.descriptionContent.childElementCount, 0);
    assert.equal(view.descriptionContent.textContent, "");
    assert.equal(view.descriptionContainer.inert, false);
  });

  for (const outcome of ["replacement", "expiry", "dismissal"]) {
    it(`keeps the previous code editor alive during the wait and destroys it on ${outcome}`, () => {
      first = {
        text: "first",
        provider,
        descriptionMarkdown: "```js\nfirst()\n```",
      };
      model.changeItems([first, second, third]);
      const codeElement = view.descriptionContent.querySelector("lumine-text-editor");
      const codeEditor = codeElement.getModel();
      view.setSelectedIndex(1);
      clock.tick(49);

      assert.equal(view.descriptionContent.querySelector("lumine-text-editor"), codeElement);
      assert.equal(codeEditor.isDestroyed(), false);
      if (outcome === "replacement") {
        model.replaceItem(second, { ...second, description: "Second documentation." });
      } else if (outcome === "expiry") {
        clock.tick(1);
      } else {
        model.changeItems(null);
      }
      assert.equal(codeEditor.isDestroyed(), true);
      assert.equal(view.descriptionContent.querySelector("lumine-text-editor"), null);
    });
  }
});
