const { describe, beforeEach, mock, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
beforeEach(require("../../spec/spec-helper").prepare);
const { typeText } = require("../../spec/editor-input");
describe("Autocomplete documentation during refresh", () => {
  let editor, editorView, mainModule, manager, view, provider, registration, details;
  let workspaceElement, workspaceHeight;
  let nextText, nextLabel, itemCount;
  const documentation =
    "Unit documentation.\n\n```python\nkN\n```\n\n" +
    "A paragraph describing this unit.\n\n".repeat(30);
  const frames = async (count = 4) => {
    for (let index = 0; index < count; index++) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  };
  const type = async (text) => {
    typeText(editor, text);
    await manager.findSuggestions.mock.calls.at(-1).result;
    view = manager.suggestionList.suggestionListElement;
    await frames();
  };
  const finishDetails = async (index, patch = {}) => {
    const request = details[index];
    const pending = manager.pendingDetails.get(manager.suggestionList.getSelectedItem());
    request.resolve({ ...request.suggestion, ...patch });
    await pending;
    await frames();
  };
  const openDocumentedList = async (patch = {}) => {
    await type("k");
    await finishDetails(0, { descriptionMarkdown: documentation, ...patch });
    assert.equal(view.descriptionContainer.style.display, "block");
  };

  beforeEach(async () => {
    const textGrammarPackage = await lumine.packages.activatePackage("language-text");
    await textGrammarPackage.resourceLoadPromise;
    view = null;

    if (lumine.views.readDocument?.mock) lumine.views.readDocument.mock.restore();
    if (lumine.views.updateDocument?.mock) lumine.views.updateDocument.mock.restore();
    lumine.config.set("autocomplete.enableAutoActivation", false);
    lumine.config.set("autocomplete.autoActivationDelay", 0);
    lumine.config.set("autocomplete.minimumWordLength", 1);
    lumine.config.set("autocomplete.similarSuggestionRemoval", "none");
    workspaceElement = lumine.views.getView(lumine.workspace);
    workspaceHeight = workspaceElement.style.height;
    workspaceElement.style.height = `${window.innerHeight}px`;
    globalThis.attachToDOM(workspaceElement);
    editor = await lumine.workspace.open("");
    editorView = lumine.views.getView(editor);
    editorView.setUpdatedSynchronously(false);
    typeText(editor, "\n".repeat(200));
    editor.scrollToCursorPosition();
    editorView.focus();
    mainModule = (await lumine.packages.activatePackage("autocomplete")).mainModule;
    manager = mainModule.autocompleteManager;
    // These specs exercise requests after preparation; cold input has its own suite.
    await manager.prepareCompletion();
    details = [];
    nextText = "kN";
    nextLabel = undefined;
    itemCount = 1;
    provider = {
      scopeSelector: "*",
      inclusionPriority: 2,
      excludeLowerPriority: true,
      getSuggestions({ prefix, bufferPosition }) {
        return Array.from({ length: itemCount }, () => ({
          text: nextText,
          type: "variable",
          rightLabel: nextLabel,
          replacementPrefix: prefix,
          textEdit: {
            range: [[bufferPosition.row, 0], bufferPosition],
            newText: nextText,
          },
        }));
      },
      getSuggestionDetailsOnSelect(suggestion) {
        return new Promise((resolve) => details.push({ suggestion, resolve }));
      },
    };
    registration = mainModule.consumeAutocomplete(provider);
    mock.method(manager, "findSuggestions");
    lumine.config.set("autocomplete.enableAutoActivation", true);
    await frames();
  });

  afterEach(async () => {
    manager.cancelSuggestions();
    registration.dispose();
    workspaceElement.style.height = workspaceHeight;
    await frames(2);
  });

  it("skips obsolete Markdown if typing overtakes the queued detail write", async (t) => {
    const getSuggestions = provider.getSuggestions;
    provider.getSuggestions = (options) =>
      getSuggestions(options).map((item) => ({ ...item, detailsAreInformational: true }));
    await type("k");
    const render = t.mock.method(view, "renderMarkdownDescription");
    const writes = [];
    const scheduler = t.mock.method(lumine.views, "updateDocument", (fn) => writes.push(fn));
    const request = details[0];
    const pending = manager.pendingDetails.get(manager.suggestionList.getSelectedItem());
    assert.ok(pending, "the displayed item has pending details");
    request.resolve({ ...request.suggestion, descriptionMarkdown: documentation });
    await pending;
    scheduler.mock.restore();
    assert.ok(writes.length > 0, "detail is queued for presentation");
    typeText(editor, "N");
    for (const write of writes) write();
    assert.equal(render.mock.callCount(), 0);
    await manager.findSuggestions.mock.calls.at(-1).result;
    await finishDetails(1, { descriptionMarkdown: "Current member." });
    assert.equal(render.mock.callCount(), 1);
    assert.equal(view.descriptionContent.textContent.trim(), "Current member.");
    assert.equal(view.descriptionContainer.inert, false);
  });

  it("keeps the same documentation and overlay geometry while kN details are fetched again", async () => {
    await openDocumentedList();
    const codeElement = view.descriptionContent.querySelector("lumine-text-editor");
    const codeEditor = codeElement.getModel();
    const overlay = editorView.querySelector(".autocomplete");
    const before = {
      ...view.element.getBoundingClientRect().toJSON(),
      top: overlay.getBoundingClientRect().top,
    };
    const samples = [];
    let frame;
    const sample = () => {
      if (view.element.isConnected) {
        samples.push({
          visible: view.descriptionContainer.style.display,
          height: view.element.getBoundingClientRect().height,
          top: overlay.getBoundingClientRect().top,
        });
      }
      frame = requestAnimationFrame(sample);
    };
    frame = requestAnimationFrame(sample);
    try {
      await type("N");
      await frames(6);

      assert.equal(details.length, 2);
      assert.equal(manager.suggestionList.items[0].descriptionMarkdown, undefined);
      assert.equal(manager.suggestionList.items[0].textEdit.range.end.column, 2);
      assert.ok(samples.length > 1);
      for (const entry of samples) {
        assert.equal(entry.visible, "block");
        assert.ok(Math.abs(entry.height - before.height) < 0.5 * 10 ** -0);
        assert.ok(Math.abs(entry.top - before.top) < 0.5 * 10 ** -0);
      }
      assert.equal(view.descriptionContent.querySelector("lumine-text-editor"), codeElement);
      assert.equal(codeEditor.isDestroyed(), false);

      await finishDetails(1, { descriptionMarkdown: documentation });
      assert.equal(view.descriptionContent.querySelector("lumine-text-editor"), codeElement);
      assert.equal(codeEditor.isDestroyed(), false);
    } finally {
      cancelAnimationFrame(frame);
    }
  });

  it("keeps the original symbol's resolved columns steady until replacement details arrive", async () => {
    const labels = {
      leftLabel: "Resolved unit type",
      displayTextDetail: "(magnitude: number)",
      rightLabel: "units",
    };
    await openDocumentedList(labels);
    const left = () => view.selectedLi.querySelector(".word-container").offsetLeft;
    const width = () => view.element.getBoundingClientRect().width;
    const first = { left: left(), width: width() };
    const sample = () => {
      assert.equal(view.selectedLi.querySelector(".left-label").textContent, labels.leftLabel);
      assert.equal(view.selectedLi.querySelector(".right-label").textContent, labels.rightLabel);
      assert.equal(
        view.selectedLi.querySelector(".word-detail").textContent,
        labels.displayTextDetail,
      );
      assert.ok(Math.abs(left() - first.left) <= 1);
      assert.ok(Math.abs(width() - first.width) <= 1);
    };
    await type("N");

    sample();
    assert.equal(manager.suggestionList.getSelectedItem().leftLabel, undefined);
    assert.equal(manager.suggestionList.getSelectedItem().replacementPrefix, "kN");
    assert.equal(view.descriptionContainer.style.display, "block");
    assert.ok(view.descriptionContent.textContent.includes("Unit documentation."));
    await finishDetails(1, { descriptionMarkdown: documentation, ...labels });
    sample();
  });

  it("drops retained labels when a new resolve omits them or the symbol changes", async () => {
    await openDocumentedList({ leftLabel: "Old label" });
    const label = () => view.selectedLi.querySelector(".left-label").textContent;
    await type("N");
    assert.equal(label(), "Old label");
    await finishDetails(1, { rightLabel: "New label" });
    assert.equal(label(), "");
    nextText = "knownfiles";
    await type("o");
    assert.equal(view.selectedLi.querySelector(".right-label").textContent, "");
  });

  it("replaces the retained documentation when the new resolve changes it", async () => {
    await openDocumentedList();
    await type("N");
    await finishDetails(1, { description: "Updated unit documentation." });

    assert.equal(view.descriptionContent.textContent, "Updated unit documentation.");
  });

  it("does not reuse labels or documentation from a different resolve session", async () => {
    await openDocumentedList({ _lspSession: {}, leftLabel: "Foreign label" });
    await type("N");
    assert.equal(view.selectedLi.querySelector(".left-label").textContent, "");
    assert.equal(view.descriptionContainer.style.display, "none");
  });

  it("removes retained documentation when the new resolve explicitly has none", async () => {
    await openDocumentedList();
    await type("N");
    await finishDetails(1);

    assert.equal(view.descriptionContainer.style.display, "none");
    assert.equal(view.descriptionContent.childElementCount, 0);
  });

  it("does not transfer documentation to a different id in the same response stream", async () => {
    const final = Promise.withResolvers();
    const first = { id: 1, text: "kilogram", type: "variable" };
    provider.getSuggestions = ({ publishSuggestions }) => {
      publishSuggestions([first]);
      return final.promise;
    };
    try {
      typeText(editor, "k");
      await globalThis.waitForFrames(
        () => details.length === 1 && manager.suggestionList.isActive(),
        {
          description: "initial streamed word",
        },
      );
      view = manager.suggestionList.suggestionListElement;
      await finishDetails(0, { description: "First object", leftLabel: "first" });
      assert.equal(view.descriptionContent.textContent, "First object");
      final.resolve([{ ...first, id: 2 }]);
      await manager.findSuggestions.mock.calls.at(-1).result;
      await frames();
      assert.equal(manager.suggestionList.getSelectedItem().id, 2);
      assert.equal(view.selectedLi.querySelector(".left-label").textContent, "");
      assert.equal(view.descriptionContainer.style.display, "none");
    } finally {
      final.resolve([]);
    }
  });

  it("keeps known documentation when a refresh resolve supplies no update", async () => {
    await openDocumentedList();
    await type("N");
    const request = details[1];
    const pending = manager.pendingDetails.get(request.suggestion);
    request.resolve(null);
    await pending;
    await frames();

    assert.equal(view.descriptionContainer.style.display, "block");
    assert.ok(view.descriptionContent.textContent.includes("Unit documentation."));
    assert.equal(manager.suggestionList.items[0].descriptionMarkdown, undefined);
  });

  for (const change of ["symbol", "module", "provider"]) {
    it(`clears old documentation when the selected ${change} changes`, async () => {
      await openDocumentedList();
      if (change === "symbol") nextText = "knownfiles";
      if (change === "module") nextLabel = "another_module";
      if (change === "provider") {
        registration.dispose();
        registration = mainModule.consumeAutocomplete({ ...provider });
      }
      await type("N");

      assert.equal(view.descriptionContainer.style.display, "none");
      assert.ok(!view.descriptionContent.textContent.includes("Unit documentation."));
    });
  }

  for (const [oldCount, newCount] of [
    [1, 2],
    [2, 1],
  ]) {
    it(`does not retain ambiguous documentation across ${oldCount} to ${newCount} matching items`, async () => {
      itemCount = oldCount;
      await openDocumentedList();
      itemCount = newCount;
      await type("N");

      assert.equal(view.descriptionContainer.style.display, "none");
    });
  }

  it("clears old documentation when the popup is dismissed and reopened", async () => {
    await openDocumentedList();
    manager.cancelSuggestions();
    await frames();
    await type("N");

    assert.equal(view.descriptionContainer.style.display, "none");
    assert.ok(!view.descriptionContent.textContent.includes("Unit documentation."));
  });

  it("does not retain the same symbol's documentation after moving to another word", async () => {
    await openDocumentedList();
    await type(" ");

    assert.equal(view.descriptionContainer.style.display, "none");
    assert.ok(!view.descriptionContent.textContent.includes("Unit documentation."));
  });

  it("does not retain documentation when a reused raw suggestion changes its symbol", async () => {
    await openDocumentedList();
    const raw = details[0].suggestion;
    provider.getSuggestions = ({ prefix, bufferPosition }) => {
      raw.text = "knownfiles";
      raw.replacementPrefix = prefix;
      raw.textEdit = { range: [[bufferPosition.row, 0], bufferPosition], newText: raw.text };
      return [raw];
    };
    await type("N");

    assert.equal(view.descriptionContainer.style.display, "none");
    assert.ok(!view.descriptionContent.textContent.includes("Unit documentation."));
  });

  describe("between selected suggestions", () => {
    beforeEach(() => {
      itemCount = 3;
      const getSuggestions = provider.getSuggestions;
      provider.getSuggestions = (options) =>
        getSuggestions(options).map((item, index) => {
          const text = ["kN", "kPa", "kJ"][index];
          return { ...item, text, textEdit: { ...item.textEdit, newText: text } };
        });
    });

    it("keeps the previous panel inert through the informational lookup delay", async (t) => {
      const getSuggestions = provider.getSuggestions;
      provider.getSuggestions = (options) =>
        getSuggestions(options).map((item) => ({ ...item, detailsAreInformational: true }));
      await openDocumentedList({ descriptionMoreURL: "https://example.com/first" });
      const timers = t.mock.method(view.domWindow, "setTimeout");
      view.setSelectedIndex(1);
      const transition = timers.mock.calls.find(
        ({ result }) => result === view.descriptionTransitionTimeout,
      );
      timers.mock.restore();
      assert.ok(transition, "the old description has a bounded lifetime");
      const [expire, delay] = transition.arguments;
      assert.equal(delay, 125);
      assert.equal(view.descriptionContainer.inert, true);
      assert.equal(view.descriptionContainer.style.display, "block");
      const openExternal = t.mock.method(lumine.shell, "openExternal", async () => {});
      lumine.commands.dispatch(editorView, "autocomplete:navigate-to-description-more-link");
      assert.equal(openExternal.mock.callCount(), 0);
      await finishDetails(1, { description: "Second unit." });
      expire();
      await frames(2);
      assert.equal(view.descriptionContent.textContent, "Second unit.");
      assert.equal(view.descriptionContainer.inert, false);
    });

    it("replaces quickly resolved documentation without a collapsed browser frame", async () => {
      await openDocumentedList({ descriptionMoreURL: "https://example.com/first" });
      const codeElement = view.descriptionContent.querySelector("lumine-text-editor");
      const codeEditor = codeElement.getModel();
      const beforeHeight = view.element.getBoundingClientRect().height;
      const samples = [];
      let frame;
      const sample = () => {
        samples.push({
          visible: view.descriptionContainer.style.display,
          height: view.element.getBoundingClientRect().height,
        });
        frame = requestAnimationFrame(sample);
      };
      frame = requestAnimationFrame(sample);
      const openExternal = mock.method(lumine.shell, "openExternal", async () => {});
      try {
        view.setSelectedIndex(1);
        await frames(1);
        assert.equal(view.selectedIndex, 1);
        assert.equal(view.descriptionContent.querySelector("lumine-text-editor"), codeElement);
        assert.equal(codeEditor.isDestroyed(), false);
        lumine.commands.dispatch(editorView, "autocomplete:navigate-to-description-more-link");
        assert.equal(openExternal.mock.callCount(), 0);

        await finishDetails(1, {
          descriptionMarkdown: documentation.replace(
            "Unit documentation.",
            "Second unit documentation.",
          ),
          descriptionMoreURL: "https://example.com/second",
        });

        assert.ok(samples.length > 1);
        for (const entry of samples) {
          assert.equal(entry.visible, "block");
          assert.ok(Math.abs(entry.height - beforeHeight) < 0.5 * 10 ** -0);
        }
        assert.ok(view.descriptionContent.textContent.includes("Second unit documentation."));
        assert.equal(codeEditor.isDestroyed(), true);
        lumine.commands.dispatch(editorView, "autocomplete:navigate-to-description-more-link");
        assert.deepEqual(globalThis.callArgs(openExternal), [["https://example.com/second"]]);
      } finally {
        cancelAnimationFrame(frame);
      }
    });
  });

  describe("first presentation near the bottom of the window", () => {
    const placeCaret = async () => {
      const lineHeight = editorView.getComponent().getLineHeight();
      const targetRow = Math.floor(
        (window.innerHeight - 140 - editorView.getBoundingClientRect().top) / lineHeight,
      );
      editor.setCursorBufferPosition([targetRow, 0]);
      editorView.setScrollTop(0);
      await frames();
    };
    const samplePresentation = () => {
      const entries = [];
      let frame;
      const sample = () => {
        const overlay = view?.element.closest("lumine-overlay");
        if (overlay && getComputedStyle(overlay).visibility === "visible") {
          entries.push({
            side: overlay.dataset.overlayPosition,
            top: overlay.getBoundingClientRect().top,
            height: view.element.getBoundingClientRect().height,
          });
        }
        frame = requestAnimationFrame(sample);
      };
      frame = requestAnimationFrame(sample);
      return { entries, stop: () => cancelAnimationFrame(frame) };
    };
    const beginTyping = async () => {
      typeText(editor, "k");
      await manager.findSuggestions.mock.calls.at(-1).result;
      view = manager.suggestionList.suggestionListElement;
    };
    const expectFinalPosition = (entries) => {
      assert.ok(entries.length > 1);
      const final = entries[entries.length - 1];
      for (const entry of entries) {
        assert.equal(entry.side, "above");
        assert.ok(Math.abs(entry.top - final.top) < 0.5 * 10 ** -0);
        assert.ok(Math.abs(entry.height - final.height) < 0.5 * 10 ** -0);
      }
    };

    it("shows ready documentation immediately in its final position", async () => {
      await placeCaret();
      const getSuggestions = provider.getSuggestions;
      provider.getSuggestions = (options) =>
        getSuggestions(options).map((item) => ({ ...item, descriptionMarkdown: documentation }));
      const sampling = samplePresentation();
      try {
        await beginTyping();
        await frames(8);
        expectFinalPosition(sampling.entries);
      } finally {
        sampling.stop();
      }
    });

    it("fits a newly mounted popup after a cold horizontal pixel cache forces an early editor update", async () => {
      await placeCaret();
      const getSuggestions = provider.getSuggestions;
      provider.getSuggestions = (options) =>
        getSuggestions(options).map((item) => ({ ...item, descriptionMarkdown: documentation }));
      const list = manager.suggestionList;
      const showList = list.show;
      mock.method(list, "show", (...args) => {
        editorView.getComponent().horizontalPixelPositionsByScreenLineId.clear();
        return showList(...args);
      });
      const sampling = samplePresentation();
      try {
        await beginTyping();
        await frames(8);
        expectFinalPosition(sampling.entries);
        assert.ok(view.element.getBoundingClientRect().bottom <= window.innerHeight);
      } finally {
        sampling.stop();
      }
    });

    it("shows informational results without a timer and keeps the side when docs arrive", async () => {
      await placeCaret();
      const getSuggestions = provider.getSuggestions;
      provider.getSuggestions = (options) =>
        getSuggestions(options).map((item) => ({ ...item, detailsAreInformational: true }));
      const popup = manager.suggestionList.suggestionListElement;
      const defer = popup.deferInitialPresentation;
      const timers = [];
      mock.method(popup, "deferInitialPresentation", function () {
        defer.call(this);
        timers.push(this.initialPresentationTimeout);
      });
      const sampling = samplePresentation();
      try {
        await beginTyping();
        await frames(6);
        assert.ok(timers.length && timers.every((timer) => timer == null));
        assert.ok(sampling.entries.length > 1, "show the list before documentation resolves");
        await finishDetails(0, { descriptionMarkdown: documentation });
        await frames(3);
        for (const entry of sampling.entries) assert.equal(entry.side, "above");
        assert.ok(view.descriptionContent.textContent.includes("Unit documentation."));
      } finally {
        sampling.stop();
      }
    });

    it("does not paint a below-cursor popup before quick documentation moves it above", async () => {
      await placeCaret();
      const popup = manager.suggestionList.suggestionListElement;
      const deferInitialPresentation = popup.deferInitialPresentation;
      const clearTimeout = mock.method(popup.domWindow, "clearTimeout");
      const controlledTimers = [];
      mock.method(popup, "deferInitialPresentation", function (...args) {
        assert.equal(this, popup);
        const result = deferInitialPresentation.apply(this, args);
        const timer = this.initialPresentationTimeout;
        assert.notEqual(timer, null);
        controlledTimers.push(timer);
        // Two real frames can exceed the presentation deadline on a busy
        // renderer. This case resolves before that deadline; the slow-provider
        // case below independently exercises the real bounded timeout.
        this.domWindow.clearTimeout(timer);
        return result;
      });
      const sampling = samplePresentation();
      try {
        await beginTyping();
        assert.equal(view, popup);
        assert.ok(controlledTimers.length > 0);
        await frames(2);
        await finishDetails(0, { descriptionMarkdown: documentation });
        await frames(4);
        expectFinalPosition(sampling.entries);
        assert.equal(popup.initialPresentationTimeout, null);
        assert.equal(popup.element.hasAttribute("data-initializing"), false);
        for (const timer of controlledTimers) {
          assert.ok(
            globalThis.callArgs(clearTimeout).filter(([handle]) => handle === timer).length > 1,
          );
        }
      } finally {
        sampling.stop();
      }
    });

    it("fits the bounded fallback before its first visible frame while documentation is pending", async () => {
      await placeCaret();
      const popup = manager.suggestionList.suggestionListElement;
      const ownerWindow = popup.domWindow;
      const schedule = ownerWindow.setTimeout.bind(ownerWindow);
      const deferInitialPresentation = popup.deferInitialPresentation;
      let capturingDeadline = false;
      let expire;
      const scheduleDeadline = (callback, delay, ...args) => {
        const timer = schedule(callback, delay, ...args);
        if (capturingDeadline) {
          assert.equal(delay, 75);
          ownerWindow.clearTimeout(timer);
          expire = () => callback(...args);
        }
        return timer;
      };
      const controlledWindow = new Proxy(ownerWindow, {
        get(target, key) {
          if (key === "setTimeout") return scheduleDeadline;
          const value = Reflect.get(target, key, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      mock.getter(popup, "domWindow", () => controlledWindow);
      mock.method(popup, "deferInitialPresentation", function (...args) {
        assert.equal(this, popup);
        capturingDeadline = true;
        try {
          return deferInitialPresentation.apply(this, args);
        } finally {
          capturingDeadline = false;
        }
      });
      const sampling = samplePresentation();
      try {
        await beginTyping();
        await frames(2);
        const overlay = popup.element.closest("lumine-overlay");
        assert.equal(getComputedStyle(overlay).visibility, "hidden");
        assert.equal(typeof expire, "function");
        expire();
        await frames(6);
        assert.ok(sampling.entries.length > 1);
        for (const entry of sampling.entries) assert.equal(entry.side, "above");
        assert.equal(getComputedStyle(overlay).visibility, "visible");
        assert.equal(manager.suggestionList.isActive(), true);
        assert.equal(popup.ol.querySelector(".word").textContent, "kN");
        await finishDetails(0, { descriptionMarkdown: documentation });
        assert.equal(overlay.dataset.overlayPosition, "above");
      } finally {
        sampling.stop();
      }
    });

    it("keeps the list usable after a bounded wait when details do not arrive", async () => {
      await placeCaret();
      await beginTyping();
      await new Promise((resolve) => setTimeout(resolve, 100));
      await frames();
      const overlay = view.element.closest("lumine-overlay");

      assert.equal(getComputedStyle(overlay).visibility, "visible");
      assert.equal(manager.suggestionList.isActive(), true);
      assert.equal(view.ol.querySelector(".word").textContent, "kN");
      assert.equal(overlay.dataset.overlayPosition, "above");
      await finishDetails(0, { descriptionMarkdown: documentation });
      assert.equal(overlay.dataset.overlayPosition, "above");
    });

    it("keeps the usual below-cursor position when a quick resolve has no documentation", async () => {
      await placeCaret();
      provider.getSuggestionDetailsOnSelect = (suggestion) => suggestion;
      await beginTyping();
      await frames(6);
      const overlay = view.element.closest("lumine-overlay");

      assert.equal(getComputedStyle(overlay).visibility, "visible");
      assert.equal(overlay.dataset.overlayPosition, "below");
      assert.equal(view.descriptionContainer.style.display, "none");
    });

    it("does not reveal a cancelled initial presentation when its timer or details finish", async () => {
      await placeCaret();
      await beginTyping();
      await frames(1);
      manager.cancelSuggestions();
      await new Promise((resolve) => setTimeout(resolve, 100));
      await finishDetails(0, { descriptionMarkdown: documentation });

      assert.equal(editorView.querySelector(".autocomplete"), null);
      assert.equal(manager.suggestionList.isActive(), false);
    });

    it("does not reveal a new selection through the previous selection's queued resolve", async () => {
      await placeCaret();
      itemCount = 2;
      const initialRequest = new Promise((resolve) => {
        const getDetails = provider.getSuggestionDetailsOnSelect;
        provider.getSuggestionDetailsOnSelect = (suggestion) => {
          const pending = getDetails.call(provider, suggestion);
          resolve();
          return pending;
        };
      });
      await beginTyping();
      // Selection is published by the list's document update, which may land
      // after the first animation frame on a busy Windows runner.
      await initialRequest;
      const request = details[0];
      const pending = manager.pendingDetails.get(request.suggestion);
      request.resolve({ ...request.suggestion, descriptionMarkdown: documentation });
      await pending;
      view.setSelectedIndex(1);
      await frames(1);

      const overlay = view.element.closest("lumine-overlay");
      assert.equal(getComputedStyle(overlay).visibility, "hidden");
      await finishDetails(1, { description: "Selected second completion." });
      assert.equal(getComputedStyle(overlay).visibility, "visible");
      assert.equal(view.descriptionContent.textContent, "Selected second completion.");
    });
  });
});
