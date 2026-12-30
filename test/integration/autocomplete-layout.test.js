const { describe, beforeEach, afterEach, it, mock } = require("node:test");
const assert = require("node:assert/strict");
beforeEach(require("../../spec/spec-helper").prepare);
const { typeText } = require("../../spec/editor-input");
describe("Autocomplete popup layout", () => {
  let editor, editorView, manager, list, view;

  const frames = async (count = 4) => {
    for (let index = 0; index < count; index++) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  };
  const show = (items) => {
    list.changeItems(items);
    list.show(editor, { prefix: "k" });
    view = list.suggestionListElement;
  };
  const suggestions = (count = 30) =>
    Array.from({ length: count }, (_, index) => ({
      text: `keyword${index}`,
      type: "variable",
      replacementPrefix: "k",
      leftLabel: "Auto-import",
      rightLabel: "module",
    }));
  const geometry = () => {
    const rect = view.element.getBoundingClientRect();
    const word = view.ol.querySelector(".word-container").getBoundingClientRect();
    return { width: rect.width, height: rect.height, left: rect.left, word: word.left };
  };

  beforeEach(async (t) => {
    const textGrammarPackage = await lumine.packages.activatePackage("language-text");
    await textGrammarPackage.resourceLoadPromise;
    view = null;

    // The shared spec helper replaces the schedulers with immediate calls.
    // Layout regressions need the real document update and browser frames.
    if (lumine.views.readDocument?.mock) lumine.views.readDocument.mock.restore();
    if (lumine.views.updateDocument?.mock) lumine.views.updateDocument.mock.restore();
    lumine.config.set("autocomplete.enableAutoActivation", false);
    lumine.config.set("autocomplete.maxVisibleSuggestions", 10);
    lumine.config.set("autocomplete.suggestionListFollows", "Word");
    // The test host has no intrinsic height. A zero-height workspace clips
    // the popup, so its offscreen documentation correctly has no active rail.
    const workspace = lumine.views.getView(lumine.workspace);
    const previousHeight = workspace.style.height;
    workspace.style.height = "100vh";
    t.after(() => {
      workspace.style.height = previousHeight;
    });
    globalThis.attachToDOM(workspace);
    editor = await lumine.workspace.open("");
    editorView = lumine.views.getView(editor);
    editorView.setUpdatedSynchronously(false);
    typeText(editor, "k");
    editorView.focus();
    const pack = await lumine.packages.activatePackage("autocomplete");
    manager = pack.mainModule.autocompleteManager;
    list = manager.suggestionList;
    await frames();
  });

  afterEach(async () => {
    manager.cancelNewSuggestionsRequest();
    list.hide();
    await frames(2);
  });

  it("keeps the arrow flush with the anchor line when suggestions flip above it", async () => {
    editor.setText("other\n".repeat(100) + "k");
    editor.setCursorBufferPosition([100, 1]);
    editor.scrollToCursorPosition({ mode: "center" });
    await frames();
    show(suggestions(2));
    await frames();
    await list.setOverlaySide("above");
    await frames();

    const wrapper = view.element.closest("lumine-overlay");
    const line = editorView.querySelector('.line[data-screen-row="100"]');
    assert.equal(wrapper.dataset.overlayPosition, "above");
    const anchor = line.getBoundingClientRect().top;
    const margin = parseFloat(getComputedStyle(view.element).marginBottom);
    assert.ok(Math.abs(view.element.getBoundingClientRect().bottom + margin - anchor) <= 1);
    assert.ok(Math.abs(wrapper.getBoundingClientRect().bottom - anchor) <= 1);
  });

  it("windows a large provider result without losing selection, sizing or resolved text", async () => {
    lumine.config.set("autocomplete.maxSuggestions", 1000);
    const items = suggestions(1000);
    show(items);
    await frames();
    const port = view.scroller;
    const input = editorView.getInputElement();
    const first = view.rowAt(0);
    const height = port.scrollHeight;
    assert.ok(Math.abs(height - 1000 * view.uiProps.itemHeight) <= 1);
    assert.ok(view.ol.children.length < 50);
    assert.equal(view.rowAt(900), undefined);
    list.replaceItem(items[900], { ...items[900], text: "resolved900" });
    await frames();
    const width = view.ol.getBoundingClientRect().width;
    port.scrollTop = 900 * view.uiProps.itemHeight;
    port.dispatchEvent(new Event("scroll"));
    assert.equal(view.rowAt(900).querySelector(".word").textContent, "resolved900");
    assert.ok(
      Math.abs(view.rowAt(900).getBoundingClientRect().top - port.getBoundingClientRect().top) <= 1,
    );
    assert.equal(view.rowAt(0), first);
    assert.equal(input.getAttribute("aria-activedescendant"), first.id);
    assert.equal(view.ol.getBoundingClientRect().width, width);
    const top = port.scrollTop;
    list.replaceItem(items[0], { ...items[0], leftLabel: "late detail" });
    await frames();
    assert.equal(port.scrollTop, top);
    assert.equal(view.rowAt(0).querySelector(".left-label").textContent, "late detail");

    view.moveSelectionToBottom();
    await frames();
    assert.equal(view.selectedLi.dataset.index, "999");
    assert.equal(input.getAttribute("aria-activedescendant"), view.selectedLi.id);
    assert.equal(port.scrollHeight, height);
    assert.ok(Math.abs(port.scrollTop + port.clientHeight - height) <= 1);
    assert.ok(view.ol.children.length < 50);
    list.changeItems(suggestions(3));
    await frames();
    assert.equal(view.ol.children.length, 3);
    assert.equal(port.scrollTop, 0);
    assert.equal(view.viewport, null);
  });

  it("exposes the active option on the focused input and restores its attributes on close", async () => {
    const input = editorView.getInputElement();
    assert.equal(document.activeElement, input);
    input.setAttribute("role", "textbox");
    show(suggestions(2));
    await frames();

    assert.equal(input.getAttribute("role"), "combobox");
    assert.equal(input.getAttribute("aria-autocomplete"), "list");
    assert.equal(input.getAttribute("aria-expanded"), "true");
    assert.equal(input.getAttribute("aria-controls"), view.ol.id);
    assert.equal(view.ol.getAttribute("role"), "listbox");

    const firstOption = view.ol.children[0];
    const secondOption = view.ol.children[1];
    assert.equal(input.getAttribute("aria-activedescendant"), firstOption.id);
    assert.equal(firstOption.getAttribute("role"), "option");
    assert.equal(firstOption.getAttribute("aria-selected"), "true");

    list.setSelectedIndex(1);
    await frames();
    assert.equal(input.getAttribute("aria-activedescendant"), secondOption.id);
    assert.equal(firstOption.getAttribute("aria-selected"), "false");
    assert.equal(secondOption.getAttribute("aria-selected"), "true");

    list.hide();
    assert.equal(input.getAttribute("role"), "textbox");
    assert.equal(input.getAttribute("aria-activedescendant"), null);
    assert.equal(input.getAttribute("aria-controls"), null);
    assert.equal(input.getAttribute("aria-expanded"), null);
  });

  it("leaves focus in a sibling control after the editor blurs", async () => {
    show(suggestions(2));
    await frames();
    const otherInput = document.createElement("input");
    globalThis.attachToDOM(otherInput);
    otherInput.focus();
    await frames();

    assert.equal(document.activeElement, otherInput);
    assert.equal(lumine.workspace.getActiveTextEditor(), editor);
    assert.equal(list.isActive(), false);
    assert.equal(editorView.classList.contains("autocomplete-active"), false);
  });

  it("releases the old editor's bindings when the popup is remounted in the same frame", async () => {
    const other = lumine.workspace.buildTextEditor();
    try {
      globalThis.attachToDOM(other.getElement());
      show(suggestions(2));
      await frames();

      list.show(other, { prefix: "k" });
      await frames();

      assert.equal(list.activeEditor, other);
      assert.equal(editorView.classList.contains("autocomplete-active"), false);
      assert.equal(editorView.getInputElement().hasAttribute("aria-activedescendant"), false);
      assert.equal(lumine.commands.canDispatch(editorView, "autocomplete:confirm"), false);
      assert.equal(other.getElement().classList.contains("autocomplete-active"), true);
    } finally {
      list.hide();
      other.destroy();
    }
  });

  it("positions the pointer on its own popup without restyling the editor", async () => {
    const name = "--autocomplete-caret-offset";
    show(suggestions(3));
    await frames();
    const overlay = view.element.closest("lumine-overlay.autocomplete");
    const component = editorView.getComponent();
    const anchor = component.pixelPositionForScreenPosition(
      editor.screenPositionForBufferPosition([0, 0]),
    );
    const caret = component.pixelPositionForScreenPosition(editor.getCursorScreenPosition());
    const expected = Math.round(caret.left - anchor.left);
    assert.ok(expected > 0);
    assert.equal(editorView.style.getPropertyValue(name), "");
    assert.equal(overlay.style.getPropertyValue(name), `${expected}px`);
    for (const arrow of ["::before", "::after"]) {
      assert.equal(getComputedStyle(overlay, arrow).getPropertyValue(name), `${expected}px`);
    }
    assert.equal(getComputedStyle(view.ol).getPropertyValue(name), "0px");
    list.showAtBeginningOfPrefix(editor, "");
    await frames();
    assert.equal(overlay.style.getPropertyValue(name), "0px");
    assert.equal(editorView.style.getPropertyValue(name), "");
    list.hide();
    assert.equal(overlay.style.getPropertyValue(name), "");
  });

  it("coalesces repeated caret reads and discards a read from a retired popup", async (t) => {
    const name = "--autocomplete-caret-offset";
    show(suggestions(3));
    await frames();
    const first = view.element.closest("lumine-overlay.autocomplete");
    const reads = [];
    const readDocument = t.mock.method(lumine.views, "readDocument", (read) => reads.push(read));
    list.updateCaretOffset(editor);
    list.updateCaretOffset(editor);
    readDocument.mock.restore();
    assert.equal(reads.length, 1);
    list.hide();
    list.showAtCursorPosition(editor);
    await frames();
    const next = view.element.closest("lumine-overlay.autocomplete");
    assert.ok(next?.isConnected);
    reads[0]();
    assert.equal(first.style.getPropertyValue(name), "");
    assert.equal(next.style.getPropertyValue(name), "");
    assert.equal(editorView.style.getPropertyValue(name), "");
  });

  it("positions the pointer in the typing frame without forcing another editor update", async (t) => {
    show(suggestions(12));
    await frames();
    const component = editorView.getComponent();
    const overlay = view.element.closest("lumine-overlay.autocomplete");
    const position = component.pixelPositionForScreenPosition.bind(component);
    const update = component.updateSync.bind(component);
    let measuring = false;
    let forcedUpdates = 0;
    t.mock.method(component, "pixelPositionForScreenPosition", (point) => {
      measuring = true;
      try {
        return position(point);
      } finally {
        measuring = false;
      }
    });
    t.mock.method(component, "updateSync", (...args) => {
      if (measuring) forcedUpdates++;
      return update(...args);
    });
    // Keep the previous rows visible while the next provider is pending.
    t.mock.method(manager, "requestNewSuggestions", () => {});
    for (const text of "eyword") {
      typeText(editor, text);
      lumine.views.performDocumentUpdate();
      assert.ok(overlay.isConnected, "Keep the original popup mounted");
      const actual = overlay.style.getPropertyValue("--autocomplete-caret-offset");
      assert.equal(forcedUpdates, 0, "The editor should measure the caret only once per frame");
      const caret = position(editor.getCursorScreenPosition());
      const start = position(editor.screenPositionForBufferPosition([0, 0]));
      assert.equal(actual, `${Math.round(caret.left - start.left)}px`);
    }
  });

  it("ignores a queued pointer write after the popup has been remounted", async (t) => {
    show(suggestions(2));
    await frames();
    const reads = [];
    const writes = [];
    const read = t.mock.method(lumine.views, "readDocument", (fn) => reads.push(fn));
    const write = t.mock.method(lumine.views, "updateDocument", (fn) => writes.push(fn));
    list.updateCaretOffset(editor);
    reads[0]();
    list.updateCaretOffset(editor);
    assert.equal(reads.length, 1);
    assert.equal(writes.length, 1);
    read.mock.restore();
    write.mock.restore();
    list.hide();
    list.showAtCursorPosition(editor);
    await frames();
    const overlay = view.element.closest("lumine-overlay.autocomplete");
    const position = t.mock.method(editorView.getComponent(), "pixelPositionForScreenPosition");
    writes[0]();
    assert.equal(position.mock.callCount(), 0);
    assert.equal(overlay.style.getPropertyValue("--autocomplete-caret-offset"), "");
  });

  it("resets the scroll offset after writing the current rows, including reused columns", async (t) => {
    show(suggestions(12));
    await frames();
    const port = view.scroller;
    const { get, set } = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");
    const labels = [];
    Object.defineProperty(port, "scrollTop", {
      configurable: true,
      get() {
        return get.call(this);
      },
      set(value) {
        if (value === 0) labels.push(view.ol.querySelector(".word")?.textContent);
        set.call(this, value);
      },
    });
    t.after(() => Reflect.deleteProperty(port, "scrollTop"));
    for (const prefix of ["ke", "key"]) {
      port.scrollTop = 16;
      assert.ok(port.scrollTop > 0, "Scroll before the browser delivers its event");
      list.changeItems(
        suggestions(12).map((item) => ({
          ...item,
          text: item.text + "_updated",
          replacementPrefix: prefix,
        })),
      );
      lumine.views.performDocumentUpdate();
      assert.equal(port.scrollTop, 0);
      assert.equal(view.selectedLi.querySelector(".character-match").textContent, prefix);
    }
    assert.deepEqual(labels, ["keyword0_updated", "keyword0_updated"]);
  });

  it("keeps a selection made before the popup's first measurement", async () => {
    const reads = [];
    const readDocument = mock.method(lumine.views, "readDocument", (callback) =>
      reads.push(callback),
    );
    try {
      show(suggestions(2));
      assert.equal(view.hasRendered, true);
      await frames(2);
      assert.equal(view.uiProps, undefined);
      assert.equal(view.ol.children.length, 2);
      view.setSelectedIndex(1);
      assert.doesNotThrow(() => view.renderSelectedItem());
      assert.ok(view.selectedLi.textContent.includes("keyword1"));

      readDocument.mock.restore();
      for (const read of reads) read();
      await frames();
      assert.ok(view.uiProps.itemHeight > 0);
      assert.equal(view.selectedIndex, 1);
      assert.equal(view.selectedLi, view.ol.children[1]);
    } finally {
      readDocument.mock.restore();
    }
  });

  it("leaves detached rows unconstrained until the editor mounts the popup", async () => {
    view = list.suggestionListElement;
    const items = suggestions(2);
    items[0].description = "m".repeat(40);
    list.changeItems(items);
    await frames();
    assert.equal(view.ol.children.length, 2);
    assert.equal(view.element.isConnected, false);
    assert.equal(view.uiProps, undefined);
    assert.equal(view.element.style.width, "");
    assert.equal(view.ol.style.tableLayout, "");

    list.show(editor, { prefix: "k" });
    await frames();
    assert.equal(view.element.isConnected, true);
    assert.ok(view.uiProps.itemHeight > 0);
    assert.ok(view.uiProps.width > 0);
    assert.equal(view.element.style.width, `${view.uiProps.width}px`);
  });

  it("keeps the popup and word column in place when wider deferred rows are rendered", async () => {
    const items = suggestions();
    items[items.length - 1].text = "keyword_with_a_much_longer_name_than_the_visible_rows";
    items[items.length - 1].rightLabel = "a_longer_module_name";
    items[items.length - 1].leftLabel = "Imported from a much longer module name";
    items[items.length - 1].displayTextDetail = "(first_argument: string, second_argument: string)";
    show(items);
    await frames();
    const before = geometry();
    assert.ok(
      Math.abs(
        parseFloat(view.element.style.marginLeft) +
          view.ol.firstChild.querySelector(".word-container").offsetLeft,
      ) < 1,
    );

    view.scroller.scrollTop = view.ol.firstChild.offsetHeight;
    await frames(8);

    assert.equal(view.ol.childNodes.length, items.length);
    const after = geometry();
    assert.ok(Math.abs(after.width - before.width) < 0.5 * 10 ** -0);
    assert.ok(Math.abs(after.left - before.left) < 0.5 * 10 ** -0);
    assert.ok(Math.abs(after.word - before.word) < 0.5 * 10 ** -0);
    assert.equal(view.ol.lastChild.offsetHeight, view.ol.firstChild.offsetHeight);
  });

  it("measures mounted rows once per opening and fits the first new answer", async (t) => {
    view = list.suggestionListElement;
    const fit = t.mock.method(view, "updateUIForChangedProps");
    const words = (prefix) =>
      Array.from({ length: 12 }, (_, index) => ({
        type: "variable",
        text: prefix + "Option" + index,
        replacementPrefix: prefix,
      }));
    for (let pass = 0; pass < 2; pass++) {
      fit.mock.resetCalls();
      show(words("k"));
      await globalThis.waitForFrames(
        () => view.element.isConnected && !view.element.hasAttribute("data-render-pending"),
        { description: "first visible answer on open " + pass },
      );
      const first = view.selectedLi;
      const before = geometry();
      assert.equal(fit.mock.callCount(), 1, "one fit before the first edit");
      list.changeItems(words("ke"));
      await frames(3);
      assert.ok(view.selectedLi === first, "retain the selected row on the first refresh");
      assert.equal(view.selectedLi.querySelector(".word").textContent, "keOption0");
      assert.equal(view.selectedLi.querySelector(".character-match").textContent, "ke");
      assert.equal(editorView.getInputElement().getAttribute("aria-activedescendant"), first.id);
      assert.equal(fit.mock.callCount(), 2, "one fit for the replacement labels");
      assert.deepEqual(geometry(), before);
      assert.ok(first.querySelector(".word-container").style.width, "the first row sizes the list");
      for (const row of Array.from(view.ol.children).slice(1)) {
        for (const cell of row.children) {
          assert.equal(cell.style.width, "", "a pooled cell must not retain an old width");
        }
      }
      manager.cancelSuggestions();
      await frames(2);
    }
  });

  it("keeps the first overflowing popup the same width when refreshed and reopened", async () => {
    const items = suggestions(11);
    items[10].text = "keyword_with_a_sufficiently_wide_name";
    items[10].leftLabel = "Additional module name";
    items[10].rightLabel = "A description";
    show(items);
    await frames();
    const expected = geometry();
    assert.ok(view.scroller.scrollHeight > view.scroller.clientHeight);
    const check = () => {
      const actual = geometry();
      for (const key of ["width", "word", "left", "height"])
        assert.ok(
          Math.abs(expected[key] - actual[key]) <= 1,
          JSON.stringify({ key, expected, actual }),
        );
    };
    list.changeItems(items.slice());
    await frames();
    check();
    list.hide();
    list.changeItems([]);
    await frames(2);
    show(items.slice());
    await frames();
    check();
    list.changeItems(items.slice(0, 3));
    await frames();
    assert.equal(view.scroller.clientWidth, view.scroller.offsetWidth);
  });

  it("measures the widest deferred columns with bounded temporary markup for plain text", async (t) => {
    lumine.config.set("autocomplete.maxSuggestions", 1000);
    const items = suggestions(1000);
    const widest = {
      ...items[990],
      displayText: "keyword WWWWWW Łódź Δ 中",
      leftLabel: "Import from library",
      rightLabel: "group of symbols",
      replacementPrefix: "",
    };
    show([...items.slice(0, 10), widest]);
    await frames();
    const widths = () =>
      Array.from(view.ol.firstChild.children, (cell) => cell.getBoundingClientRect().width);
    const expected = widths();
    const sizes = [];
    const measure = view.renderSizingRow;
    t.mock.method(view, "renderSizingRow", function (items) {
      measure.call(this, items);
      sizes.push(this.sizingRow.querySelectorAll("*").length);
    });
    for (const count of [200, 1000]) {
      list.changeItems([...items.slice(0, count - 1), widest]);
      await frames();
      const actual = widths();
      for (let i = 0; i < expected.length; i++) {
        assert.ok(
          Math.abs(actual[i] - expected[i]) <= 1,
          JSON.stringify({ actual, expected, count }),
        );
      }
      assert.ok(!view.sizingRow);
      assert.ok(sizes.at(-1) < 30, "bounded measurement DOM for " + count + " suggestions");
    }
    view.moveSelectionToBottom();
    await frames();
    assert.equal(view.selectedLi.querySelector(".word").textContent, widest.displayText);
  });

  it("reads the word offset early only when the minimum width settles its position", async (t) => {
    show(suggestions(3));
    await frames(6);
    const fit = t.mock.method(view, "updateUIForChangedProps");
    for (const count of [31, 2, 20]) {
      const words = Array.from({ length: count }, (_, i) => ({
        text: "key" + i,
        type: "function",
        replacementPrefix: "k",
      }));
      if (count > 10) words.at(-1).text += "_long".repeat(count);
      fit.mock.resetCalls();
      list.changeItems(words);
      await frames();
      const word = view.selectedLi.querySelector(".word-container");
      assert.equal(fit.mock.callCount(), 1);
      const offset = fit.mock.calls[0].arguments[0].marginLeft;
      if (count === 2) assert.equal(offset, -word.offsetLeft);
      else if (view.uiProps.width > 320) assert.equal(offset, undefined);
      assert.equal(view.uiProps.marginLeft, -word.offsetLeft);
      assert.ok(Math.abs(view.ol.getBoundingClientRect().width - view.scroller.clientWidth) <= 1);
      assert.ok(view.scroller.scrollWidth <= view.scroller.clientWidth + 1);
    }
  });

  it("filters a plain minimum-width list through the overflow boundary without a new fit", async (t) => {
    const words = Array.from({ length: 68 }, (_, index) => ({
      text: index === 67 ? "keyword" : "key" + index,
      type: "function",
      replacementPrefix: "k",
    }));
    show(words);
    await frames(6);
    const before = geometry();
    const first = view.selectedLi;
    const port = view.scroller;
    const height = port.scrollHeight;
    const read = t.mock.method(view, "readUIPropsFromDOM");
    const size = t.mock.method(view, "renderSizingRow");
    const update = async (rows, prefix) => {
      list.changeItems(rows.map((item) => ({ ...item, replacementPrefix: prefix })));
      await frames(3);
      assert.ok(view.selectedLi === first, "retain the selected row");
      assert.equal(first.querySelector(".word").textContent, rows[0].text);
      assert.equal(first.querySelector(".character-match").textContent, prefix);
      assert.equal(first.getAttribute("aria-setsize"), String(rows.length));
      assert.equal(editorView.getInputElement().getAttribute("aria-activedescendant"), first.id);
      assert.equal(geometry().width, before.width);
      assert.equal(geometry().word, before.word);
    };
    await update(words.slice(-2), "ke");
    assert.equal(view.ol.children.length, 2);
    assert.equal(port.scrollHeight, port.clientHeight);
    await update(words.slice(-1), "keyw");
    await update(words, "k");
    assert.equal(read.mock.callCount(), 0);
    assert.equal(size.mock.callCount(), 0);
    assert.equal(port.scrollHeight, height);
    assert.deepEqual(geometry(), before);
    list.changeItems([{ ...words[0], leftLabel: "module" }]);
    await frames();
    assert.equal(read.mock.callCount(), 1);
    assert.equal(first.querySelector(".left-label").textContent, "module");
  });

  it("keeps the measured word offset when filtering removes shorter rows", async (t) => {
    const items = suggestions(6);
    items[0].text = "keyword_with_the_longest_name";
    show(items);
    await frames(6);
    const before = geometry();
    const marginLeft = view.uiProps.marginLeft;
    const fit = t.mock.method(view, "updateUIForChangedProps");
    list.changeItems(items.slice(0, 2));
    await frames();
    assert.equal(view.ol.children.length, 2);
    assert.equal(fit.mock.calls.at(-1).arguments[0].marginLeft, marginLeft);
    assert.equal(geometry().word, before.word);
    assert.ok(geometry().height < before.height);
    list.changeItems([{ ...items[0], leftLabel: "a considerably wider module name" }]);
    await frames();
    assert.equal(fit.mock.calls.at(-1).arguments[0].marginLeft, undefined);
    assert.notEqual(view.uiProps.marginLeft, marginLeft);
  });

  it("renders the final provider publication once and discards older detail measurements", async (t) => {
    show(suggestions(3));
    await frames(6);
    const write = t.mock.method(view, "renderItems");
    const measure = t.mock.method(view, "readUIPropsFromDOM");
    const prepare = t.mock.method(view, "prepareLayoutMeasurement");
    const first = suggestions(32);
    list.changeItems(first);
    list.replaceItem(first[0], { ...first[0], leftLabel: "Stale import" });
    list.changeItems(suggestions(25));
    const last = suggestions(18);
    last[0].text = "keywordFinal";
    list.changeItems(last);
    await frames();
    assert.equal(view.selectedLi.querySelector(".word").textContent, last[0].text);
    assert.equal(write.mock.callCount(), 1);
    assert.equal(prepare.mock.callCount(), 0);
    assert.equal(measure.mock.callCount(), 1);

    list.replaceItem(last[0], { ...last[0], leftLabel: "Current import" });
    list.replaceItem(last[16], { ...last[16], rightLabel: "Resolved module" });
    await frames();
    assert.equal(prepare.mock.callCount(), 1);
    assert.equal(measure.mock.callCount(), 2);
    assert.equal(view.selectedLi.querySelector(".left-label").textContent, "Current import");
    list.setSelectedIndex(16);
    await frames();
    assert.equal(view.selectedLi.querySelector(".right-label").textContent, "Resolved module");
  });

  it("measures a same-frame resolve once and reuses the highlighted runs while typing", async (t) => {
    show(suggestions(40));
    await frames();
    const word = view.selectedLi.querySelector(".word");
    const highlight = word.firstChild;
    const suffix = word.lastChild;
    const query = t.mock.method(lumine.tools.completionMatcher, "createQuery");
    const render = t.mock.method(view, "renderItem");
    const measure = t.mock.method(view, "readUIPropsFromDOM");
    const prepare = t.mock.method(view, "prepareLayoutMeasurement");
    const items = suggestions(40).map((item) => ({ ...item, replacementPrefix: "key" }));
    list.changeItems(items);
    list.replaceItem(items[0], { ...items[0], leftLabel: "Long resolved label" });
    list.replaceItem(items[19], { ...items[19], rightLabel: "deferred" });
    await frames();

    assert.equal(query.mock.calls.filter(({ arguments: [prefix] }) => prefix === "key").length, 1);
    assert.equal(render.mock.callCount(), 11);
    assert.equal(prepare.mock.callCount(), 0);
    assert.equal(measure.mock.callCount(), 1);
    assert.ok(word.firstChild === highlight && word.lastChild === suffix, "keep both runs");
    assert.equal(highlight.textContent, "key");
    assert.equal(suffix.textContent, "word0");
    assert.equal(view.selectedLi.querySelector(".left-label").textContent, "Long resolved label");
    assert.equal(view.ol.querySelector(".sizing-row"), null);
    list.setSelectedIndex(19);
    await frames();
    assert.equal(view.selectedLi.querySelector(".right-label").textContent, "deferred");
  });

  it("reuses columns for a growing prefix and remeasures changed or resized deferred rows", async (t) => {
    const items = suggestions(50);
    const provider = { getSuggestionDetailsOnSelect: () => null };
    items[0].provider = provider;
    items[49].displayText = "";
    items[49].text = "keyword_with_a_sufficiently_wide_name";
    show(items);
    await frames(6);
    const before = geometry();
    const size = t.mock.method(view, "renderSizingRow");
    const refresh = (prefix) =>
      list.changeItems(items.map((item) => ({ ...item, replacementPrefix: prefix })));
    refresh("ke");
    await frames();
    refresh("key");
    await frames();
    assert.equal(size.mock.callCount(), 0);
    assert.deepEqual(geometry(), before);
    assert.equal(view.selectedLi.querySelector(".character-match").textContent, "key");
    assert.equal(
      editorView.getInputElement().getAttribute("aria-activedescendant"),
      view.selectedLi.id,
    );
    delete items[49].displayText;
    refresh("keyw");
    await frames();
    assert.equal(size.mock.callCount(), 1);
    assert.ok(geometry().width > before.width);
    const height = view.uiProps.itemHeight;
    view.element.style.fontSize = "21px";
    refresh("keywo");
    await frames();
    assert.equal(size.mock.callCount(), 2);
    assert.notEqual(view.uiProps.itemHeight, height);
    list.setSelectedIndex(49);
    await frames();
    assert.equal(view.selectedLi.querySelector(".character-match").textContent, "keywo");
    assert.equal(view.selectedLi.querySelector(".left-label").textContent, items[49].leftLabel);
    list.changeItems(null);
    assert.equal(view.itemLayoutKeys.length, 0);
  });

  it("restores measured widths and the scroll range across Backspace and retyping", async (t) => {
    const words = (prefix) =>
      Array.from({ length: 12 }, (_, i) => ({
        text: prefix + "Option" + i,
        type: "variable",
        replacementPrefix: prefix,
      }));
    show(words("k"));
    await frames(6);
    const input = editorView.getInputElement();
    const anchor = geometry();
    const first = view.selectedLi;
    const refresh = async (prefix) => {
      list.changeItems(words(prefix));
      await frames(3);
      assert.ok(view.selectedLi === first, "keep the first option mounted");
      assert.equal(first.querySelector(".word").textContent, prefix + "Option0");
      assert.equal(first.querySelector(".character-match").textContent, prefix);
      assert.equal(input.getAttribute("aria-activedescendant"), first.id);
      assert.deepEqual(geometry(), anchor);
    };
    await refresh("ke");
    await refresh("key");
    const read = t.mock.method(view, "readUIPropsFromDOM");
    const size = t.mock.method(view, "renderSizingRow");
    await refresh("ke");
    await refresh("key");
    assert.equal(read.mock.callCount(), 0);
    assert.equal(size.mock.callCount(), 0);
    const wider = words("key");
    wider.push({
      ...wider[11],
      text: "keyOption12",
      leftLabel: "The only module label in this entire list",
    });
    const height = view.scroller.scrollHeight;
    list.changeItems(wider);
    await frames(3);
    assert.equal(read.mock.callCount(), 1);
    const wide = geometry();
    assert.ok(wide.width > anchor.width);
    assert.equal(view.scroller.scrollHeight, height + view.uiProps.itemHeight);
    await refresh("ke");
    assert.equal(read.mock.callCount(), 1);
    assert.equal(view.scroller.scrollHeight, height);
    assert.equal(first.getAttribute("aria-setsize"), "12");
    list.changeItems(wider.map((item) => ({ ...item })));
    await frames(3);
    assert.deepEqual(geometry(), wide);
    assert.equal(first.getAttribute("aria-setsize"), "13");
    assert.equal(view.scroller.scrollHeight, height + view.uiProps.itemHeight);
    assert.equal(size.mock.callCount(), 1);
    await refresh("ke");
    assert.equal(read.mock.callCount(), 1);
    list.setSelectedIndex(11);
    await frames(3);
    assert.equal(view.selectedLi.querySelector(".word").textContent, "keOption11");
    assert.equal(view.selectedLi.querySelector(".left-label").textContent, "");
  });

  it("refits the overlay when a cached label moves the word column without resizing", async (t) => {
    const words = (label) =>
      Array.from({ length: 12 }, (_, index) => ({
        text: "key" + index,
        replacementPrefix: "k",
        leftLabel: index === 11 ? label : undefined,
      }));
    show(words());
    await frames(6);
    const initial = geometry();
    const first = view.selectedLi;
    const overlay = view.element.closest("lumine-overlay");
    const read = t.mock.method(view, "readUIPropsFromDOM");
    const refit = t.mock.method(list, "refitOverlay");
    const refresh = async (label) => {
      list.changeItems(words(label));
      await frames();
      const current = geometry();
      assert.equal(current.width, initial.width);
      assert.equal(current.height, initial.height);
      assert.ok(current.left >= -1, "keep the popup inside the window");
      assert.equal(
        overlay.style.getPropertyValue("--overlay-margin-left"),
        view.element.style.marginLeft,
      );
      assert.ok(view.selectedLi === first, "retain the selected row");
      assert.equal(editorView.getInputElement().getAttribute("aria-activedescendant"), first.id);
      return current;
    };

    const margin = view.element.style.marginLeft;
    const labelled = await refresh("module");
    assert.notEqual(view.element.style.marginLeft, margin);
    assert.deepEqual(await refresh(), initial);
    assert.equal(view.element.style.marginLeft, margin);
    assert.deepEqual(await refresh("module"), labelled);
    assert.equal(read.mock.callCount(), 1);
    assert.equal(refit.mock.callCount(), 3);
    await refresh("module");
    assert.equal(refit.mock.callCount(), 3, "skip a refresh with unchanged alignment");
  });

  it("keeps a scrolled viewport when new results fall beyond the cap", async (t) => {
    lumine.config.set("autocomplete.maxSuggestions", 40);
    const items = suggestions(50).map(Object.freeze);
    show(items.slice(0, 40));
    await frames();
    const port = view.scroller;
    port.scrollTop = port.scrollHeight;
    await frames(6);
    const top = port.scrollTop;
    assert.ok(top > 0);
    const last = view.rowAt(39);
    const measure = t.mock.method(view, "readUIPropsFromDOM");
    const changed = t.mock.fn();
    const subscription = list.onDidChangeItems(changed);
    t.after(() => subscription.dispose());
    list.changeItems(items, { preserveSelection: true });
    await frames();
    assert.equal(changed.mock.callCount(), 1);
    assert.equal(list.items.length, 50);
    assert.equal(measure.mock.callCount(), 0);
    assert.equal(port.scrollTop, top);
    assert.ok(view.rowAt(39) === last, "retain the scrolled row");
    assert.equal(
      editorView.getInputElement().getAttribute("aria-activedescendant"),
      view.rowAt(0).id,
    );
    lumine.config.set("autocomplete.maxSuggestions", 50);
    list.setSelectedIndex(49);
    await frames();
    assert.equal(view.selectedLi.querySelector(".word").textContent, "keyword49");
  });

  it("refits the columns when a pinned suggestion gives way to a deferred result", async () => {
    lumine.config.set("autocomplete.maxSuggestions", 12);
    const items = suggestions(12);
    const choice = items[11];
    show(items);
    await frames();
    list.setSelectedIndex(11);
    const refreshed = suggestions(12);
    refreshed[11].leftLabel = "New module after refresh";
    list.changeItems([...refreshed, choice], { preserveSelection: true });
    await frames();
    assert.ok(list.getSelectedItem() === choice);
    list.setSelectedIndex(1);
    await frames();
    assert.ok(list.displayedItems[11] === refreshed[11]);
    assert.ok(!view.sizingRow, "remove the temporary row after unpinning");
    assert.equal(view.ol.style.tableLayout, "fixed");
    assert.equal(view.selectedLi.dataset.index, "1");
    assert.equal(
      editorView.getInputElement().getAttribute("aria-activedescendant"),
      view.selectedLi.id,
    );
    const width = geometry().word;
    list.setSelectedIndex(11);
    await frames();
    assert.equal(view.selectedLi.querySelector(".left-label").textContent, refreshed[11].leftLabel);
    assert.ok(Math.abs(geometry().word - width) <= 1);
  });

  it("reserves the capped scroll range before deferred rows render", async () => {
    lumine.config.set("autocomplete.maxSuggestions", 120);
    show(suggestions(250));
    await frames();
    const rowHeight = view.ol.firstChild.offsetHeight;
    const initialHeight = view.scroller.scrollHeight;
    const viewportHeight = view.scroller.clientHeight;
    assert.equal(view.ol.children.length, 11);
    assert.ok(Math.abs(initialHeight - 120 * rowHeight) < 0.5 * 10 ** -0);

    view.scroller.scrollTop = rowHeight;
    await frames(8);

    assert.equal(view.ol.children.length, 120);
    assert.equal(view.scroller.scrollHeight, initialHeight);
    assert.equal(view.scroller.clientHeight, viewportHeight);
    assert.equal(view.scroller.scrollTop, rowHeight);
  });

  it("reaches the last suggestion on the first scrollbar drag to the bottom", async () => {
    show(suggestions(200));
    await frames();
    assert.equal(view.ol.children.length, 11);
    const target = 200 * view.ol.firstChild.offsetHeight - view.scroller.clientHeight;
    view.scroller.scrollTop = view.scroller.scrollHeight - view.scroller.clientHeight;
    await frames(4);

    assert.equal(view.scroller.scrollTop, target);
    assert.equal(view.ol.lastChild.querySelector(".word").textContent, "keyword199");
    const viewport = view.scroller.getBoundingClientRect();
    const last = view.ol.lastChild.getBoundingClientRect();
    assert.ok(Math.abs(last.bottom - viewport.bottom) < 0.5 * 10 ** -0);
  });

  it("preserves the scroll range with fractional row heights", async () => {
    show(suggestions(120));
    view.element.style.fontSize = "15.25px";
    await frames();
    const rowHeight = view.ol.firstChild.getBoundingClientRect().height;
    const initialHeight = view.scroller.scrollHeight;
    assert.equal(initialHeight, Math.round(120 * rowHeight));
    assert.notEqual(rowHeight % 1, 0);
    view.scroller.scrollTop = 50;
    await frames(8);

    assert.equal(view.scroller.scrollHeight, initialHeight);
    assert.equal(view.scroller.scrollTop, 50);
  });

  it("does not render deferred completion rows when only documentation is scrolled", async () => {
    const items = suggestions();
    items[0].descriptionMarkdown = Array.from(
      { length: 40 },
      (_, index) => `Paragraph ${index}.`,
    ).join("\n\n");
    items[items.length - 1].text = "keyword_with_a_much_longer_name_than_the_visible_rows";
    show(items);
    await frames();
    const before = geometry();
    const rowCount = view.ol.childNodes.length;

    view.descriptionContent.scrollTop = 40;
    await frames(8);

    assert.ok(view.descriptionContent.scrollTop > 0);
    assert.equal(view.ol.childNodes.length, rowCount);
    assert.ok(Math.abs(geometry().width - before.width) < 0.5 * 10 ** -0);
  });

  it("keeps wheel input on overflowing suggestions and documentation but releases a short list", async (t) => {
    const received = t.mock.fn();
    editorView.addEventListener("wheel", received, { passive: true });
    t.after(() => editorView.removeEventListener("wheel", received));
    const wheel = (node) =>
      node.dispatchEvent(
        new WheelEvent("wheel", {
          bubbles: true,
          cancelable: true,
          deltaY: -120,
        }),
      );
    const items = suggestions();
    items[0].description = "More information.\n".repeat(80);
    show(items);
    await frames(6);
    for (const port of [view.scroller, view.descriptionContent]) {
      assert.ok(port.scrollHeight > port.clientHeight);
      assert.equal(getComputedStyle(port).overscrollBehaviorY, "contain");
      port.scrollTop = 0;
      wheel(port.firstElementChild ?? port);
      assert.equal(received.mock.callCount(), 0);
    }
    list.changeItems(suggestions(2));
    await frames(6);
    assert.equal(view.scroller.scrollHeight, view.scroller.clientHeight);
    assert.equal(getComputedStyle(view.scroller).overscrollBehaviorY, "auto");
    wheel(view.ol.firstElementChild);
    assert.equal(received.mock.callCount(), 1);
  });

  it("uses shared scrollbars for the mounted list and late documentation until dismissal", async () => {
    const items = suggestions();
    const tracks = () =>
      view.element.querySelectorAll(".lumine-scrollbar-overlay.is-gutter .vertical.is-scrollable");
    const waitForTracks = (count) =>
      globalThis.waitForFrames(
        () => {
          const current = tracks();
          return (
            current.length === count &&
            Array.from(current).every((track) => track.getBoundingClientRect().height > 0)
          );
        },
        { description: `${count} visible autocomplete scrollbars` },
      );

    show(items);
    await waitForTracks(1);
    assert.equal(view.scroller.closest("lumine-text-editor"), editorView);
    assert.equal(view.scroller.classList.contains("lumine-scrollport-gutter"), true);
    assert.equal(tracks().length, 1);

    list.replaceItem(items[0], { ...items[0], description: "Documentation.\n".repeat(80) });
    await waitForTracks(2);
    assert.equal(view.descriptionContent.classList.contains("lumine-scrollport-gutter"), true);
    assert.equal(tracks().length, 2);
    for (const track of tracks()) {
      const { top, height } = track.getBoundingClientRect();
      assert.ok(height > 0);
      assert.equal(getComputedStyle(track.querySelector(".scrollbar-thumb")).cursor, "default");
      for (const type of ["pointerdown", "pointerup"]) {
        track.dispatchEvent(new PointerEvent(type, { bubbles: true, clientY: top + height / 2 }));
      }
    }
    assert.ok(view.scroller.scrollTop > 0);
    assert.ok(view.descriptionContent.scrollTop > 0);
    assert.equal(list.getSelectedItem(), items[0]);

    list.setSelectedIndex(1);
    await waitForTracks(1);
    assert.equal(tracks().length, 1);
    list.hide();
    await frames();
    assert.equal(view.element.querySelector(".lumine-scrollbar-overlay"), null);
    assert.equal(view.scroller.classList.contains("lumine-scrollport"), false);
    assert.equal(view.descriptionContent.classList.contains("lumine-scrollport"), false);
    show(items);
    await waitForTracks(2);
    assert.equal(tracks().length, 2);
  });

  it("rebinds a delayed code block scrollbar without managing an embedded editor", async () => {
    const items = suggestions(2);
    let resolveBlock;
    items[0].descriptionMarkdown = "```js\nkeyword()\n```";
    items[0].descriptionCodeBlockRenderer = () =>
      new Promise((resolve) => (resolveBlock = resolve));
    items[1].descriptionMarkdown = "```js\nother()\n```";
    show(items);
    await frames(8);
    const original = view.descriptionContent.querySelector("pre");
    assert.equal(original.classList.contains("lumine-scrollport-gutter"), true);

    const replacement = document.createElement("pre");
    replacement.style.width = "180px";
    replacement.textContent = "keyword".repeat(120);
    resolveBlock(replacement);
    await frames();
    assert.equal(original.classList.contains("lumine-scrollport"), false);
    assert.equal(replacement.classList.contains("lumine-scrollport-gutter"), true);
    const track = view.element.querySelector(".lumine-scrollbar-overlay .horizontal.is-scrollable");
    assert.ok(track.getBoundingClientRect().width > 0);

    list.setSelectedIndex(1);
    await frames();
    assert.equal(replacement.classList.contains("lumine-scrollport"), false);
    const embedded = view.descriptionContent.querySelector("lumine-text-editor");
    assert.equal(embedded.classList.contains("lumine-scrollport"), false);
    assert.equal(embedded.querySelector(".lumine-scrollport"), null);
  });

  for (const count of [6, 30]) {
    it(`keeps a consistent icon gap without labels before and after details resolve (${count} rows)`, async () => {
      const words = ["page", "Page", "Passenger", "spacing", "prevailing", "accompanying"];
      const items = Array.from({ length: count }, (_, index) => ({
        text: words[index] || `buffer_word_${index}`,
        type: index < 2 ? "variable" : undefined,
        replacementPrefix: "k",
      }));
      const expectGap = (stage) => {
        for (const index of [0, 1]) {
          const row = view.ol.childNodes[index];
          const cell = row.querySelector(".icon-container");
          const icon = cell.querySelector(".icon").getBoundingClientRect();
          const word = row.querySelector(".word").getBoundingClientRect();
          const padding = parseFloat(getComputedStyle(cell).paddingRight);
          assert.ok(
            Math.abs(word.left - icon.right - padding) < 0.5 * 10 ** -0,
            `${stage}, row ${index}`,
          );
        }
        const wordPositions = Array.from(
          view.ol.children,
          (row) => row.querySelector(".word").getBoundingClientRect().left,
        );
        assert.ok(Math.max(...wordPositions) - Math.min(...wordPositions) < 1);
      };
      show(items);
      await frames();
      const before = geometry();
      expectGap("initial");

      list.replaceItem(items[0], { ...items[0], description: "Resolved page documentation." });
      await frames();

      expectGap("resolved");
      assert.ok(Math.abs(geometry().word - before.word) < 0.5 * 10 ** -0);
      assert.ok(Math.abs(geometry().width - before.width) < 0.5 * 10 ** -0);
    });
  }

  it("keeps a small icon gap when documentation makes the popup wider than its rows", async () => {
    const words = [
      "section",
      "Section",
      "sectional",
      "sections",
      "EffSectionWidth",
      "Inspection",
      "inspection",
    ];
    const items = words.map((text, index) => ({
      text,
      type: index < 2 ? "variable" : undefined,
      description: index === 0 ? "LongDocumentationWord".repeat(5) : undefined,
      replacementPrefix: "k",
    }));
    show(items);
    await frames();
    assert.ok(geometry().width > 450);
    view.setSelectedIndex(3);
    await frames();
    list.replaceItem(items[0], { ...items[0], description: "Resolved section documentation." });
    await frames();

    const row = view.ol.firstChild;
    const cell = row.querySelector(".icon-container");
    const icon = cell.querySelector(".icon").getBoundingClientRect();
    const word = row.querySelector(".word").getBoundingClientRect();
    assert.ok(
      Math.abs(word.left - icon.right - parseFloat(getComputedStyle(cell).paddingRight)) <
        0.5 * 10 ** -0,
    );
  });

  it("drops old label widths when pooled rows reopen with no labels", async () => {
    show([
      {
        text: "old",
        type: "variable",
        leftLabel: "Long previous annotation",
        replacementPrefix: "k",
      },
    ]);
    await frames();
    list.changeItems(null);
    list.hide();
    await frames();
    show([
      { text: "section", type: "variable", replacementPrefix: "k" },
      { text: "Section", type: "variable", replacementPrefix: "k" },
      { text: "sectional", replacementPrefix: "k" },
      { text: "sections", replacementPrefix: "k" },
    ]);
    await frames();

    const row = view.ol.firstChild;
    const cell = row.querySelector(".icon-container");
    const icon = cell.querySelector(".icon").getBoundingClientRect();
    const word = row.querySelector(".word").getBoundingClientRect();
    assert.ok(
      Math.abs(word.left - icon.right - parseFloat(getComputedStyle(cell).paddingRight)) <
        0.5 * 10 ** -0,
    );
    assert.equal(row.querySelector(".left-label").clientWidth, 0);
  });

  for (const count of [6, 30]) {
    it(`measures labels added after opening and after reopening (${count} rows)`, async () => {
      const items = suggestions(count).map(({ text, type, replacementPrefix }) => ({
        text,
        type,
        replacementPrefix,
      }));
      show(items);
      await frames();
      const resolved = { ...items[0], leftLabel: "Resolved variable type" };
      list.replaceItem(items[0], resolved);
      await frames();

      const label = view.ol.firstChild.querySelector(".left-label");
      assert.ok(label.clientWidth > 60);
      const labelWidth = label.clientWidth;
      const measured = geometry();
      assert.ok(
        view.ol.firstChild.querySelector(".word").getBoundingClientRect().left >=
          label.getBoundingClientRect().right,
      );

      list.hide();
      await frames();
      show([resolved, ...items.slice(1)]);
      await frames();

      assert.ok(
        Math.abs(view.ol.firstChild.querySelector(".left-label").clientWidth - labelWidth) <
          0.5 * 10 ** -0,
      );
      assert.ok(Math.abs(geometry().width - measured.width) < 0.5 * 10 ** -0);
      assert.ok(Math.abs(geometry().word - measured.word) < 0.5 * 10 ** -0);
    });
  }

  it("reserves columns for icons and labels that occur only in deferred rows", async () => {
    const items = suggestions().map(({ text, replacementPrefix }) => ({ text, replacementPrefix }));
    items[items.length - 1] = {
      ...items[items.length - 1],
      type: "function",
      leftLabel: "Auto-import",
      rightLabel: "later_module",
    };
    show(items);
    await frames();
    const before = geometry();
    assert.equal(view.ol.querySelector(".sizing-row"), null);
    view.scroller.scrollTop = view.ol.firstChild.offsetHeight;
    await frames(8);

    const row = view.ol.lastChild;
    const icon = row.querySelector(".icon").getBoundingClientRect();
    const label = row.querySelector(".left-label").getBoundingClientRect();
    assert.ok(row.querySelector(".left-label").clientWidth > 30);
    assert.ok(row.querySelector(".right-label").clientWidth > 30);
    assert.ok(icon.right <= label.left + 1);
    assert.ok(Math.abs(geometry().width - before.width) < 0.5 * 10 ** -0);
    assert.ok(Math.abs(geometry().word - before.word) < 0.5 * 10 ** -0);
  });

  it("never inserts another suggestion's documentation while opening", async () => {
    view = list.suggestionListElement;
    await frames();
    const items = suggestions(2);
    items[0].descriptionMarkdown = "Selected documentation.\n\n```python\nk = 1\n```";
    items[1].descriptionMarkdown = "UNSELECTED_DOCUMENTATION ".repeat(40);
    const inserted = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        inserted.push(...Array.from(record.addedNodes, (node) => node.textContent));
      }
    });
    observer.observe(view.descriptionContent, { childList: true });
    try {
      show(items);
      await frames(8);

      assert.ok(!inserted.join("\n").includes("UNSELECTED_DOCUMENTATION"));
      assert.ok(view.descriptionContent.textContent.includes("Selected documentation."));
    } finally {
      observer.disconnect();
    }
  });

  it("renders equations only in the selected documentation and keeps links and code renderers", async (t) => {
    const items = suggestions(3);
    items[0].description = "Literal $y$";
    items[1].descriptionMarkdown = [
      "[Docs](https://example.com/doc) $x^2$ and `$literal$`.",
      "",
      "~~~math",
      "\\frac{a}{b}",
      "~~~",
      "",
      "~~~python",
      "signature()",
      "~~~",
      "<script>throw 1</script>",
    ].join("\n");
    items[1].descriptionMoreURL = "https://example.com/more";
    items[1].descriptionCodeBlockRenderer = t.mock.fn(({ text }) => {
      const pre = document.createElement("pre");
      pre.textContent = text;
      return pre;
    });
    items[2].descriptionMarkdown = "$never$";
    const batch = t.mock.method(lumine.tools.math, "renderBatch");
    show(items);
    // Measure the fitted popup. The editor publishes its clamped anchor
    // separately from the table's column widths and negative left margin.
    await globalThis.waitForFrames(
      () => {
        const overlay = view.element.closest("lumine-overlay");
        return (
          overlay?.dataset.overlayPosition &&
          !view.element.hasAttribute("data-render-pending") &&
          getComputedStyle(view.element).visibility === "visible" &&
          view.ol.style.tableLayout === "fixed" &&
          view.ol.querySelector(".word-container")?.offsetWidth > 0 &&
          view.element.style.marginLeft &&
          overlay.style.getPropertyValue("--overlay-margin-left") ===
            view.element.style.marginLeft &&
          view.element.getBoundingClientRect().left >= -1
        );
      },
      { description: "measured completion columns and applied overlay margin" },
    );
    const before = geometry();
    assert.equal(view.descriptionContent.textContent, "Literal $y$");
    assert.equal(batch.mock.callCount(), 0);

    const content = view.descriptionContent;
    const samples = [];
    const observer = new MutationObserver(() => {
      if (!content.querySelector(".lumine-math-display svg path")) return;
      observer.disconnect();
      samples.push(geometry());
    });
    observer.observe(content, { childList: true });
    try {
      list.setSelectedIndex(1);
      await globalThis.waitForFrames(() => samples.length, {
        description: "the selected description to finish typesetting",
      });
      samples.push(geometry());
      await frames(1);
      samples.push(geometry());
    } finally {
      observer.disconnect();
    }
    assert.ok(content.querySelector(".lumine-math-inline svg path"));
    assert.equal(content.querySelector("script, [data-mjx-error]"), null);
    assert.equal(content.querySelector("code").textContent, "$literal$");
    assert.equal(content.querySelector("a").href, "https://example.com/doc");
    assert.equal(view.descriptionMoreLink.href, "https://example.com/more");
    assert.equal(content.querySelector("pre").textContent, "signature()");
    assert.equal(items[1].descriptionCodeBlockRenderer.mock.callCount(), 1);
    assert.equal(batch.mock.callCount(), 1);
    assert.deepEqual(
      batch.mock.calls[0].arguments[0].map(({ tex }) => tex),
      ["x^2", "\\frac{a}{b}"],
    );
    const details = JSON.stringify({ before, samples });
    for (const sample of samples) {
      assert.ok(Math.abs(sample.left - before.left) <= 1, details);
      assert.ok(Math.abs(sample.word - before.word) <= 1, details);
      assert.ok(Math.abs(sample.width - before.width) <= 1, details);
    }
  });

  it("withdraws pending equations on selection, detail replacement and hiding, then resumes on remount", async (t) => {
    const pending = [];
    t.mock.method(lumine.tools.markdown, "renderAsync", (source, { signal }) => {
      const { promise, resolve } = Promise.withResolvers();
      pending.push({ source, signal, resolve });
      return promise;
    });
    const items = suggestions(3);
    items[0].descriptionMarkdown = "$a$";
    items[1].descriptionMarkdown = "$b$";
    items[2].provider = { getSuggestionDetailsOnSelect() {} };
    view = list.suggestionListElement;
    list.changeItems(items);
    await frames(2);
    assert.equal(pending.length, 0);
    list.show(editor, { prefix: "k" });
    await globalThis.waitForFrames(() => pending.length === 1);
    assert.equal(pending[0].source, "$a$");
    list.setSelectedIndex(2);
    assert.equal(pending[0].signal.aborted, true);
    assert.equal(view.descriptionContainer.inert, true);
    list.setSelectedIndex(1);
    await globalThis.waitForFrames(() => pending.length === 2);
    assert.equal(pending[1].source, "$b$");
    const newer = { ...items[1], descriptionMarkdown: "$c$" };
    list.replaceItem(items[1], newer);
    assert.equal(pending[1].signal.aborted, true);
    await globalThis.waitForFrames(() => pending.length === 3);
    list.replaceItem(newer, { ...newer });
    await frames(2);
    assert.equal(pending.length, 3);
    assert.equal(pending[2].signal.aborted, false);
    list.hide();
    assert.equal(pending[2].signal.aborted, true);
    list.show(editor, { prefix: "k" });
    await globalThis.waitForFrames(() => pending.length === 4);
    assert.equal(pending[3].source, "$c$");
    pending[3].resolve("<b>current</b>");
    await globalThis.waitForFrames(() => view.descriptionContent.querySelector("b"));
    for (const previous of pending.slice(0, 3)) previous.resolve("<b>stale</b>");
    await frames(2);
    assert.equal(view.descriptionContent.textContent, "current");
  });

  it("uses the editor font throughout a provider-rendered documentation code block", async () => {
    const items = suggestions(1);
    items[0].descriptionMarkdown = "```python\ndef section(...) -> Section\n```";
    items[0].descriptionCodeBlockRenderer = async ({ text }) => {
      const pre = document.createElement("pre");
      const code = document.createElement("code");
      const span = document.createElement("span");
      span.className = "syntax--source syntax--python";
      span.textContent = text;
      code.appendChild(span);
      pre.appendChild(code);
      return pre;
    };
    show(items);
    view.element.style.setProperty("--editor-font-size", "18px");
    view.element.style.setProperty("--editor-font-family", "monospace");
    await frames();
    const pre = view.descriptionContent.querySelector("pre");
    assert.notEqual(pre, null);
    assert.equal(getComputedStyle(pre).fontSize, "18px");
    assert.equal(getComputedStyle(pre.querySelector("code")).fontSize, "18px");
    assert.equal(getComputedStyle(pre.querySelector("span")).fontSize, "18px");
    assert.equal(getComputedStyle(pre.querySelector("code")).fontFamily, "monospace");
  });

  it("preserves the embedded code editor when unchanged documentation is measured again", async () => {
    const items = suggestions(2);
    items[0].descriptionMarkdown = "Selected documentation.\n\n```python\nk = 1\n```";
    show(items);
    await frames(8);
    const codeElement = view.descriptionContent.querySelector("lumine-text-editor");
    assert.notEqual(codeElement, null);
    const codeEditor = codeElement.getModel();

    lumine.views.readDocument(() => view.readUIPropsFromDOM());
    await frames();

    assert.equal(view.descriptionContent.querySelector("lumine-text-editor"), codeElement);
    assert.equal(codeEditor.isDestroyed(), false);
  });

  it("removes old deferred rows and resets scrolling when the list is replaced", async () => {
    show(suggestions(40));
    await frames();
    view.scroller.scrollTop = view.ol.firstChild.offsetHeight;
    await frames(8);
    assert.equal(view.ol.childNodes.length, 40);
    view.scroller.scrollTop = 200;
    await frames(2);

    const items = suggestions(30).map((item) => ({ ...item, text: `new_${item.text}` }));
    show(items);
    await frames();

    assert.equal(view.scroller.scrollTop, 0);
    assert.equal(view.ol.childNodes.length, 11);
    assert.ok(!view.ol.textContent.includes("keyword11"));
    assert.equal(view.ol.firstChild.classList.contains("selected"), true);
  });

  it("renders a preselected deferred row before the popup is shown", async () => {
    const items = suggestions();
    items[20].preselect = true;
    items[20].description = "Preselected documentation.";
    show(items);
    await frames();

    assert.equal(view.selectedIndex, 20);
    assert.notEqual(view.ol.childNodes[20], undefined);
    assert.equal(view.ol.childNodes[20]?.classList.contains("selected"), true);
    assert.equal(view.descriptionContent.textContent, "Preselected documentation.");
  });

  it("keeps row indexes when deferred selection is queued before layout measurement", async () => {
    show(suggestions());
    await frames();
    const items = suggestions().map((item) => ({ ...item, text: `new_${item.text}` }));
    list.changeItems(items);
    view.setSelectedIndex(11);
    await frames(8);

    assert.equal(view.ol.childNodes.length, items.length);
    assert.equal(view.ol.querySelector(".sizing-row"), null);
    assert.deepEqual(
      Array.from(view.ol.children, (row) => row.querySelector(".word").textContent),
      items.map((item) => item.text),
    );
    assert.equal(view.ol.childNodes[11].classList.contains("selected"), true);
  });

  it("opens with stable geometry across browser frames with markdown code blocks", async () => {
    const items = suggestions();
    items[0].descriptionMarkdown = "Selected documentation.\n\n```python\nk = 1\n```";
    const samples = [];
    let frame;
    const sample = () => {
      if (view?.element.isConnected && view.ol.childNodes.length) samples.push(geometry());
      frame = requestAnimationFrame(sample);
    };
    frame = requestAnimationFrame(sample);
    try {
      show(items);
      await frames(12);

      assert.ok(samples.length > 1);
      for (const prop of ["width", "height", "left", "word"]) {
        const values = samples.map((entry) => entry[prop]);
        assert.ok(Math.max(...values) - Math.min(...values) <= 1, prop);
      }
    } finally {
      cancelAnimationFrame(frame);
    }
  });

  it("selects on middle click without entering autoscroll or confirming", async () => {
    const items = suggestions(2);
    items[1].description = "Middle-click selection.";
    show(items);
    await frames();
    const row = view.ol.childNodes[1];
    const target = row.querySelector(".word");
    const down = new MouseEvent("mousedown", {
      button: 1,
      bubbles: true,
      cancelable: true,
    });
    const up = new MouseEvent("mouseup", {
      button: 1,
      bubbles: true,
      cancelable: true,
    });
    target.dispatchEvent(down);
    target.dispatchEvent(up);
    await frames();

    assert.equal(down.defaultPrevented, true);
    assert.equal(up.defaultPrevented, true);
    assert.equal(view.selectedIndex, 1);
    assert.equal(row.classList.contains("selected"), true);
    assert.equal(view.descriptionContent.textContent, "Middle-click selection.");
    assert.equal(list.isActive(), true);
    assert.equal(editor.getText(), "k");
  });

  it("also suppresses middle-button autoscroll on empty list space", async () => {
    show(suggestions(2));
    await frames();
    const down = new MouseEvent("mousedown", {
      button: 1,
      bubbles: true,
      cancelable: true,
    });
    view.scroller.dispatchEvent(down);

    assert.equal(down.defaultPrevented, true);
    assert.equal(view.selectedIndex, 0);
    assert.equal(list.isActive(), true);
    assert.equal(editor.getText(), "k");
  });

  it("does not select or confirm a suggestion on right click", async () => {
    show(suggestions(2));
    await frames();
    const target = view.ol.childNodes[1].querySelector(".word");
    for (const type of ["mousedown", "mouseup"]) {
      target.dispatchEvent(new MouseEvent(type, { button: 2, bubbles: true, cancelable: true }));
    }
    await frames();

    assert.equal(view.selectedIndex, 0);
    assert.equal(list.isActive(), true);
    assert.equal(editor.getText(), "k");
  });
});
