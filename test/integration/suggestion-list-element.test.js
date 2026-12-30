const { describe, beforeEach, afterEach, it, mock } = require("node:test");
const assert = require("node:assert/strict");
beforeEach(require("../../spec/spec-helper").prepare);
const SuggestionListElement = require("../../lib/suggestion-list-element");
const SuggestionList = require("../../lib/suggestion-list");
const { conditionPromise } = require("../../spec/spec-helper");

const fragmentToHtml = (fragment) => {
  const el = document.createElement("span");
  el.appendChild(fragment.cloneNode(true));
  return el.innerHTML;
};

describe("Suggestion List Element", () => {
  let [suggestionListElement] = [];
  let list;

  const attachList = () => {
    suggestionListElement.dispose();
    list = new SuggestionList();
    list.initialize();
    suggestionListElement = list.suggestionListElement;
    globalThis.attachToDOM(suggestionListElement.element);
  };

  const itemsWith = (count, prefix = "item") =>
    Array.from({ length: count }, (_, index) => ({ text: `${prefix}${index}` }));

  beforeEach(async () => {
    const textGrammarPackage = await lumine.packages.activatePackage("language-text");
    await textGrammarPackage.resourceLoadPromise;
    suggestionListElement = new SuggestionListElement();
  });

  afterEach(() => {
    if (list) list.dispose();
    else suggestionListElement?.dispose();
    list = null;
    suggestionListElement = null;
  });

  describe("renderItem", () => {
    beforeEach(() => globalThis.attachToDOM(suggestionListElement.element));

    it("HTML escapes displayText", () => {
      let suggestion = { text: "Animal<Cat>" };
      suggestionListElement.renderItem(suggestion);
      assert.ok(suggestionListElement.selectedLi.innerHTML.includes("Animal&lt;Cat&gt;"));

      suggestion = { text: "Animal<Cat>", displayText: "Animal<Cat>" };
      suggestionListElement.renderItem(suggestion);
      assert.ok(suggestionListElement.selectedLi.innerHTML.includes("Animal&lt;Cat&gt;"));

      suggestion = { snippet: "Animal<Cat>", displayText: "Animal<Cat>" };
      suggestionListElement.renderItem(suggestion);
      assert.ok(suggestionListElement.selectedLi.innerHTML.includes("Animal&lt;Cat&gt;"));
    });

    it("HTML escapes snippets", () => {
      let suggestion = { snippet: "Animal<Cat>(${1:omg<wow>}, ${2:ok<yeah>})" };
      suggestionListElement.renderItem(suggestion);
      assert.ok(suggestionListElement.selectedLi.innerHTML.includes("Animal&lt;Cat&gt;"));
      assert.ok(suggestionListElement.selectedLi.innerHTML.includes("omg&lt;wow&gt;"));
      assert.ok(suggestionListElement.selectedLi.innerHTML.includes("ok&lt;yeah&gt;"));

      suggestion = {
        snippet: "Animal<Cat>(${1:omg<wow>}, ${2:ok<yeah>})",
        displayText: "Animal<Cat>(omg<wow>, ok<yeah>)",
      };
      suggestionListElement.renderItem(suggestion);
      assert.ok(suggestionListElement.selectedLi.innerHTML.includes("Animal&lt;Cat&gt;"));
      assert.ok(suggestionListElement.selectedLi.innerHTML.includes("omg&lt;wow&gt;"));
      assert.ok(suggestionListElement.selectedLi.innerHTML.includes("ok&lt;yeah&gt;"));
    });

    it("renders a letter icon for types that only exist on Object.prototype", () => {
      // "constructor" resolves through the prototype of the icon-class map, so
      // a truthiness check set the class name to the source of Object itself.
      suggestionListElement.renderItem({ text: "Thing", type: "constructor" });
      const icon = suggestionListElement.selectedLi.querySelector(".icon");
      assert.equal(icon.classList.contains("constructor"), true);
      assert.ok(!icon.innerHTML.includes("native code"));
      const letter = icon.querySelector(".icon-letter");
      assert.notEqual(letter, null);
      assert.equal(letter.textContent, "c");
    });

    it("still maps the types that do have an icon class", () => {
      suggestionListElement.renderItem({ text: "Thing", type: "snippet" });
      const icon = suggestionListElement.selectedLi.querySelector(".icon");
      assert.notEqual(icon.querySelector(".icon-move-right"), null);
    });

    it("keeps unchanged generated icons and labels and always clears replaced markup", () => {
      const item = { type: "variable", text: "value", leftLabel: "module", rightLabel: "local" };
      const row = suggestionListElement.renderItem(item);
      const icon = () => row.querySelector(".icon-container").firstElementChild;
      const label = row.querySelector(".left-label");
      const originalIcon = icon(),
        originalText = label.firstChild;
      suggestionListElement.renderItem({ ...item, text: "valueNext" });
      assert.ok(icon() === originalIcon);
      assert.ok(label.firstChild === originalText);
      assert.equal(row.querySelector(".word").textContent, "valueNext");
      suggestionListElement.renderItem({
        ...item,
        iconHTML: "<b>v</b>",
        leftLabelHTML: "<i>module</i>",
      });
      assert.ok(icon().querySelector("b"));
      assert.ok(label.querySelector("i"));
      suggestionListElement.renderItem(item);
      assert.ok(!icon().querySelector("b"));
      assert.ok(icon().querySelector(".icon-letter"));
      assert.ok(!label.firstElementChild);
      assert.equal(label.textContent, "module");
      suggestionListElement.renderItem({ ...item, iconHTML: false });
      assert.ok(!icon());
      suggestionListElement.renderItem({ ...item, type: "function" });
      assert.equal(icon().textContent, "f");
    });

    it("updates the original cells even when provider markup repeats their classes", () => {
      const item = {
        text: "read",
        displayTextDetail: "(file)",
        iconHTML: '<b class="word">icon</b>',
        leftLabelHTML: '<i class="word-detail">module</i><b class="right-label">name</b>',
        rightLabel: "source",
      };
      const row = suggestionListElement.renderItem(item);
      suggestionListElement.renderItem({ ...item, text: "readFile", rightLabel: "local" });
      assert.equal(row.querySelector(".icon-container b").textContent, "icon");
      assert.equal(row.querySelector(".left-label i").textContent, "module");
      assert.equal(row.querySelector(".left-label b").textContent, "name");
      assert.equal(row.querySelector(".word-container .word").textContent, "readFile");
      assert.equal(row.querySelector(".word-container .word-detail").textContent, "(file)");
      assert.equal(row.querySelector(":scope > .right-label").textContent, "local");
    });

    it("renders the label detail after the word", () => {
      suggestionListElement.renderItem({ text: "readFile", displayTextDetail: "(path: string)" });
      const container = suggestionListElement.selectedLi.querySelector(".word-container");
      assert.equal(container.querySelector(".word").textContent, "readFile");
      assert.equal(container.querySelector(".word-detail").textContent, "(path: string)");
      // The word span is rebuilt on every render; the detail must survive it.
      assert.equal(
        container.querySelector(".word").nextElementSibling,
        container.querySelector(".word-detail"),
      );
    });

    it("empties the label detail when a suggestion has none", () => {
      suggestionListElement.renderItem({ text: "readFile", displayTextDetail: "(path: string)" });
      suggestionListElement.renderItem({ text: "readFile" });
      assert.equal(suggestionListElement.selectedLi.querySelector(".word-detail").textContent, "");
    });

    it("HTML escapes the label detail", () => {
      suggestionListElement.renderItem({ text: "get", displayTextDetail: "(): Animal<Cat>" });
      assert.ok(
        suggestionListElement.selectedLi
          .querySelector(".word-detail")
          .innerHTML.includes("Animal&lt;Cat&gt;"),
      );
    });

    it("starts on the entry a provider preselected", () => {
      attachList();
      list.changeItems([{ text: "first" }, { text: "second", preselect: true }, { text: "third" }]);
      assert.equal(suggestionListElement.selectedIndex, 1);
      // Still the default selection: the user has not moved yet, so
      // confirm-if-non-default must not treat this as a deliberate choice.
      assert.equal(suggestionListElement.nonDefaultIndex, false);
    });

    it("starts on the first entry when none is preselected", () => {
      attachList();
      list.changeItems([{ text: "first" }, { text: "second" }]);
      assert.equal(suggestionListElement.selectedIndex, 0);
    });

    it("reuses pooled list items instead of building new ones", () => {
      suggestionListElement.renderItem({ text: "one" }, 0);
      const li = suggestionListElement.ol.childNodes[0];

      suggestionListElement.returnItemsToPool(0);
      assert.equal(suggestionListElement.nodePool.length, 1);

      // The pool exists to keep the list from allocating a row per keystroke;
      // a misspelled read of it made every render build fresh nodes and let
      // the pool grow without bound.
      suggestionListElement.renderItem({ text: "two" }, 0);
      assert.equal(suggestionListElement.ol.childNodes[0], li);
      assert.equal(suggestionListElement.nodePool.length, 0);
    });

    it("HTML escapes labels", () => {
      let suggestion = { text: "something", leftLabel: "Animal<Cat>", rightLabel: "Animal<Dog>" };
      suggestionListElement.renderItem(suggestion);
      assert.ok(
        suggestionListElement.selectedLi
          .querySelector(".left-label")
          .innerHTML.includes("Animal&lt;Cat&gt;"),
      );
      return assert.ok(
        suggestionListElement.selectedLi
          .querySelector(".right-label")
          .innerHTML.includes("Animal&lt;Dog&gt;"),
      );
    });
  });

  describe("deferred rendering", () => {
    beforeEach(() => {
      attachList();
      suggestionListElement.maxVisibleSuggestions = 2;
    });

    it("caps the list and selects from the same capped list", () => {
      lumine.config.set("autocomplete.maxSuggestions", 3);
      const items = itemsWith(10);
      list.changeItems(items);

      assert.equal(suggestionListElement.visibleItems().length, 3);
      list.setSelectedIndex(5);
      assert.equal(list.getSelectedItem(), items[0]);
      list.setSelectedIndex(2);
      assert.equal(list.getSelectedItem(), items[2]);
    });

    it("shows resolved documentation for a selected item retained beyond the cap", () => {
      lumine.config.set("autocomplete.maxSuggestions", 2);
      const first = { text: "alpha" };
      const choice = { text: "alpine" };
      list.changeItems([first, choice]);
      list.setSelectedIndex(1);
      list.changeItems(
        [
          { text: "aardvark" },
          { text: "atlas", description: "Atlas", descriptionMoreURL: "https://example.com/atlas" },
          first,
          choice,
        ],
        { preserveSelection: true },
      );

      assert.equal(list.getSelectedItem(), choice);
      assert.equal(suggestionListElement.descriptionContent.textContent, "");

      list.replaceItem(choice, {
        ...choice,
        description: "Alpine",
        descriptionMoreURL: "https://example.com/alpine",
      });
      assert.equal(suggestionListElement.descriptionContent.textContent, "Alpine");
      assert.equal(suggestionListElement.descriptionMoreLink.href, "https://example.com/alpine");
    });

    it("exposes the cap as a setting", () => {
      const { configSchema } = require("../../package.json");
      assert.equal(configSchema.maxSuggestions.default, 200);
      assert.equal(configSchema.maxSuggestions.minimum, 1);
    });

    it("renders the deferred rows when the selection lands on the first of them", () => {
      list.changeItems(itemsWith(5));
      // Rows 0 through `maxVisibleSuggestions` are rendered eagerly; the rest
      // wait for a scroll or a selection.
      assert.equal(suggestionListElement.ol.childNodes.length, 3);

      // Exactly `maxVisibleSuggestions + 1` is the first unrendered row, so a
      // strict `>` here left the selection with no node to highlight.
      suggestionListElement.setSelectedIndex(3);
      assert.equal(suggestionListElement.ol.childNodes.length, 5);
      assert.equal(suggestionListElement.ol.childNodes[3].classList.contains("selected"), true);
    });

    it("renders the deferred rows a chunk at a time", () => {
      list.changeItems(itemsWith(120));
      assert.equal(suggestionListElement.ol.childNodes.length, 3);

      suggestionListElement.renderExtraItems();
      // One frame's worth. Writing all 117 remaining rows in the frame the
      // user scrolled in is what this avoids.
      assert.equal(suggestionListElement.ol.childNodes.length, 53);
      assert.equal(suggestionListElement.extraItems.length, 67);
    });

    it("leaves prefetch to one frame loop while wheel steps stay inside the rendered rows", async () => {
      list.changeItems(itemsWith(200));
      const view = suggestionListElement;
      view.uiProps.itemHeight = 24;
      view.fillScrolledViewport(12);
      assert.equal(view.ol.children.length, 53);
      view.fillScrolledViewport(24);
      view.fillScrolledViewport(48);
      assert.equal(view.ol.children.length, 53);
      assert.equal(view.extraItemsFrame.pending, true);
      await conditionPromise(() => view.extraItems == null);
      assert.equal(view.ol.children.length, 200);
    });

    it("keeps rendering until every deferred row exists", async () => {
      list.changeItems(itemsWith(120));

      suggestionListElement.renderExtraItems();
      await conditionPromise(() => suggestionListElement.extraItems == null);
      assert.equal(suggestionListElement.ol.childNodes.length, 120);
    });

    it("renders far enough to reach a selection beyond the first chunk", () => {
      list.changeItems(itemsWith(120));

      // A page-down or an end key jumps past a chunk boundary, and
      // `renderSelectedItem` runs before the next frame arrives.
      suggestionListElement.setSelectedIndex(119);
      assert.equal(suggestionListElement.ol.childNodes.length, 120);
      assert.equal(suggestionListElement.ol.childNodes[119].classList.contains("selected"), true);
    });

    it("cancels the queued frame when a jump finishes the latest list synchronously", () => {
      list.changeItems(itemsWith(120));
      suggestionListElement.renderExtraItems();
      assert.equal(suggestionListElement.extraItemsFrame.pending, true);

      suggestionListElement.setSelectedIndex(119);

      assert.equal(suggestionListElement.ol.children.length, 120);
      assert.equal(suggestionListElement.extraItemsFrame.pending, false);
    });

    it("drops the pending tail when the list is replaced", () => {
      list.changeItems(itemsWith(120));
      suggestionListElement.renderExtraItems();
      assert.equal(suggestionListElement.extraItemsFrame.pending, true);

      list.changeItems(itemsWith(4));
      assert.equal(suggestionListElement.extraItemsFrame.pending, false);
      assert.equal(suggestionListElement.extraItems.length, 1);
    });

    describe("scroll range", () => {
      beforeEach(() => {
        // Keep these checks independent of which package activated its styles
        // earlier in the suite. The browser still measures the actual rows.
        suggestionListElement.scroller.style.overflowY = "auto";
        suggestionListElement.ol.style.margin = "0";
        suggestionListElement.ol.style.padding = "0";
        // Core's generic popover list scrolls its ol at 200px. Autocomplete's
        // table leaves scrolling to its outer scroller instead.
        suggestionListElement.ol.style.maxHeight = "none";
        suggestionListElement.ol.style.overflow = "visible";
      });

      const expectedHeight = (count) => {
        const rowHeight = suggestionListElement.ol.firstChild.offsetHeight;
        assert.ok(rowHeight > 0);
        return count * rowHeight;
      };

      it("reaches the capped last item with End without extending the scroll range", () => {
        lumine.config.set("autocomplete.maxSuggestions", 7);
        list.changeItems(itemsWith(120));
        const height = expectedHeight(7);
        assert.equal(suggestionListElement.scroller.scrollHeight, height);

        suggestionListElement.moveSelectionToBottom();

        assert.equal(suggestionListElement.selectedLi.dataset.index, "6");
        assert.equal(suggestionListElement.selectedLi.classList.contains("selected"), true);
        assert.equal(suggestionListElement.getSelectedItem(), suggestionListElement.model.items[6]);
        assert.equal(suggestionListElement.scroller.scrollHeight, height);
        assert.equal(
          suggestionListElement.scroller.scrollTop,
          height - suggestionListElement.scroller.clientHeight,
        );
      });

      it("keeps page navigation and Home usable while the tail is deferred", () => {
        list.changeItems(itemsWith(120));
        const height = expectedHeight(120);

        suggestionListElement.moveSelectionPageDown();
        suggestionListElement.moveSelectionPageDown();

        assert.equal(suggestionListElement.selectedLi.dataset.index, "4");
        assert.equal(suggestionListElement.selectedLi.classList.contains("selected"), true);
        assert.equal(suggestionListElement.scroller.scrollHeight, height);
        assert.ok(suggestionListElement.scroller.scrollTop > 0);

        suggestionListElement.moveSelectionPageUp();
        assert.equal(suggestionListElement.selectedLi.dataset.index, "2");
        suggestionListElement.moveSelectionToTop();
        assert.equal(suggestionListElement.selectedLi.dataset.index, "0");
        assert.equal(suggestionListElement.scroller.scrollTop, 0);
        assert.equal(suggestionListElement.scroller.scrollHeight, height);
      });

      it("replaces the previous scroll range when a pending list becomes shorter", () => {
        list.changeItems(itemsWith(120));
        suggestionListElement.moveSelectionPageDown();
        suggestionListElement.moveSelectionPageDown();
        assert.equal(suggestionListElement.extraItemsFrame.pending, true);
        assert.ok(suggestionListElement.scroller.scrollTop > 0);

        list.changeItems(itemsWith(4));

        assert.equal(suggestionListElement.extraItemsFrame.pending, false);
        assert.equal(suggestionListElement.scroller.scrollTop, 0);
        assert.equal(suggestionListElement.scroller.scrollHeight, expectedHeight(4));
        assert.equal(suggestionListElement.ol.children.length, 3);
      });

      it("keeps a replacement list deferred after repeated rendering requests in one frame", async () => {
        list.changeItems(itemsWith(120));
        suggestionListElement.scroller.scrollTop = suggestionListElement.ol.firstChild.offsetHeight;
        // Both requests arrive before the browser runs the next frame, as can
        // happen when scrolling and changing selection together.
        suggestionListElement.renderExtraItems();
        suggestionListElement.renderExtraItems();

        list.changeItems(itemsWith(40, "new_item"));
        for (let frame = 0; frame < 4; frame++) await new Promise(requestAnimationFrame);

        assert.equal(suggestionListElement.ol.children.length, 3);
        assert.deepEqual(
          Array.from(
            suggestionListElement.ol.children,
            (row) => row.querySelector(".word").textContent,
          ),
          ["new_item0", "new_item1", "new_item2"],
        );
        assert.equal(suggestionListElement.scroller.scrollTop, 0);
        assert.equal(suggestionListElement.scroller.scrollHeight, expectedHeight(40));
      });

      it("removes the previous scroll range when the list becomes empty", () => {
        list.changeItems(itemsWith(120));
        suggestionListElement.renderExtraItems();
        assert.equal(suggestionListElement.extraItemsFrame.pending, true);

        list.changeItems([]);

        assert.equal(suggestionListElement.extraItemsFrame.pending, false);
        assert.equal(suggestionListElement.ol.children.length, 0);
        assert.equal(suggestionListElement.scroller.scrollHeight, 0);
        assert.equal(suggestionListElement.scroller.scrollTop, 0);
      });

      it("does not leave a scrollbar after refreshing to a list that fits", () => {
        list.changeItems(itemsWith(120));

        list.changeItems(itemsWith(2));

        assert.equal(suggestionListElement.scroller.scrollHeight, expectedHeight(2));
        assert.equal(
          suggestionListElement.scroller.scrollHeight,
          suggestionListElement.scroller.clientHeight,
        );
        assert.equal(suggestionListElement.scroller.scrollTop, 0);
        assert.equal(suggestionListElement.ol.children.length, 2);
      });
    });
  });

  describe("updateDescription", () => {
    let content;

    beforeEach(() => {
      globalThis.attachToDOM(suggestionListElement.element);
      content = suggestionListElement.element.querySelector(".suggestion-description-content");
    });

    it("renders a markdown description", () => {
      suggestionListElement.updateDescription({ descriptionMarkdown: "**bold** and `code`" });
      assert.equal(content.querySelector("strong").textContent, "bold");
      assert.equal(content.querySelector("code").textContent, "code");
      assert.equal(content.classList.contains("markdown-description"), true);
    });

    it("discards a queued formula write before creating stale code editors", async (t) => {
      const writes = [];
      const build = t.mock.method(lumine.workspace, "buildTextEditor");
      const { promise, resolve } = Promise.withResolvers();
      const renderer = t.mock.method(lumine.tools.markdown, "renderAsync", () => promise);
      suggestionListElement.updateDescription({ descriptionMarkdown: "$x$" });
      await globalThis.flushMicrotasks();
      lumine.views.updateDocument.mock.mockImplementation((write) => writes.push(write));
      resolve("<pre><code>stale</code></pre>");
      await globalThis.flushMicrotasks();
      assert.ok(writes.length > 0);
      suggestionListElement.updateDescription({ description: "New entry" });
      assert.equal(renderer.mock.calls[0].arguments[1].signal.aborted, true);
      lumine.views.updateDocument.mock.mockImplementation((write) => write());
      for (const write of writes) write();
      assert.equal(content.textContent, "New entry");
      assert.equal(build.mock.callCount(), 0);
    });

    it("shows failed math as literal source and retires a retry on disposal", async (t) => {
      const { promise, resolve } = Promise.withResolvers();
      const renderer = t.mock.method(lumine.tools.markdown, "renderAsync", async (source) => {
        if (source.includes("first")) throw new Error("failed");
        return promise;
      });
      const markdown = "<b>first</b> $x$";
      suggestionListElement.updateDescription({ descriptionMarkdown: markdown });
      await globalThis.flushMicrotasks();
      assert.equal(content.textContent, markdown);
      assert.equal(content.childElementCount, 0);
      suggestionListElement.updateDescription({ descriptionMarkdown: "$y$" });
      suggestionListElement.dispose();
      assert.equal(renderer.mock.calls[1].arguments[1].signal.aborted, true);
      resolve("<b>stale</b>");
      await globalThis.flushMicrotasks();
      assert.equal(content.textContent, "");
    });

    it("does not eat a leading rule as front matter", () => {
      suggestionListElement.updateDescription({
        descriptionMarkdown: "---\nkey: value\n---\n\nBody",
      });
      assert.ok(content.textContent.includes("key: value"));
      assert.ok(content.textContent.includes("Body"));
    });

    it("does not rewrite links in provider documentation", () => {
      suggestionListElement.updateDescription({
        descriptionMarkdown: "[docs](https://example.com/packages/foo)",
      });
      assert.equal(
        content.querySelector("a").getAttribute("href"),
        "https://example.com/packages/foo",
      );
    });

    it("exposes only supported external description links", () => {
      const link = suggestionListElement.element.querySelector(".suggestion-description-more-link");

      suggestionListElement.updateDescription({
        description: "Safe",
        descriptionMoreURL: "https://example.com/docs",
      });
      assert.equal(link.style.display, "inline");
      assert.equal(link.getAttribute("href"), "https://example.com/docs");

      suggestionListElement.updateDescription({
        description: "Unsafe",
        descriptionMoreURL: "javascript:alert(1)",
      });
      assert.equal(link.style.display, "none");
      assert.equal(link.getAttribute("href"), "#");
    });

    it("does not turn a wrapped line into a break", () => {
      suggestionListElement.updateDescription({ descriptionMarkdown: "line one\nline two" });
      assert.equal(content.querySelector("br"), null);
    });

    it("syntax highlights fenced code blocks", () => {
      suggestionListElement.updateDescription({
        descriptionMarkdown: "```js\nlet x = 1\n```",
      });
      // `applySyntaxHighlighting` swaps the `pre` for a read-only editor.
      assert.equal(content.querySelector("pre"), null);
      const editorElement = content.querySelector("lumine-text-editor");
      assert.notEqual(editorElement, null);
      assert.equal(editorElement.getModel().getText(), "let x = 1");
    });

    it("renders descriptive code blocks through the provider's language-aware renderer", async () => {
      await lumine.packages.activatePackage("language-python");
      const signature = "def limit(id: Unknown | None = None) -> Unknown";
      const renderer = mock.fn(async ({ text }) => {
        const pre = document.createElement("pre");
        pre.textContent = text;
        pre.className = "projected-signature";
        return pre;
      });
      suggestionListElement.updateDescription({
        descriptionMarkdown: `\`\`\`python\n${signature}\n\`\`\`\n\nDocumentation.`,
        descriptionCodeBlockRenderer: renderer,
      });
      await Promise.resolve();
      assert.deepEqual(renderer.mock.calls[0].arguments[0], {
        text: signature,
        language: "python",
        scopeName: "source.python",
      });
      assert.equal(content.querySelector(".projected-signature").textContent, signature);
      assert.ok(content.textContent.includes("Documentation."));
    });

    it("does not restore an old signature after the selection changes", async () => {
      let finish;
      const renderer = () =>
        new Promise((resolve) => {
          finish = resolve;
        });
      const build = mock.method(lumine.workspace, "buildTextEditor");
      suggestionListElement.updateDescription({
        descriptionMarkdown: "```js\nold()\n```",
        descriptionCodeBlockRenderer: renderer,
      });
      suggestionListElement.updateDescription({ description: "New documentation." });
      const pre = document.createElement("pre");
      pre.textContent = "old()";
      finish(pre);
      await Promise.resolve();
      assert.equal(content.textContent, "New documentation.");
      assert.equal(build.mock.callCount(), 0);
    });

    it("does not create a fallback editor after a pending description is dismissed", async () => {
      let finish;
      const renderer = () =>
        new Promise((resolve) => {
          finish = resolve;
        });
      const build = mock.method(lumine.workspace, "buildTextEditor");
      suggestionListElement.updateDescription({
        descriptionMarkdown: "```js\nold()\n```",
        descriptionCodeBlockRenderer: renderer,
      });
      suggestionListElement.dispose();
      finish(null);
      await Promise.resolve();
      assert.equal(content.childElementCount, 0);
      assert.equal(build.mock.callCount(), 0);
    });

    it("invalidates pending documentation when the model closes the completion list", async () => {
      const SuggestionList = require("../../lib/suggestion-list");
      const model = new SuggestionList();
      model.initialize();
      suggestionListElement.dispose();
      suggestionListElement = new SuggestionListElement(model);
      content = suggestionListElement.descriptionContent;
      let finish;
      const build = mock.method(lumine.workspace, "buildTextEditor");
      suggestionListElement.updateDescription({
        descriptionMarkdown: "```js\nold()\n```",
        descriptionCodeBlockRenderer: () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      });
      model.changeItems(null);
      finish(null);
      await Promise.resolve();
      assert.equal(content.childElementCount, 0);
      assert.equal(suggestionListElement.descriptionContainer.style.display, "none");
      assert.equal(build.mock.callCount(), 0);
      model.dispose();
    });

    it("falls back to the declared grammar when a provider renderer declines or rejects", async () => {
      for (const renderer of [
        () => null,
        async () => {
          throw new Error("unsupported");
        },
      ]) {
        suggestionListElement.updateDescription({
          descriptionMarkdown: "```js\nlet x = 1\n```",
          descriptionCodeBlockRenderer: renderer,
        });
        await Promise.resolve();
        const editor = content.querySelector("lumine-text-editor").getModel();
        assert.equal(editor.getText(), "let x = 1");
        suggestionListElement.updateDescription({ description: "plain" });
        assert.equal(editor.isDestroyed(), true);
      }
    });

    it("rerenders unchanged Markdown when the provider adds a code-block renderer", async () => {
      const markdown = "```js\nlet x = 1\n```";
      suggestionListElement.updateDescription({ descriptionMarkdown: markdown });
      const original = content.querySelector("lumine-text-editor").getModel();
      const renderer = async ({ text }) => {
        const pre = document.createElement("pre");
        pre.textContent = text;
        return pre;
      };
      suggestionListElement.updateDescription({
        descriptionMarkdown: markdown,
        descriptionCodeBlockRenderer: renderer,
      });
      await Promise.resolve();
      assert.equal(original.isDestroyed(), true);
      assert.equal(content.querySelector("pre").textContent, "let x = 1");
    });

    it("destroys the code block editors of the previous description", () => {
      suggestionListElement.updateDescription({
        descriptionMarkdown: "```js\nlet x = 1\n```",
      });
      const editor = content.querySelector("lumine-text-editor").getModel();

      suggestionListElement.updateDescription({ description: "plain" });
      assert.equal(content.querySelector("lumine-text-editor"), null);
      assert.equal(content.classList.contains("markdown-description"), false);
      assert.equal(editor.isDestroyed(), true);
    });

    it("falls back to the plain description", () => {
      suggestionListElement.updateDescription({ description: "**not bold**" });
      assert.equal(content.querySelector("strong"), null);
      assert.equal(content.textContent, "**not bold**");
    });
  });

  describe("itemChanged", () => {
    beforeEach(() => {
      globalThis.attachToDOM(suggestionListElement.element);
    });

    it("updates the list item", async () => {
      const suggestion = { text: "foo" };
      const newSuggestion = { text: "foo", description: "foobar", rightLabel: "foo" };
      attachList();
      list.changeItems([suggestion]);
      await conditionPromise(() => suggestionListElement.element.querySelector(".right-label"));
      assert.equal(suggestionListElement.element.querySelector(".right-label").innerText, "");

      list.replaceItem(suggestion, newSuggestion);

      await conditionPromise(
        () => suggestionListElement.element.querySelector(".right-label").innerText,
      );
      assert.equal(suggestionListElement.element.querySelector(".right-label").innerText, "foo");

      assert.equal(
        suggestionListElement.element.querySelector(".suggestion-description-content").innerText,
        "foobar",
      );
    });
  });

  describe("getDisplayHTML", () => {
    it("keeps matched runs intact across non-BMP letters and splits them at snippet boundaries", () => {
      for (const index of [3, 4]) {
        const fragment = suggestionListElement.getDisplayFragment({
          snippet: "ab${1:Ł𐐀}cd",
          characterMatchIndices: [5, index, 0, 1, 2, 6, 6],
        });
        assert.equal(
          fragmentToHtml(fragment),
          '<span class="character-match">ab</span><span class="snippet-completion"><span class="character-match">Ł𐐀</span></span><span class="character-match">cd</span>',
        );
      }
    });

    it("uses displayText over text or snippet", () => {
      let text = "abcd()";
      let snippet = undefined;
      let displayText = "acd";
      let replacementPrefix = "a";
      let html = suggestionListElement.getDisplayFragment({
        text,
        snippet,
        displayText,
        replacementPrefix,
      });
      assert.equal(fragmentToHtml(html), '<span class="character-match">a</span>cd');
    });

    it("handles the empty string in the text field", () => {
      let text = "";
      let snippet = undefined;
      let replacementPrefix = "a";
      let html = suggestionListElement.getDisplayFragment({ text, snippet, replacementPrefix });
      assert.equal(fragmentToHtml(html), "");
    });

    it("handles the empty string in the snippet field", () => {
      let text = undefined;
      let snippet = "";
      let replacementPrefix = "a";
      let html = suggestionListElement.getDisplayFragment({ text, snippet, replacementPrefix });
      assert.equal(fragmentToHtml(html), "");
    });

    it("handles an empty prefix", () => {
      let text = undefined;
      let snippet = "abc";
      let replacementPrefix = "";
      let html = suggestionListElement.getDisplayFragment({ text, snippet, replacementPrefix });
      assert.equal(fragmentToHtml(html), "abc");
    });

    it("outputs correct html when there are no snippets in the snippet field", () => {
      let text = "";
      let snippet = "abc(d, e)f";
      let replacementPrefix = "a";
      let html = suggestionListElement.getDisplayFragment({ text, snippet, replacementPrefix });
      assert.equal(fragmentToHtml(html), '<span class="character-match">a</span>bc(d, e)f');
    });

    it("outputs correct html when there are not character matches", () => {
      let text = "";
      let snippet = "abc(d, e)f";
      let replacementPrefix = "omg";
      let html = suggestionListElement.getDisplayFragment({ text, snippet, replacementPrefix });
      assert.equal(fragmentToHtml(html), "abc(d, e)f");
    });

    it("outputs correct html when the text field is used", () => {
      let text = "abc(d, e)f";
      let snippet = undefined;
      let replacementPrefix = "a";
      let html = suggestionListElement.getDisplayFragment({ text, snippet, replacementPrefix });
      assert.equal(fragmentToHtml(html), '<span class="character-match">a</span>bc(d, e)f');
    });

    it("replaces unescaped right braces in snippet placeholders", () => {
      let text = "";
      let snippet = "abc(${1:d}, ${2:e})f";
      let replacementPrefix = "a";
      let html = suggestionListElement.getDisplayFragment({ text, snippet, replacementPrefix });
      assert.equal(
        fragmentToHtml(html),
        '<span class="character-match">a</span>bc(<span class="snippet-completion">d</span>, <span class="snippet-completion">e</span>)f',
      );
    });

    it("matches replacement characters inside snippet placeholders", () => {
      let text = "";
      let snippet = "text(${1:ab}, ${2:cd})";
      let replacementPrefix = "ta";
      let html = suggestionListElement.getDisplayFragment({ text, snippet, replacementPrefix });
      assert.equal(
        fragmentToHtml(html),
        '<span class="character-match">t</span>ext(<span class="snippet-completion"><span class="character-match">a</span>b</span>, <span class="snippet-completion">cd</span>)',
      );
    });

    it("replaces a snippet with escaped right braces", () => {
      let text = "";
      let snippet = "abc(${1:d}, ${2:e})f ${3:interface{\\}}";
      let replacementPrefix = "a";
      let display = suggestionListElement.getDisplayFragment({ text, snippet, replacementPrefix });
      assert.equal(
        fragmentToHtml(display),
        '<span class="character-match">a</span>bc(<span class="snippet-completion">d</span>, <span class="snippet-completion">e</span>)f <span class="snippet-completion">interface{}</span>',
      );
    });

    it("replaces a snippet with escaped multiple right braces", () => {
      let text = "";
      let snippet = "abc(${1:d}, ${2:something{ok\\}}, ${3:e})f ${4:interface{\\}}";
      let replacementPrefix = "a";
      let display = suggestionListElement.getDisplayFragment({ text, snippet, replacementPrefix });
      assert.equal(
        fragmentToHtml(display),
        '<span class="character-match">a</span>bc(<span class="snippet-completion">d</span>, <span class="snippet-completion">something{ok}</span>, <span class="snippet-completion">e</span>)f <span class="snippet-completion">interface{}</span>',
      );
    });

    it("replaces a snippet with elements that have no text", () => {
      let text = "";
      let snippet = "abc(${1:d}, ${2:e})f${3}";
      let replacementPrefix = "a";
      let display = suggestionListElement.getDisplayFragment({ text, snippet, replacementPrefix });
      assert.equal(
        fragmentToHtml(display),
        '<span class="character-match">a</span>bc(<span class="snippet-completion">d</span>, <span class="snippet-completion">e</span>)f',
      );
    });
  });

  describe("findCharacterMatches", () => {
    let assertMatches = (text, replacementPrefix, truthyIndices) => {
      text = suggestionListElement.removeEmptySnippets(text);
      let snippets = suggestionListElement.snippetParser.findSnippets(text);
      text = suggestionListElement.removeSnippetsFromText(snippets, text);
      let matches = require("../../lib/completion-matches").characterMatches(
        { text },
        text,
        replacementPrefix,
      );
      matches = new Set(matches);

      for (var i = 0; i <= text.length; i++) {
        if (truthyIndices.indexOf(i) !== -1) {
          assert.ok(matches.has(i));
        } else {
          let m = matches;
          if (m) {
            m = m.has(i);
          }
          assert.ok(!m);
        }
      }
    };

    it("finds matches when no snippets exist", () => {
      assertMatches("hello", "", []);
      assertMatches("hello", "h", [0]);
      assertMatches("hello", "hl", [0, 2]);
      assertMatches("hello", "hlo", [0, 3, 4]);
    });

    it("finds matches when snippets exist", () => {
      assertMatches("${0:hello}", "", []);
      assertMatches("${0:hello}", "h", [0]);
      assertMatches("${0:hello}", "hl", [0, 2]);
      assertMatches("${0:hello}", "hlo", [0, 3, 4]);
      assertMatches("${0:hello}world", "", []);
      assertMatches("${0:hello}world", "h", [0]);
      assertMatches("${0:hello}world", "hw", [0, 5]);
      assertMatches("${0:hello}world", "hlw", [0, 2, 5]);
      assertMatches("hello${0:world}", "", []);
      assertMatches("hello${0:world}", "h", [0]);
      assertMatches("hello${0:world}", "hw", [0, 5]);
      assertMatches("hello${0:world}", "hlw", [0, 2, 5]);
    });
  });

  describe("removeEmptySnippets", () => {
    it("removes an empty snippet group", () => {
      assert.equal(suggestionListElement.removeEmptySnippets("$0"), "");
      assert.equal(suggestionListElement.removeEmptySnippets("$1000"), "");
    });

    it("removes an empty snippet group with surrounding text", () => {
      assert.equal(suggestionListElement.removeEmptySnippets("hello$0"), "hello");
      assert.equal(suggestionListElement.removeEmptySnippets("$0hello"), "hello");
      assert.equal(suggestionListElement.removeEmptySnippets("hello$0hello"), "hellohello");
      assert.equal(suggestionListElement.removeEmptySnippets("hello$1000hello"), "hellohello");
    });

    it("removes an empty snippet group with braces", () => {
      assert.equal(suggestionListElement.removeEmptySnippets("${0}"), "");
      assert.equal(suggestionListElement.removeEmptySnippets("${1000}"), "");
    });

    it("removes an empty snippet group with braces with surrounding text", () => {
      assert.equal(suggestionListElement.removeEmptySnippets("hello${0}"), "hello");
      assert.equal(suggestionListElement.removeEmptySnippets("${0}hello"), "hello");
      assert.equal(suggestionListElement.removeEmptySnippets("hello${0}hello"), "hellohello");
      assert.equal(suggestionListElement.removeEmptySnippets("hello${1000}hello"), "hellohello");
    });

    it("removes an empty snippet group with braces and a colon", () => {
      assert.equal(suggestionListElement.removeEmptySnippets("${0:}"), "");
      assert.equal(suggestionListElement.removeEmptySnippets("${1000:}"), "");
    });

    it("removes an empty snippet group with braces and a colon with surrounding text", () => {
      assert.equal(suggestionListElement.removeEmptySnippets("hello${0:}"), "hello");
      assert.equal(suggestionListElement.removeEmptySnippets("${0:}hello"), "hello");
      assert.equal(suggestionListElement.removeEmptySnippets("hello${0:}hello"), "hellohello");
      assert.equal(suggestionListElement.removeEmptySnippets("hello${1000:}hello"), "hellohello");
    });
  });

  describe("moveSelectionUp", () => {
    it("decreases the selected index when the current index is greater than zero", () => {
      mock.method(suggestionListElement, "setSelectedIndex", () => {});
      suggestionListElement.model = { selectedIndex: 1 };

      suggestionListElement.moveSelectionUp();

      globalThis.assertCalledWith(suggestionListElement.setSelectedIndex, 0);
    });

    it("dismisses the suggestion list if the current selection is at the start of the list and moveToCancel is true", () => {
      const model = {
        selectedIndex: 0,
        activeEditor: {
          moveUp() {},
        },
        cancel() {},
      };
      mock.method(model.activeEditor, "moveUp", () => {});
      mock.method(model, "cancel", () => {});

      suggestionListElement.model = model;
      suggestionListElement.moveToCancel = true;

      suggestionListElement.moveSelectionUp();

      globalThis.assertCalledWith(model.activeEditor.moveUp, 1);
      assert.notEqual(model.cancel.mock.callCount(), 0);
    });

    it("cycles to the last element in the suggestion list when the current selection is at the start of the list", () => {
      const visibleItemsResult = ["a", "b", "c", "d", "e"];
      mock.method(suggestionListElement, "visibleItems", () => visibleItemsResult);
      mock.method(suggestionListElement, "setSelectedIndex", () => {});

      suggestionListElement.moveSelectionUp();

      globalThis.assertCalledWith(suggestionListElement.setSelectedIndex, 4);
    });
  });

  describe("moveSelectionDown", () => {
    it("increases the selected index if the current selection is not at the end of the list", () => {
      const visibleItemsResult = ["a", "b", "c", "d", "e"];
      mock.method(suggestionListElement, "visibleItems", () => visibleItemsResult);
      mock.method(suggestionListElement, "setSelectedIndex", () => {});
      suggestionListElement.model = { selectedIndex: 3 };

      suggestionListElement.moveSelectionDown();

      globalThis.assertCalledWith(suggestionListElement.setSelectedIndex, 4);
    });

    it("dismisses the suggestion list if the current selection is at the end of the list and moveToCancel is true", () => {
      const model = {
        selectedIndex: 4,
        activeEditor: {
          moveDown() {},
        },
        cancel() {},
      };
      mock.method(model.activeEditor, "moveDown", () => {});
      mock.method(model, "cancel", () => {});
      const visibleItemsResult = ["a", "b", "c", "d", "e"];
      mock.method(suggestionListElement, "visibleItems", () => visibleItemsResult);

      suggestionListElement.model = model;
      suggestionListElement.moveToCancel = true;

      suggestionListElement.moveSelectionDown();

      globalThis.assertCalledWith(model.activeEditor.moveDown, 1);
      assert.notEqual(model.cancel.mock.callCount(), 0);
    });

    it("cycles to the first element in the suggestion list when the current suggestion is at the end of the list", () => {
      const visibleItemsResult = ["a", "b", "c", "d", "e"];
      mock.method(suggestionListElement, "visibleItems", () => visibleItemsResult);
      mock.method(suggestionListElement, "setSelectedIndex", () => {});
      suggestionListElement.model = { selectedIndex: 4 };

      suggestionListElement.moveSelectionDown();

      globalThis.assertCalledWith(suggestionListElement.setSelectedIndex, 0);
    });
  });

  describe("moveSelectionPageUp", () => {
    it("pages the editor at the first entry when moveToCancel is enabled", () => {
      attachList();
      list.changeItems(itemsWith(12));
      list.activeEditor = { pageUp: mock.fn() };
      const cancel = mock.method(list, "cancel", () => {});
      suggestionListElement.maxVisibleSuggestions = 10;
      suggestionListElement.moveToCancel = true;

      suggestionListElement.moveSelectionPageUp();

      assert.notEqual(list.activeEditor.pageUp.mock.callCount(), 0);
      assert.notEqual(cancel.mock.callCount(), 0);
    });
  });

  describe("moveSelectionPageDown", () => {
    it("pages the list before paging the editor at the last entry", () => {
      attachList();
      const items = itemsWith(12);
      list.changeItems(items);
      list.activeEditor = {
        pageDown: mock.fn(),
        getCursorBufferPosition: () => ({ row: 0, column: 0 }),
        getGrammar: () => null,
      };
      const cancel = mock.method(list, "cancel", () => {});
      suggestionListElement.maxVisibleSuggestions = 10;
      suggestionListElement.moveToCancel = true;

      suggestionListElement.moveSelectionPageDown();
      assert.equal(list.getSelectedItem(), items[10]);
      suggestionListElement.moveSelectionPageDown();
      assert.equal(list.getSelectedItem(), items[11]);
      assert.equal(list.activeEditor.pageDown.mock.callCount(), 0);
      assert.equal(cancel.mock.callCount(), 0);

      suggestionListElement.moveSelectionPageDown();
      assert.notEqual(list.activeEditor.pageDown.mock.callCount(), 0);
      assert.notEqual(cancel.mock.callCount(), 0);
    });
  });

  describe("moveSelectionToTop", () => {
    it("dismisses the list if moveToCancel is true", () => {
      const model = {
        activeEditor: {
          moveToTop() {},
        },
        cancel() {},
      };
      mock.method(model.activeEditor, "moveToTop", () => {});
      mock.method(model, "cancel", () => {});

      suggestionListElement.model = model;
      suggestionListElement.moveToCancel = true;

      suggestionListElement.moveSelectionToTop();

      assert.notEqual(model.activeEditor.moveToTop.mock.callCount(), 0);
      assert.notEqual(model.cancel.mock.callCount(), 0);
    });
  });

  describe("moveSelectionToBottom", () => {
    it("dismisses the list if moveToCancel is true", () => {
      const model = {
        activeEditor: {
          moveToBottom() {},
        },
        cancel() {},
      };
      mock.method(model.activeEditor, "moveToBottom", () => {});
      mock.method(model, "cancel", () => {});
      const visibleItemsResult = ["a"];
      mock.method(suggestionListElement, "visibleItems", () => visibleItemsResult);

      suggestionListElement.model = model;
      suggestionListElement.moveToCancel = true;

      suggestionListElement.moveSelectionToBottom();

      assert.notEqual(model.activeEditor.moveToBottom.mock.callCount(), 0);
      assert.notEqual(model.cancel.mock.callCount(), 0);
    });
  });
});
