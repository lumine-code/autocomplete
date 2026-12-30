const { AnimationFrame, CompositeDisposable, ListGeometry, ListViewport } = require("lumine");
const SnippetParser = require("./snippet-parser");
const { isString } = require("./type-helpers");
const { canPreviewMatches, characterMatches } = require("./completion-matches");
const { getCompletionItemContext, getCompletionItemIdentity } = require("./completion-item");
const EXTERNAL_URL_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);
let nextListId = 0;

const sameDescriptionIdentity = (a, b) =>
  a && b && a.provider === b.provider && a.session === b.session && a.key === b.key;

function sameDescriptionSource(previous, current) {
  const before = getCompletionItemContext(previous);
  const after = getCompletionItemContext(current);
  if (before?.registrationSignal !== after?.registrationSignal) return false;
  // Provider IDs distinguish equal labels in a cumulative stream. They
  // have no meaning across requests for different prefixes.
  return (
    !before ||
    before.requestContext !== after?.requestContext ||
    (previous.id ?? null) === (current.id ?? null)
  );
}

const descriptionKeyFor = (item) =>
  JSON.stringify([
    item.displayText ?? null,
    item.displayTextDetail ?? "",
    item.text ?? "",
    item.snippet ?? "",
    item.type ?? "",
    item.filterText ?? "",
    item.leftLabel ?? "",
    item.leftLabelHTML ?? "",
    item.rightLabel ?? "",
    item.rightLabelHTML ?? "",
    item.textEdit?.newText ?? "",
  ]);

const layoutKeyFor = (item) =>
  JSON.stringify([
    item.iconHTML ?? "",
    item.type ?? "",
    item.className ?? "",
    item.displayText ?? null,
    item.displayTextDetail ?? "",
    item.text ?? "",
    item.snippet ?? "",
    item.leftLabel ?? "",
    item.leftLabelHTML ?? "",
    item.rightLabel ?? "",
    item.rightLabelHTML ?? "",
  ]);

// Only remember small plain lists. JSON escapes control characters, so a
// literal NUL separates adjacent row keys without introducing collisions.
function shortListKey(columns) {
  if (!columns || columns.length > 32) return;
  if (columns.reduce((size, column) => size + column.length, 0) > 2048) return;
  return columns.join("\0");
}

const externalUrl = (value) => {
  if (!value) return null;
  try {
    const url = new URL(value);
    return EXTERNAL_URL_PROTOCOLS.has(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
};

// Clone only the empty structure. Keep the actual cells across updates and
// pooling, so provider markup cannot shadow a word or label selector.
const rowParts = new WeakMap();
function createRowTemplate(document) {
  const row = document.createElement("li");
  row.setAttribute("role", "option");
  row.innerHTML =
    '<span class="icon-container" aria-hidden="true"></span>' +
    '<span class="left-label"></span>' +
    '<span class="word-container"><span class="word-content">' +
    '<span class="word"></span><span class="word-detail"></span></span></span>' +
    '<span class="right-label"></span>';
  return row;
}

function cloneRow(template) {
  const row = template.cloneNode(true);
  const [icon, left, container, right] = row.children;
  const [word, detail] = container.firstElementChild.children;
  rowParts.set(row, { icon, left, container, right, word, detail });
  return row;
}

const ListTemplate = `<div class="suggestion-list-scroller">
    <ol class="list-group" role="listbox" aria-label="Completions"></ol>
    <div class="suggestion-list-spacer" aria-hidden="true"></div>
  </div>
  <div class="suggestion-description">
    <span class="suggestion-description-content"></span>
    <a class="suggestion-description-more-link" href="#">More..</a>
  </div>`;

const iconTypeToClass = {
  snippet: "icon-move-right",
  import: "icon-package",
  require: "icon-package",
  module: "icon-package",
  package: "icon-package",
  tag: "icon-code",
  attribute: "icon-tag",
  // The letter badge cannot tell these two apart — a path completion offering
  // both renders a column of "f".
  file: "icon-file",
  folder: "icon-file-directory",
};

const SnippetStart = 1;
const SnippetEnd = 2;
const SnippetStartAndEnd = 3;

// The default cap fits in four batches. Larger user limits use a row window.
const WINDOW_THRESHOLD = 200;
const EXTRA_ITEM_CHUNK_SIZE = 50;
const INITIAL_DESCRIPTION_WAIT_MS = 75;
const DESCRIPTION_TRANSITION_WAIT_MS = 50;
// IDE waits 75 ms for a stable selection before fetching optional docs.
// Keep the inert panel through that delay and the usual response window.
const INFORMATIONAL_TRANSITION_WAIT_MS = 75 + DESCRIPTION_TRANSITION_WAIT_MS;
// In a preformatted sizing cell the widest line supplies its natural width.
// Leave collapsing whitespace and rich text to the normal nowrap layout.
const singleLine = (text) => typeof text === "string" && !/[\t\n\r\f]|^ | $| {2}/.test(text);
const renderLabel = (cell, text = "", html) => {
  if (html != null) cell.innerHTML = html;
  else if (cell.firstElementChild || cell.textContent !== (text ?? ""))
    cell.textContent = text ?? "";
};
const markdownOptions = {
  // A docstring opening with `---` is a rule, not YAML front matter.
  handleFrontMatter: false,
  // Documentation comes from the provider. Its links are already correct.
  transformLegacyLinks: false,
};

// Maps a fenced code block's language to a grammar scope. Providers write
// either a bare language id (`python`) or a full scope (`source.python`).
const scopeForFenceName = (fenceName) => {
  if (fenceName) {
    if (fenceName.includes(".") && lumine.grammars.grammarForScopeName(fenceName)) {
      return fenceName;
    }
    const grammar = lumine.grammars.treeSitterGrammarForLanguageString?.(fenceName);
    if (grammar) {
      return grammar.scopeName;
    }
    if (lumine.grammars.grammarForScopeName(`source.${fenceName}`)) {
      return `source.${fenceName}`;
    }
  }
  return "text.plain";
};

module.exports = class SuggestionListElement {
  get document() {
    return this.element.ownerDocument;
  }

  get domWindow() {
    return this.document.defaultView;
  }

  bindDocument(document) {
    if (this.document === document) return;
    this.rowTemplate = null;
    this.cancelExtraItems();
    this.cancelInitialPresentation();
    this.cancelDescriptionTransition();
    this.cancelDescriptionMath();
    document.adoptNode(this.element);
  }

  constructor(model) {
    const ownerDocument = model?.activeEditor?.getElement?.()?.ownerDocument ?? document;
    this.element = ownerDocument.createElement("autocomplete-suggestion-list");
    this.maxVisibleSuggestions = 10;
    this.emptySnippetGroupRegex = /(\$\{\d+:\})|(\$\{\d+\})|(\$\d+)/gi;
    this.slashesInSnippetRegex = /\\\\/g;
    this.nodePool = null;
    this.extraItems = null;
    this.extraItemsIndex = 0;
    this.extraItemsFrame = new AnimationFrame();
    this.subscriptions = new CompositeDisposable(this.extraItemsFrame);
    this.element.classList.add("popover-list", "select-list", "autocomplete-suggestion-list");
    this.registerMouseHandling();
    this.snippetParser = new SnippetParser();
    this.nodePool = [];
    this.element.innerHTML = ListTemplate;
    this.ol = this.element.querySelector(".list-group");
    this.ol.id = `autocomplete-options-${++nextListId}`;
    this.optionIds = new WeakMap();
    this.generatedIcons = new WeakMap();
    this.nextOptionId = 0;
    this.scroller = this.element.querySelector(".suggestion-list-scroller");
    this.scroller.setAttribute("data-scrollbar", "auto");
    this.wheelScroll = lumine.scrollbars.createPageScroller(this.scroller, {
      wheel: { getLineHeight: () => this.uiProps?.itemHeight || 16 },
      onScroll: (top) => this.fillScrolledViewport(top),
    });
    this.subscriptions.add(this.wheelScroll);
    this.spacer = this.element.querySelector(".suggestion-list-spacer");
    this.scroller.addEventListener("scroll", this.onScroll.bind(this));
    this.descriptionContainer = this.element.querySelector(".suggestion-description");
    this.descriptionContent = this.element.querySelector(".suggestion-description-content");
    this.descriptionContent.setAttribute("data-scrollbar", "auto");
    this.descriptionContent.setAttribute("data-scroll-wheel", "");
    this.descriptionMoreLink = this.element.querySelector(".suggestion-description-more-link");
    this.descriptionGeneration = 0;
    this.rawSuggestionIdentities = new WeakMap();
    this.itemIdentities = [];
    this.itemLayoutKeys = [];
    this.descriptionSelection = null;
    this.retainedDescriptionItem = null;
    this.pendingDescriptionItem = null;
    this.descriptionTransitionGeneration = 0;
    this.descriptionTransitionTimeout = null;
    this.initialPresentationGeneration = 0;
    this.initialPresentationTimeout = null;
    this.reserveInitialDescription = false;
    this.initialPresentationFit = null;
    this.presentationLayoutRevision = 0;

    this.model = model;
    if (this.model == null) {
      return;
    }
    // A caret pixel cache miss can mount this element synchronously, before
    // its queued rows and dimensions exist. Keep that empty frame unpainted.
    this.element.setAttribute("data-render-pending", "");
    this.subscriptions.add(
      lumine.themes.onDidChangeVariables(() => {
        this.resetColumnMeasurements();
      }),
    );
    this.subscriptions.add(this.model.onDidChangeItems(this.itemsChanged.bind(this)));
    this.subscriptions.add(this.model.onDidChangeItem(this.itemChanged.bind(this)));
    this.subscriptions.add(this.model.onDidChangeSelection(this.selectionChanged.bind(this)));
    this.subscriptions.add(this.model.onDidSettleDetails(this.detailsSettled.bind(this)));
    this.subscriptions.add(this.model.onDidSelectNext(this.moveSelectionDown.bind(this)));
    this.subscriptions.add(this.model.onDidSelectPrevious(this.moveSelectionUp.bind(this)));
    this.subscriptions.add(this.model.onDidSelectPageUp(this.moveSelectionPageUp.bind(this)));
    this.subscriptions.add(this.model.onDidSelectPageDown(this.moveSelectionPageDown.bind(this)));
    this.subscriptions.add(this.model.onDidSelectTop(this.moveSelectionToTop.bind(this)));
    this.subscriptions.add(this.model.onDidSelectBottom(this.moveSelectionToBottom.bind(this)));
    this.subscriptions.add(this.model.onDidDispose(this.dispose.bind(this)));

    this.subscriptions.add(
      lumine.config.observe("autocomplete.suggestionListFollows", (suggestionListFollows) => {
        this.suggestionListFollows = suggestionListFollows;
      }),
    );
    this.subscriptions.add(
      lumine.config.observe("autocomplete.maxVisibleSuggestions", (maxVisibleSuggestions) => {
        if (Number.isInteger(maxVisibleSuggestions) && maxVisibleSuggestions > 0)
          this.maxVisibleSuggestions = maxVisibleSuggestions;
      }),
    );
    this.subscriptions.add(
      lumine.config.observe("autocomplete.moveToCancel", (moveToCancel) => {
        this.moveToCancel = moveToCancel;
      }),
    );
  }

  get selectedIndex() {
    return this.model?.selectedIndex ?? 0;
  }

  get nonDefaultIndex() {
    return this.model?.hasExplicitSelection() ?? false;
  }

  registerMouseHandling() {
    // At an edge a list or documentation panel still owns its wheel. A
    // short completion leaves the editor free to scroll under the popup.
    this.element.addEventListener(
      "wheel",
      (event) => {
        if (event.defaultPrevented || event.target.closest?.("[data-lumine-scrollable]"))
          event.stopPropagation();
      },
      { passive: true },
    );
    this.element.onmousedown = (event) => {
      // Chromium otherwise enters middle-button autoscroll. In the list a
      // middle click selects a row and leaves confirmation to the left button.
      if (event.button === 1) event.preventDefault();
      if (event.button !== 0 && event.button !== 1) return;
      const item = this.findItem(event);
      if (item && item.dataset && item.dataset.index) {
        event.preventDefault();
        // Go through setSelectedIndex rather than assigning: it is what emits
        // `did-select`, without which the clicked row never has its detail
        // resolved and its auto-import edits are lost. `Number` matters too —
        // dataset values are strings, and a string index makes
        // moveSelectionDown compute "1" + 1 === "11".
        this.setSelectedIndex(Number(item.dataset.index));
        event.stopPropagation();
      }
    };

    this.element.onmouseup = (event) => {
      if (event.button === 1) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.button !== 0) return;
      const item = this.findItem(event);
      if (item && item.dataset && item.dataset.index) {
        event.stopPropagation();
        this.model.confirmSelection();
      }
    };
  }

  onScroll(_event) {
    if (!this.extraItems || this.wheelScroll.active) return;
    lumine.views.updateDocument(() => {
      // Replacing a list resets scrollTop and emits a scroll event too. It
      // must not eagerly render the new tail as if the user had scrolled it.
      this.fillScrolledViewport(this.scroller.scrollTop);
    });
  }

  fillScrolledViewport(top) {
    if (this.viewport) return this.viewport.update();
    if (top <= 0 || !this.extraItems || this.disposed) return;
    // Once started, the frame loop owns prefetch. Only a jump beyond the
    // rows already available needs another synchronous batch. Use the same
    // height limit as updateUIForChangedProps without forcing layout.
    const height = this.uiProps?.itemHeight;
    if (
      this.fillingTail &&
      height &&
      top + (this.uiProps.paddingHeight || 0) <=
        (this.extraItemsIndex - this.maxVisibleSuggestions) * height
    )
      return;
    this.renderExtraItems();
  }

  findItem(event) {
    const row = event.target.closest?.("li[data-index]");
    if (row?.parentElement === this.ol) return row;
  }

  updateDescription(item = this.getSelectedItem()) {
    // A reply can win its request and still lose the next document write
    // to another key. Do not initialize Markdown or an embedded editor for
    // a selection that no longer owns the text.
    if (
      item?.detailsAreInformational === true &&
      (item.descriptionMarkdown || item.description) &&
      getCompletionItemContext(item)?.requestContext?.isCurrent?.() === false
    ) {
      this.descriptionContainer.inert = true;
      return;
    }
    const markdown = item?.descriptionMarkdown || null;
    const codeBlockRenderer = item?.descriptionCodeBlockRenderer || null;
    const description = markdown ? null : item?.description || null;
    // A refreshed completion list can contain the same symbol without the
    // documentation its asynchronous resolve already supplied last time.
    // Keep the presentation until this new item's own details arrive.
    // Moving to another row retains it only during the short transition wait.
    if (
      item &&
      (item === this.retainedDescriptionItem || item === this.pendingDescriptionItem) &&
      !markdown &&
      !description
    )
      return;
    // Reactivate links only in the document write that commits this selection,
    // including when its description matches the presentation already shown.
    this.descriptionContainer.inert = false;
    this.descriptionContainer.removeAttribute("aria-busy");
    const moreURL = externalUrl(item?.descriptionMoreURL);
    if (
      this.renderedDescription &&
      this.renderedDescription.markdown === markdown &&
      this.renderedDescription.codeBlockRenderer === codeBlockRenderer &&
      this.renderedDescription.description === description
    ) {
      if (this.renderedDescription.moreURL !== moreURL) {
        this.renderedDescription.moreURL = moreURL;
        this.setDescriptionMoreLink(item);
      }
      if (this.renderedDescription.pendingMath) this.startDescriptionMath();
      return;
    }
    this.clearDescription();
    this.renderedDescription = { markdown, codeBlockRenderer, description, moreURL };
    if (markdown) {
      this.descriptionContainer.style.display = "block";
      this.setDescriptionMoreLink(item);
      if (lumine.tools.markdown.mayContainMath(markdown)) {
        // The popup should be usable while the worker is still starting.
        this.descriptionContent.textContent = markdown;
        this.renderedDescription.pendingMath = true;
        this.startDescriptionMath();
      } else {
        this.renderMarkdownDescription(
          lumine.tools.markdown.render(markdown, markdownOptions),
          codeBlockRenderer,
        );
      }
    } else if (description) {
      this.descriptionContainer.style.display = "block";
      this.descriptionContent.textContent = description;
      this.setDescriptionMoreLink(item);
    } else {
      this.descriptionContainer.style.display = "none";
    }
  }

  cancelDescriptionMath(next) {
    const request = this.descriptionMathRequest;
    if (
      !request ||
      (next?.descriptionMarkdown === this.renderedDescription.markdown &&
        (next.descriptionCodeBlockRenderer || null) === this.renderedDescription.codeBlockRenderer)
    )
      return;
    this.descriptionMathRequest = null;
    request.abort();
  }

  async startDescriptionMath() {
    // Cold lists are measured before the editor mounts them. Submit only the
    // description that survives the initial fit, never a hidden or sizing row.
    if (
      this.descriptionMathRequest ||
      this.pendingDescriptionItem ||
      this.disposed ||
      !this.element.isConnected ||
      (this.model &&
        (!this.model.overlayDecoration ||
          this.model.overlayDecoration.isDestroyed() ||
          this.element.hasAttribute("data-render-pending")))
    )
      return;
    const { markdown, codeBlockRenderer } = this.renderedDescription;
    const request = (this.descriptionMathRequest = new AbortController());
    let html;
    try {
      html = await lumine.tools.markdown.renderAsync(markdown, {
        ...markdownOptions,
        math: true,
        signal: request.signal,
      });
    } catch {
      // The escaped source remains readable on a failed conversion.
      if (request.signal.aborted) return;
      this.descriptionMathRequest = null;
      this.renderedDescription.pendingMath = false;
      return;
    }
    if (request.signal.aborted) return;
    lumine.views.updateDocument(() => {
      if (request.signal.aborted) return;
      this.descriptionMathRequest = null;
      if (!this.element.isConnected || this.model?.overlayDecoration?.isDestroyed()) return;
      this.renderedDescription.pendingMath = false;
      this.renderMarkdownDescription(html, codeBlockRenderer);
      this.presentationLayoutRevision++;
      lumine.views.pollAfterNextUpdate?.();
    });
  }

  renderMarkdownDescription(html, codeBlockRenderer) {
    const fragment = lumine.tools.markdown.convertToDOM(html);
    const blocks = [...fragment.querySelectorAll("pre")];
    // "fragment" is the mode that runs synchronously and leaves the editors
    // embedded, which is what a detached node can carry.
    if (blocks.length && typeof codeBlockRenderer !== "function") {
      lumine.tools.markdown.applySyntaxHighlighting(fragment, {
        renderMode: "fragment",
        syntaxScopeNameFunc: scopeForFenceName,
      });
    }
    this.descriptionContent.classList.add("markdown-description");
    this.descriptionContent.replaceChildren(fragment);
    if (typeof codeBlockRenderer === "function") {
      const generation = this.descriptionGeneration;
      for (const block of blocks) {
        void this.renderDescriptionCodeBlock(block, codeBlockRenderer, generation);
      }
    }
  }

  async renderDescriptionCodeBlock(block, renderer, generation) {
    const code = block.firstElementChild;
    const language = code?.className.replace(/^language-/, "");
    let replacement;
    try {
      replacement = await renderer({
        text: (code ?? block).textContent.replace(/\r?\n$/, ""),
        language,
        scopeName: scopeForFenceName(language),
      });
    } catch {
      // A provider that cannot render this block leaves it to the grammar.
    }
    // Selection, resolve, and dismissal can replace the description while the
    // provider is parsing. A stale result must not restore the previous item.
    if (
      this.disposed ||
      generation !== this.descriptionGeneration ||
      !this.descriptionContent.contains(block)
    )
      return;
    if (replacement) {
      block.replaceWith(replacement);
    } else {
      const placeholder = this.document.createComment("description code block");
      block.replaceWith(placeholder);
      const fragment = this.document.createDocumentFragment();
      fragment.appendChild(block);
      const highlighting = lumine.tools.markdown.applySyntaxHighlighting(fragment, {
        renderMode: "fragment",
        syntaxScopeNameFunc: scopeForFenceName,
      });
      placeholder.replaceWith(fragment);
      // Fragment rendering inserts its editor synchronously; grammar loading
      // completes separately and must not produce an unhandled rejection.
      void Promise.resolve(highlighting).catch(() => {});
    }
    this.presentationLayoutRevision++;
    lumine.views.pollAfterNextUpdate?.();
  }

  // Code blocks are rendered as live editors, so the previous description has
  // to be torn down rather than just overwritten.
  clearDescription() {
    this.cancelDescriptionMath();
    this.descriptionGeneration++;
    this.descriptionContainer.inert = false;
    this.descriptionContainer.removeAttribute("aria-busy");
    for (const editorElement of this.descriptionContent.querySelectorAll("lumine-text-editor")) {
      editorElement.getModel().destroy();
    }
    this.descriptionContent.classList.remove("markdown-description");
    this.descriptionContent.replaceChildren();
    this.renderedDescription = null;
  }

  setDescriptionMoreLink(item) {
    const descriptionMoreURL = externalUrl(item.descriptionMoreURL);
    if (descriptionMoreURL != null) {
      this.descriptionMoreLink.style.display = "inline";
      this.descriptionMoreLink.setAttribute("href", descriptionMoreURL);
    } else {
      this.descriptionMoreLink.style.display = "none";
      this.descriptionMoreLink.setAttribute("href", "#");
    }
  }

  itemChanged({ suggestion, index }) {
    const items = this.visibleItems();
    const current = () => !this.disposed && this.visibleItems() === items;
    const layoutChanged = this.itemLayoutKeys[index] !== layoutKeyFor(suggestion);
    const identity = this.itemIdentities[index];
    if (
      identity &&
      suggestion.provider === identity.provider &&
      suggestion._lspSession === identity.session
    ) {
      this.rawSuggestionIdentities.set(suggestion, {
        identity,
        observedKey: descriptionKeyFor(suggestion),
      });
    } else {
      this.itemIdentities[index] = this.descriptionIdentityFor(suggestion);
    }
    if (index === this.selectedIndex) {
      this.cancelDescriptionMath(suggestion);
      this.retainedDescriptionItem = null;
      this.cancelDescriptionTransition();
      this.descriptionSelection = this.captureDescriptionSelection(this.visibleItems() || []);
    }
    // A full render queued for this frame already reads the replacement
    // from displayedItems, including labels on deferred rows.
    if (this.rowRequest?.pending && this.rowRequest.items === items) {
      if (index === this.selectedIndex) this.detailsSettled(suggestion);
      return;
    }
    lumine.views.updateDocument(() => {
      if (!current() || items[index] !== suggestion) return;
      const row = this.rowAt(index);
      if (row && row !== this.sizingRow) this.renderItem(suggestion, index);
      else if (this.extraItems && index >= this.extraItemsIndex)
        this.extraItems[index - this.extraItemsIndex] = suggestion;
      this.updateDescription();
      this.updateInputAccessibility();
    });
    if (layoutChanged) {
      this.resetColumnMeasurements();
      this.presentationLayoutRevision++;
      const request = (this.layoutRequest = {});
      lumine.views.updateDocument(() => {
        if (!current() || this.layoutRequest !== request) return;
        this.prepareLayoutMeasurement();
        lumine.views.readDocument(() => {
          if (!current() || this.layoutRequest !== request) return;
          // Resolving a label can change the columns after the user has
          // scrolled away from the selected suggestion.
          this.readUIPropsFromDOM({ preserveScroll: true });
          this.model.refitOverlay?.();
        });
      });
    }
    if (index === this.selectedIndex) this.detailsSettled(suggestion);
  }

  detailsSettled(suggestion) {
    if (
      this.getSelectedItem() === suggestion &&
      (this.element.hasAttribute("data-initializing") ||
        this.element.hasAttribute("data-render-pending"))
    ) {
      const generation = this.initialPresentationGeneration;
      lumine.views.readDocument(() => {
        if (this.getSelectedItem() === suggestion) {
          this.domWindow.clearTimeout(this.initialPresentationTimeout);
          this.initialPresentationTimeout = null;
          this.finishInitialPresentation(generation);
        }
      });
    }
  }

  itemsChanged() {
    if (this.model && this.model.items && this.model.items.length) {
      if (this.rowRequest?.items === this.visibleItems()) return;
      return this.render();
    } else {
      // The model still publishes cancellations (including IME updates).
      // Once the last rows have been retired there is no DOM work left.
      if (
        !this.rowRequest &&
        !this.renderedDescription &&
        !this.element.hasAttribute("data-render-pending")
      )
        return;
      this.rowRequest = null;
      this.resetColumnMeasurements();
      this.cancelExtraItems();
      this.cancelInitialPresentation();
      this.cancelDescriptionTransition();
      this.element.removeAttribute("data-render-pending");
      this.clearInputAccessibility();
      this.descriptionSelection = null;
      this.retainedDescriptionItem = null;
      this.itemIdentities = [];
      this.itemLayoutKeys = [];
      this.clearDescription();
      this.descriptionContainer.style.display = "none";
      return lumine.views.updateDocument(this.returnItemsToPool.bind(this, 0));
    }
  }

  render() {
    if (this.disposed) return;
    // During a selection change the rendered description still belongs to
    // the previous row. A refreshed list must not retain it as the new row's.
    const transitioning = this.pendingDescriptionItem !== null;
    this.cancelDescriptionTransition();
    const firstRender = !this.hasRendered;
    if (firstRender || !this.element.isConnected) {
      this.cancelInitialPresentation();
      this.element.setAttribute("data-render-pending", "");
    }
    this.hasRendered = true;
    const items = this.visibleItems() || [];
    const previous = this.descriptionSelection;
    this.itemIdentities = items.map((item) => this.descriptionIdentityFor(item));
    const current = this.captureDescriptionSelection(items);
    this.retainedDescriptionItem = null;
    if (
      !transitioning &&
      previous?.unique &&
      current?.unique &&
      sameDescriptionIdentity(previous.identity, current.identity) &&
      sameDescriptionSource(previous.item, current.item) &&
      current.editor &&
      current.editor === previous.editor &&
      current.grammar === previous.grammar &&
      current.row === previous.row &&
      current.wordStart === previous.wordStart &&
      this.element.isConnected &&
      typeof current.item.provider?.getSuggestionDetailsOnSelect === "function"
    ) {
      if (
        !current.item.description &&
        !current.item.descriptionMarkdown &&
        (this.renderedDescription?.markdown || this.renderedDescription?.description)
      ) {
        this.retainedDescriptionItem = current.item;
        // The text still describes this symbol, but a preview has no
        // authority to follow the previous response's links.
        if (getCompletionItemContext(current.item)?.provisional)
          this.descriptionContainer.inert = true;
      }
      // Resolve can add a signature or labels. Dropping them between two
      // requests for the same symbol shifts every word in the popup. Keep
      // only plain display strings, never edits, links or provider objects.
      for (const field of ["leftLabel", "rightLabel", "displayTextDetail"]) {
        const label = previous.labels?.[field] ?? previous.item[field];
        if (current.item[field] == null && typeof label === "string" && label)
          (current.labels ??= {})[field] = label;
      }
    }
    this.descriptionSelection = current;
    if (!this.retainedDescriptionItem) this.cancelDescriptionMath(current?.item);
    if ((firstRender || !this.element.isConnected) && this.shouldWaitForDetails(current?.item)) {
      this.deferInitialPresentation();
    }
    if (lumine.views.pollAfterNextUpdate) {
      lumine.views.pollAfterNextUpdate();
    }

    this.scheduleRows(items);
  }

  scheduleRows(items) {
    // Providers can publish several complete lists before a frame. Only
    // render the one still owned by the model, including its initial fit.
    const request = (this.rowRequest = { items, pending: true });
    this.layoutRequest = null;
    const current = () =>
      !this.disposed && this.rowRequest === request && this.visibleItems() === items;
    lumine.views.updateDocument(() => {
      if (!current()) return;
      request.pending = false;
      const previousMargin = this.uiProps?.marginLeft;
      const reused = this.renderItems();
      lumine.views.readDocument(() => {
        if (!current()) return;
        // Even a zero scrollTop write can force layout. Reset after the
        // editor and popup have both written their rows, before measuring.
        if (!this.viewport) this.scroller.scrollTop = 0;
        if (!reused) this.readUIPropsFromDOM();
        // A new or restored label can move the word column inside a popup
        // that is still at its minimum width. ResizeObserver misses margins.
        // The initial presentation already fits its own overlay.
        if (
          previousMargin != null &&
          previousMargin !== this.uiProps.marginLeft &&
          this.model.overlayDecoration &&
          !this.layoutRequest &&
          this.element.isConnected &&
          !this.element.hasAttribute("data-render-pending")
        )
          this.model.refitOverlay();
      });
    });
  }

  prepareForOverlayMount() {
    this.resetColumnMeasurements();
    // On a cold open the model already published its items before this view
    // subscribed. Queue their DOM write now, before the overlay's first read.
    if (!this.hasRendered) return this.render();
    this.cancelInitialPresentation();
    this.element.setAttribute("data-render-pending", "");
    if (this.shouldWaitForDetails(this.getSelectedItem())) this.deferInitialPresentation();
  }

  shouldWaitForDetails(item) {
    return (
      typeof item?.provider?.getSuggestionDetailsOnSelect === "function" &&
      !item.description &&
      !item.descriptionMarkdown &&
      !this.model.hasSettledDetails(item)
    );
  }

  deferInitialPresentation() {
    this.cancelInitialPresentation();
    const item = this.getSelectedItem();
    // Informational details may deliberately wait for the first paint.
    // Fit the list for late documentation without blocking that paint.
    if (item?.detailsAreInformational === true || getCompletionItemContext(item)?.provisional) {
      this.reserveInitialDescription = true;
      return;
    }
    const generation = this.initialPresentationGeneration;
    this.element.setAttribute("data-initializing", "");
    // A fast resolve belongs in the first visible frame, otherwise the small
    // list can paint below the caret and immediately flip above with its docs.
    // A slow provider must still leave the list usable after a bounded wait.
    this.initialPresentationTimeout = this.domWindow.setTimeout(() => {
      lumine.views.readDocument(() => this.finishInitialPresentation(generation, true));
    }, INITIAL_DESCRIPTION_WAIT_MS);
  }

  needsRoomAbove() {
    const overlay = this.element.closest("lumine-overlay");
    if (overlay?.dataset.overlayPosition !== "below") return false;
    const rect = this.element.getBoundingClientRect();
    const style = this.domWindow.getComputedStyle(this.descriptionContainer);
    const possibleHeight =
      rect.height +
      parseFloat(this.domWindow.getComputedStyle(this.descriptionContent).maxHeight) +
      parseFloat(style.paddingTop) +
      parseFloat(style.paddingBottom);
    return rect.top + possibleHeight > this.domWindow.innerHeight && possibleHeight < rect.top;
  }

  finishInitialPresentation(generation, timedOut = false, side) {
    if (
      this.disposed ||
      generation !== this.initialPresentationGeneration ||
      (!this.element.hasAttribute("data-initializing") &&
        !this.element.hasAttribute("data-render-pending"))
    ) {
      return;
    }
    if (timedOut || getCompletionItemContext(this.getSelectedItem())?.provisional)
      this.reserveInitialDescription = true;
    const awaitingDetails =
      this.descriptionContainer.style.display === "none" &&
      this.shouldWaitForDetails(this.getSelectedItem());
    if (
      this.element.hasAttribute("data-initializing") &&
      awaitingDetails &&
      !this.reserveInitialDescription
    )
      return;
    if (!this.element.isConnected || !this.model.overlayDecoration) return;
    if (this.initialPresentationFit) return this.initialPresentationFit.promise;
    const fit = {
      generation,
      editor: this.model.activeEditor,
      decoration: this.model.overlayDecoration,
      item: this.getSelectedItem(),
      descriptionGeneration: this.descriptionGeneration,
      layoutRevision: this.presentationLayoutRevision,
    };
    this.initialPresentationFit = fit;
    let updated;
    try {
      updated = side ? this.model.setOverlaySide(side) : this.model.refitOverlay();
    } catch (error) {
      if (this.initialPresentationFit === fit) this.initialPresentationFit = null;
      throw error;
    }
    if (!updated) {
      if (this.initialPresentationFit === fit) this.initialPresentationFit = null;
      return;
    }
    fit.promise = updated.then(() => {
      if (this.initialPresentationFit !== fit) return;
      this.initialPresentationFit = null;
      if (
        this.disposed ||
        generation !== this.initialPresentationGeneration ||
        !this.element.isConnected ||
        this.model.activeEditor !== fit.editor ||
        this.model.overlayDecoration !== fit.decoration ||
        fit.decoration.isDestroyed()
      )
        return;
      // A newer selection or description needs its own measured editor update.
      // Repeated reads of the same layout share one fit rather than queuing a
      // self-sustaining sequence of decoration updates.
      if (
        this.getSelectedItem() !== fit.item ||
        this.descriptionGeneration !== fit.descriptionGeneration ||
        this.presentationLayoutRevision !== fit.layoutRevision
      ) {
        return this.finishInitialPresentation(generation);
      }
      // Only the completed editor update has the mounted overlay's position.
      // Reserve room for late docs before revealing it, at most once per fit.
      if (!side && this.reserveInitialDescription && awaitingDetails && this.needsRoomAbove())
        return this.finishInitialPresentation(generation, false, "above");
      this.cancelInitialPresentation();
      this.element.removeAttribute("data-render-pending");
      this.updateInputAccessibility();
      if (this.renderedDescription?.pendingMath) this.startDescriptionMath();
    });
    return fit.promise;
  }

  cancelInitialPresentation() {
    this.domWindow.clearTimeout(this.initialPresentationTimeout);
    this.initialPresentationTimeout = null;
    this.reserveInitialDescription = false;
    this.initialPresentationFit = null;
    this.initialPresentationGeneration++;
    this.element.removeAttribute("data-initializing");
  }

  deferDescriptionTransition(item) {
    if (
      !item ||
      item.description ||
      item.descriptionMarkdown ||
      typeof item.provider?.getSuggestionDetailsOnSelect !== "function" ||
      !this.element.isConnected ||
      this.element.hasAttribute("data-initializing") ||
      !(this.renderedDescription?.markdown || this.renderedDescription?.description)
    )
      return;
    this.pendingDescriptionItem = item;
    // Hold the existing panel briefly while the selected row resolves. Its
    // previous links must not act on behalf of the newly selected suggestion.
    this.descriptionContainer.inert = true;
    this.descriptionContainer.setAttribute("aria-busy", "true");
    const generation = this.descriptionTransitionGeneration;
    const delay =
      item.detailsAreInformational === true
        ? INFORMATIONAL_TRANSITION_WAIT_MS
        : DESCRIPTION_TRANSITION_WAIT_MS;
    this.descriptionTransitionTimeout = this.domWindow.setTimeout(() => {
      lumine.views.updateDocument(() => {
        if (
          this.disposed ||
          generation !== this.descriptionTransitionGeneration ||
          this.getSelectedItem() !== this.pendingDescriptionItem
        )
          return;
        this.cancelDescriptionTransition();
        this.updateDescription();
      });
    }, delay);
  }

  cancelDescriptionTransition() {
    this.domWindow.clearTimeout(this.descriptionTransitionTimeout);
    this.descriptionTransitionTimeout = null;
    this.descriptionTransitionGeneration++;
    this.pendingDescriptionItem = null;
  }

  descriptionIdentityFor(item) {
    if (typeof item?.provider?.getSuggestionDetailsOnSelect !== "function") return null;
    const observedKey = descriptionKeyFor(item);
    let record = this.rawSuggestionIdentities.get(item);
    if (
      !record ||
      record.observedKey !== observedKey ||
      record.identity.provider !== item.provider ||
      record.identity.session !== item._lspSession
    ) {
      const identity = {
        provider: item.provider,
        session: item._lspSession,
        // Capture before resolve adds signatures or labels. Prefix and edit
        // ranges change while the user types and do not identify a symbol.
        key: observedKey,
      };
      record = { identity, observedKey };
      this.rawSuggestionIdentities.set(item, record);
    }
    return record.identity;
  }

  captureDescriptionSelection(items) {
    const item = items[this.selectedIndex];
    if (!item) return null;
    const identities = this.itemIdentities;
    const identity = identities[this.selectedIndex];
    const editor = this.model.activeEditor;
    const position = editor?.getCursorBufferPosition();
    return {
      item,
      identity,
      unique:
        identity != null &&
        !identities.some(
          (candidate, index) =>
            index !== this.selectedIndex && sameDescriptionIdentity(identity, candidate),
        ),
      editor,
      grammar: editor?.getGrammar(),
      row: position?.row,
      wordStart: position ? position.column - (item.replacementPrefix?.length || 0) : null,
    };
  }

  moveSelectionUp() {
    if (this.selectedIndex > 0) {
      return this.setSelectedIndex(this.selectedIndex - 1);
    } else if (this.moveToCancel) {
      this.model.activeEditor.moveUp(1);
      return this.model.cancel();
    } else {
      return this.setSelectedIndex(this.visibleItems().length - 1);
    }
  }

  moveSelectionDown() {
    if (this.selectedIndex < this.visibleItems().length - 1) {
      return this.setSelectedIndex(this.selectedIndex + 1);
    } else if (this.moveToCancel) {
      this.model.activeEditor.moveDown(1);
      return this.model.cancel();
    } else {
      return this.setSelectedIndex(0);
    }
  }

  moveSelectionPageUp() {
    const newIndex = Math.max(0, this.selectedIndex - this.maxVisibleSuggestions);

    if (this.selectedIndex !== newIndex) {
      return this.setSelectedIndex(newIndex);
    }
    if (this.moveToCancel) {
      this.model.activeEditor.pageUp();
      return this.model.cancel();
    }
  }

  moveSelectionPageDown() {
    const itemsLength = this.visibleItems().length;
    const newIndex = Math.min(itemsLength - 1, this.selectedIndex + this.maxVisibleSuggestions);

    if (this.selectedIndex !== newIndex) {
      return this.setSelectedIndex(newIndex);
    }
    if (this.moveToCancel) {
      this.model.activeEditor.pageDown();
      return this.model.cancel();
    }
  }

  moveSelectionToTop() {
    const newIndex = 0;

    if (this.moveToCancel) {
      this.model.activeEditor.moveToTop();
      return this.model.cancel();
    } else if (this.selectedIndex !== newIndex) {
      return this.setSelectedIndex(newIndex);
    }
  }

  moveSelectionToBottom() {
    const newIndex = this.visibleItems().length - 1;

    if (this.moveToCancel) {
      this.model.activeEditor.moveToBottom();
      return this.model.cancel();
    } else if (this.selectedIndex !== newIndex) {
      return this.setSelectedIndex(newIndex);
    }
  }

  setSelectedIndex(index) {
    return this.model.setSelectedIndex(index);
  }

  selectionChanged({ previousIndex, unpin }) {
    this.resetColumnMeasurements();
    const index = this.selectedIndex;
    const changed = index !== previousIndex;
    const items = this.visibleItems();
    if (unpin) this.itemIdentities[items.length - 1] = this.descriptionIdentityFor(items.at(-1));
    if (changed) this.retainedDescriptionItem = null;
    this.descriptionSelection = this.captureDescriptionSelection(items);
    if (changed) {
      this.cancelDescriptionMath();
      this.cancelDescriptionTransition();
      this.deferDescriptionTransition(this.getSelectedItem());
    }

    // Removing a pinned result changes the table's natural widths. Reapply
    // the measured columns and remove its temporary row as on a full refresh.
    if (unpin) return this.scheduleRows(items);

    // `renderItems` stops after `maxVisibleSuggestions + 1` rows, so index
    // `maxVisibleSuggestions + 1` is the first one that does not exist yet.
    // With a strict `>` it stayed unrendered and the highlight vanished.
    if (index >= this.maxVisibleSuggestions + 1) {
      lumine.views.updateDocument(this.renderExtraItems.bind(this));
    }

    return lumine.views.updateDocument(this.renderSelectedItem.bind(this));
  }

  visibleItems() {
    return this.model?.displayedItems ?? [];
  }

  getSelectedItem() {
    return this.model?.getSelectedItem();
  }

  resetColumnMeasurements() {
    this.measuredColumns = null;
    this.pendingColumns = null;
  }

  // The shared match style changes only color. With the same plain labels
  // in the same order, typing another letter does not resize the columns.
  // Rich content, windowed rows and a different port need a fresh fit.
  plainColumns(items) {
    if (
      this.selectedIndex !== 0 ||
      items.length > WINDOW_THRESHOLD ||
      items[0]?.description ||
      items[0]?.descriptionMarkdown ||
      this.retainedDescriptionItem ||
      this.descriptionSelection?.labels ||
      items.some(
        (item) =>
          item.className ||
          item.snippet ||
          item.iconHTML != null ||
          item.leftLabelHTML != null ||
          item.rightLabelHTML != null,
      )
    )
      return null;
    return items.map(layoutKeyFor);
  }

  renderItems() {
    if (this.disposed) return;
    this.wheelScroll.interrupt();
    const items = this.visibleItems();
    // A windowed list needs its initial offset to choose which rows to mount.
    if (items.length > WINDOW_THRESHOLD) this.scroller.scrollTop = 0;
    const columns = this.plainColumns(items);
    const measured = this.measuredColumns;
    const initialCount = Math.min(
      items.length,
      Math.max(this.maxVisibleSuggestions + 1, this.selectedIndex + 1),
    );
    const compatible =
      columns &&
      measured &&
      this.element.isConnected &&
      this.descriptionContainer.style.display === "none" &&
      measured.windowWidth === this.domWindow.innerWidth &&
      measured.style === this.element.style.cssText &&
      measured.limit === this.maxVisibleSuggestions &&
      measured.follows === this.suggestionListFollows &&
      !this.element.hasAttribute("data-render-pending") &&
      this.selectedLi === this.ol.firstChild &&
      !this.sizingRow;
    // A shorter list needs different rows, but can have exactly the same
    // column widths. Keep the last fit for the post-measurement comparison.
    const sameRows = compatible && this.ol.children.length === initialCount;
    const unchanged =
      sameRows &&
      columns.length === this.itemLayoutKeys.length &&
      columns.every((key, index) => key === this.itemLayoutKeys[index]);
    const key = unchanged ? undefined : shortListKey(columns);
    let cached = compatible && key && measured.recent.get(key);
    if (
      compatible &&
      !unchanged &&
      !cached &&
      measured.words &&
      columns.length <= measured.words.size &&
      columns.every((column) => measured.words.has(column))
    )
      cached = measured.fit;
    if (unchanged || cached) {
      // Reversing the input can cross the minimum width or restore rows
      // beyond the viewport. Only the measurements belong to the old list.
      if (!sameRows) {
        this.cancelExtraItems();
        this.returnItemsToPool(initialCount);
        this.scroller.style.scrollbarGutter =
          items.length > this.maxVisibleSuggestions ? "stable" : "";
      }
      this.itemLayoutKeys = columns;
      for (let index = 0; index < initialCount; index++) {
        if (unchanged) {
          const row = this.ol.children[index];
          this.updateOptionId(row, items[index]);
          this.renderWord(items[index], rowParts.get(row).word);
        } else this.renderItem(items[index], index, columns[index]);
      }
      this.extraItemsIndex = initialCount;
      this.extraItems = items.length > initialCount ? items.slice(initialCount) : null;
      if (cached && cached !== measured.fit) {
        Object.assign(this.uiProps, cached);
        this.updateUIForChangedProps({ preserveScroll: true, marginLeft: cached.marginLeft });
        measured.fit = cached;
        measured.words = null;
        measured.style = this.element.style.cssText;
      } else if (cached) this.updateDeferredItemsHeight();
      this.updateDescription();
      this.updateInputAccessibility();
      return true;
    }
    this.measuredColumns = null;
    this.pendingColumns = columns ? { key, previous: compatible ? measured : null } : null;
    this.presentationLayoutRevision++;
    this.cancelExtraItems();
    this.sizingRow?.remove();
    this.sizingRow = null;
    this.releaseColumnWidths();
    this.itemLayoutKeys = columns || [];
    // The first table has no measured max-height yet. Give its overflowing
    // rows the same scrollbar reservation they will have on the next key.
    this.scroller.style.scrollbarGutter = items.length > this.maxVisibleSuggestions ? "stable" : "";
    if (items.length > WINDOW_THRESHOLD) {
      this.renderWindow(items);
      this.updateDescription();
      return;
    }
    for (let index = 0; index < initialCount; index++) {
      this.renderItem(items[index], index, columns?.[index]);
    }
    // Old deferred rows belong to the previous list and must not affect this
    // list's first measurement or appear at its previous scroll position.
    this.returnItemsToPool(initialCount);
    // Defer the rendering of suggestions that are not initially visible
    if (items.length > initialCount) {
      this.extraItems = items.slice(initialCount);
      this.extraItemsIndex = initialCount;
      this.renderSizingRow(this.extraItems);
    }

    // Show only the selected documentation. Rendering another item's longest
    // description for measurement exposes a temporary layout and code editor.
    this.updateDescription();
  }

  rowAt(index) {
    return this.viewport ? this.viewport.elementAt(index) : this.ol.childNodes[index];
  }

  renderWindow(items) {
    this.returnItemsToPool(0);
    this.viewport = new ListViewport(this.scroller, this.ol, {
      estimate: this.uiProps?.itemHeight || 26,
      margin: 6,
      // Row zero owns the fixed column widths. Keep the active descendant
      // connected too, even when the pointer scrolls far from the selection.
      pinned: () => [0, this.selectedIndex],
      spacer: () => {
        const row = this.document.createElement("div");
        row.style.display = "table-row";
        return row;
      },
      mount: (index) => {
        const element = this.renderItem(items[index], index);
        return { element, destroy: () => this.nodePool.push(element) };
      },
    });
    // Providers may return the same suggestion twice or resolve it in place.
    // Index ownership lasts only for this publication.
    this.viewport.setItems(items.map((_, index) => index));
    this.renderSizingRow(items);
  }

  releaseColumnWidths() {
    this.element.style.width = null;
    this.ol.style.tableLayout = null;
    // Only the first row received explicit widths. It may already be in
    // the pool or belong to a retired viewport when the next list opens.
    if (this.fixedCells) {
      for (const cell of this.fixedCells) cell.style.width = null;
      this.fixedCells = null;
    }
  }

  prepareLayoutMeasurement() {
    this.resetColumnMeasurements();
    // Resolve can add a label to a column measured while it was empty. Drop
    // the old fixed widths before measuring the current list, including its
    // deferred rows, without resetting selection or scrolling.
    this.sizingRow?.remove();
    this.sizingRow = null;
    this.releaseColumnWidths();
    const items = this.visibleItems() || [];
    if (items.length > this.ol.children.length) this.renderSizingRow(items);
  }

  // Measure the capped list's columns without rendering its deferred rows or
  // their highlights. A collapsed row contributes widths but no visible row
  // or height; it is removed as soon as the measurements have been read.
  renderSizingRow(items) {
    const row = (this.sizingRow = this.document.createElement("li"));
    row.className = "sizing-row";
    row.setAttribute("aria-hidden", "true");
    const cells = ["icon-container", "left-label", "word-container", "right-label"].map(
      (className) => {
        const cell = this.document.createElement("span");
        cell.className = className;
        row.appendChild(cell);
        return cell;
      },
    );
    if (items.some((item) => item.iconHTML !== false && (item.type || item.iconHTML))) {
      const icon = this.document.createElement("i");
      icon.className = "icon";
      const letter = this.document.createElement("span");
      letter.className = "icon-letter";
      letter.textContent = "v";
      icon.appendChild(letter);
      cells[0].appendChild(icon);
    }
    const lines = [null, new Set(), new Set(), new Set()];
    for (const item of items) {
      for (const [column, text, html] of [
        [1, item.leftLabel, item.leftLabelHTML],
        [3, item.rightLabel, item.rightLabelHTML],
      ]) {
        if (!text && !html) continue;
        if (html == null && singleLine(text)) {
          lines[column].add(text);
          continue;
        }
        const label = this.document.createElement("span");
        label.className = "sizing-label";
        if (html != null) label.innerHTML = html;
        else label.textContent = text;
        cells[column].appendChild(label);
      }
      const text =
        typeof item.displayText === "string"
          ? item.displayText
          : item.snippet == null
            ? item.text
            : null;
      if ((item.displayTextDetail == null || item.displayTextDetail === "") && singleLine(text)) {
        lines[2].add(text);
        continue;
      }
      const content = this.document.createElement("span");
      content.className = "word-content sizing-word";
      const word = this.document.createElement("span");
      word.className = "word";
      word.appendChild(
        this.getDisplayFragment({ ...item, replacementPrefix: null, characterMatchIndices: [] }),
      );
      content.appendChild(word);
      const detail = this.document.createElement("span");
      detail.className = "word-detail";
      detail.textContent = item.displayTextDetail ?? "";
      content.appendChild(detail);
      cells[2].appendChild(content);
    }
    for (const column of [1, 2, 3]) {
      if (!lines[column].size) continue;
      const block = this.document.createElement("span");
      if (column === 2) {
        block.className = "word-content sizing-word";
        const word = this.document.createElement("span");
        word.className = "word sizing-lines";
        word.textContent = [...lines[column]].join("\n");
        block.appendChild(word);
      } else {
        block.className = "sizing-label sizing-lines";
        block.textContent = [...lines[column]].join("\n");
      }
      cells[column].appendChild(block);
    }
    this.ol.appendChild(row);
  }

  // The tail of the list, rendered a chunk at a time. Building all of it in
  // one pass is up to `maxItems` DOM writes in the frame the user scrolled,
  // and the list is scrolled while they are still typing into it. The rest is
  // handed to the next frame — `lumine.views.updateDocument` alone would not do,
  // since writes queued during a document update are drained in the same one.
  renderExtraItems() {
    if (!this.extraItems) {
      return;
    }

    // Never stop short of the selected row: `renderSelectedItem` runs straight
    // after this when a jump caused it, and needs the node to exist to move the
    // highlight onto it.
    const count = Math.max(
      EXTRA_ITEM_CHUNK_SIZE,
      this.selectedIndex - this.extraItemsIndex + 1 || 0,
      // A scrollbar drag can jump straight into the reserved tail. Fill its
      // viewport in this update instead of leaving blank space for frames.
      this.uiProps?.itemHeight
        ? Math.ceil(
            (this.scroller.scrollTop + this.scroller.clientHeight) / this.uiProps.itemHeight,
          ) - this.extraItemsIndex
        : 0,
    );
    const chunk = this.extraItems.splice(0, count);
    for (let index = 0; index < chunk.length; index++) {
      this.renderItem(chunk[index], this.extraItemsIndex + index);
    }
    this.extraItemsIndex += chunk.length;
    this.updateDeferredItemsHeight();

    if (!this.extraItems.length) {
      this.extraItemsFrame.cancel();
      this.extraItems = null;
      this.fillingTail = false;
      return;
    }

    this.fillingTail = true;
    const pendingItems = this.extraItems;
    const ownerWindow = this.domWindow;
    this.extraItemsFrame.schedule(ownerWindow, () => {
      lumine.views.updateDocument(() => {
        if (
          this.extraItems === pendingItems &&
          this.domWindow === ownerWindow &&
          !this.extraItemsFrame.pending
        )
          this.renderExtraItems();
      });
    });
  }

  // Drops the pending tail. A frame left in flight would otherwise render the
  // previous list's items into the new one.
  cancelExtraItems() {
    this.viewport?.dispose();
    this.viewport = null;
    this.extraItemsFrame.cancel();
    this.fillingTail = false;
    this.extraItems = null;
    this.updateDeferredItemsHeight();
  }

  updateDeferredItemsHeight() {
    // Keep the full scroll range while rows are built in chunks. The spacer
    // lives outside the table so it cannot stretch rows or affect row indexes.
    this.spacer.style.height = `${(this.extraItems?.length || 0) * (this.uiProps?.itemHeight || 0)}px`;
  }

  returnItemsToPool(pivotIndex) {
    if (!this.ol) {
      return;
    }

    let li = this.ol.childNodes[pivotIndex];
    while (this.ol != null && li) {
      li.remove();
      if (li === this.sizingRow) this.sizingRow = null;
      else this.nodePool.push(li);
      li = this.ol.childNodes[pivotIndex];
    }
  }

  renderSelectedItem() {
    if (this.disposed) return;
    const selectedLi = this.viewport
      ? this.viewport.ensure(this.selectedIndex)
      : this.rowAt(this.selectedIndex);
    if (this.selectedLi !== selectedLi && this.selectedLi?.classList) {
      this.selectedLi.classList.remove("selected");
      this.selectedLi.setAttribute("aria-selected", "false");
    }

    this.selectedLi = selectedLi;
    if (this.selectedLi != null) {
      this.selectedLi.classList.add("selected");
      this.selectedLi.setAttribute("aria-selected", "true");
      this.updateInputAccessibility();
      this.scrollSelectedItemIntoView();
      return this.updateDescription();
    }
    this.clearInputAccessibility();
  }

  updateInputAccessibility() {
    const editorElement = this.model?.overlayEditorElement;
    const input = editorElement?.getInputElement?.();
    if (
      !input ||
      !this.selectedLi?.isConnected ||
      this.element.hasAttribute("data-render-pending") ||
      this.element.hasAttribute("data-initializing")
    )
      return;

    const sameInput = this.accessibilityInput?.input === input;
    const label = sameInput
      ? this.accessibilityInput.previous["aria-label"]
      : input.getAttribute("aria-label");
    const attributes = {
      role: "combobox",
      "aria-label": label || editorElement.getAttribute("aria-label") || "Editor",
      "aria-autocomplete": "list",
      "aria-controls": this.ol.id,
      "aria-expanded": "true",
      "aria-activedescendant": this.selectedLi.id,
    };
    if (!sameInput) {
      this.clearInputAccessibility();
      this.accessibilityInput = {
        input,
        previous: Object.fromEntries(
          Object.keys(attributes).map((name) => [name, input.getAttribute(name)]),
        ),
      };
    }
    this.accessibilityInput.attributes = attributes;
    for (const [name, value] of Object.entries(attributes)) {
      if (input.getAttribute(name) !== value) input.setAttribute(name, value);
    }
  }

  clearInputAccessibility() {
    if (!this.accessibilityInput) return;
    const { input, previous, attributes } = this.accessibilityInput;
    this.accessibilityInput = null;
    for (const [name, value] of Object.entries(previous)) {
      if (input.getAttribute(name) !== attributes[name]) continue;
      if (value === null) input.removeAttribute(name);
      else input.setAttribute(name, value);
    }
  }

  // This is reading the DOM in the updateDOM cycle. If we dont, there is a flicker :/
  scrollSelectedItemIntoView() {
    this.wheelScroll.interrupt();
    // A selection can arrive before the initial measurement. The measured
    // update renders the selection again with its final row dimensions.
    if (!this.uiProps) return;
    if (this.viewport) {
      this.viewport.reveal(this.selectedIndex);
      return;
    }
    const { scrollTop } = this.scroller;
    const selectedItemTop = this.selectedLi.offsetTop;
    if (selectedItemTop < scrollTop) {
      // scroll up
      this.scroller.scrollTop = selectedItemTop;
      return;
    }

    const { itemHeight } = this.uiProps;
    const scrollerHeight = this.maxVisibleSuggestions * itemHeight + this.uiProps.paddingHeight;
    if (selectedItemTop + itemHeight > scrollTop + scrollerHeight) {
      // scroll down
      this.scroller.scrollTop = selectedItemTop - scrollerHeight + itemHeight;
    }
  }

  // Every subset of these words fits at the same minimum width. The icon
  // column stays uniform and the word cell takes any freed scrollbar space.
  // Keep the full fit for fractional widths: fixing the table can distribute
  // a fraction of a pixel back to the icon and move the word.
  measuredWords(naturalWidth) {
    const { columnWidths, clientWidth } = this.uiProps;
    if (
      !Number.isInteger(naturalWidth) ||
      columnWidths[1] !== 0 ||
      columnWidths[3] !== 0 ||
      columnWidths[0] + columnWidths[2] !== clientWidth ||
      this.domWindow.getComputedStyle(this.element).minWidth !== `${naturalWidth}px`
    )
      return null;
    const items = this.visibleItems();
    const icons = Boolean(items[0]?.type);
    if (
      !items.length ||
      !items.every(
        (item) =>
          Boolean(item.type) === icons &&
          !item.leftLabel &&
          !item.rightLabel &&
          !item.displayTextDetail &&
          singleLine(item.displayText ?? item.text),
      )
    )
      return null;
    return new Set(this.itemLayoutKeys);
  }

  readUIPropsFromDOM({ preserveScroll = false } = {}) {
    // A synchronous scheduler can run this read before the editor mounts
    // the overlay. Fixing a detached width of zero would constrain even
    // the subsequent mounted measurement to the stylesheet's minimum.
    if (this.disposed || !this.element.isConnected) return;
    if (!this.uiProps) {
      this.uiProps = {};
    }
    const naturalWidth = this.element.getBoundingClientRect().width;
    this.uiProps.width = Math.ceil(naturalWidth);
    this.uiProps.columnWidths = Array.from(
      this.ol.firstChild?.children || [],
      (cell) => cell.getBoundingClientRect().width,
    );
    // The gutter is already reserved. Read the available width with the
    // natural columns, before removing the sizing row or fixing the table.
    this.uiProps.clientWidth = this.scroller.clientWidth;
    this.uiProps.marginLeft = 0;
    this.uiProps.itemHeight = this.ol.firstChild?.getBoundingClientRect().height || 0;
    if (!this.uiProps.paddingHeight) {
      this.uiProps.paddingHeight =
        parseInt(this.domWindow.getComputedStyle(this.element)["padding-top"]) +
        parseInt(this.domWindow.getComputedStyle(this.element)["padding-bottom"]);
      if (!this.uiProps.paddingHeight) {
        this.uiProps.paddingHeight = 0;
      }
    }

    // The flexible word column starts at its final position during this
    // read. Capture it before changing the table or removing the sizing row.
    const pending = this.pendingColumns;
    const { width, clientWidth, itemHeight, columnWidths } = this.uiProps;
    const words = pending && !preserveScroll && this.measuredWords(naturalWidth);
    const flexibleWord = Boolean(words);
    this.uiProps.flexibleWord = flexibleWord;
    const naturalMargin =
      flexibleWord && this.suggestionListFollows === "Word"
        ? -rowParts.get(this.selectedLi).container.offsetLeft
        : undefined;
    // Removing the temporary row before reading the height forces a second
    // table layout. The collapsed row contributes no height.
    this.sizingRow?.remove();
    this.sizingRow = null;

    // Update UI during this read, so that when polling the document the latest
    // changes can be picked up.
    this.pendingColumns = null;
    const previous = pending?.previous?.fit;
    const sameFit =
      previous &&
      previous.width === width &&
      previous.clientWidth === clientWidth &&
      previous.flexibleWord === flexibleWord &&
      previous.itemHeight === itemHeight &&
      previous.columnWidths.length === columnWidths.length &&
      previous.columnWidths.every((value, i) => value === columnWidths[i]);
    const result = this.updateUIForChangedProps({
      preserveScroll,
      marginLeft: naturalMargin ?? (sameFit ? previous.marginLeft : undefined),
    });
    if (pending && !preserveScroll && itemHeight) {
      const recent = pending.previous?.recent ?? new Map();
      const fit = sameFit
        ? previous
        : {
            width,
            clientWidth,
            itemHeight,
            columnWidths,
            flexibleWord,
            marginLeft: this.uiProps.marginLeft,
          };
      if (pending.key) {
        recent.set(pending.key, fit);
        if (recent.size > 32) recent.delete(recent.keys().next().value);
      }
      this.measuredColumns = {
        recent,
        fit,
        words,
        windowWidth: this.domWindow.innerWidth,
        style: this.element.style.cssText,
        limit: this.maxVisibleSuggestions,
        follows: this.suggestionListFollows,
      };
    }
    if (
      this.element.hasAttribute("data-render-pending") ||
      this.element.hasAttribute("data-initializing")
    ) {
      this.finishInitialPresentation(this.initialPresentationGeneration);
    }
    return result;
  }

  updateUIForChangedProps({ preserveScroll, marginLeft }) {
    this.scroller.style["max-height"] =
      `${this.maxVisibleSuggestions * this.uiProps.itemHeight + this.uiProps.paddingHeight}px`;
    this.updateDeferredItemsHeight();
    if (
      this.viewport &&
      this.uiProps.itemHeight &&
      this.viewport.estimate !== this.uiProps.itemHeight
    )
      this.viewport.setGeometry(
        new ListGeometry(this.viewport.items.length, this.uiProps.itemHeight),
      );
    this.element.style.width = `${this.uiProps.width}px`;
    // Fix the measured columns as well as the outer box. Deferred rows can
    // contain longer labels; adding them must not move the visible word column.
    this.ol.style.tableLayout = "fixed";
    const totalWidth = this.uiProps.columnWidths.reduce((sum, width) => sum + width, 0);
    const iconWidth = this.uiProps.columnWidths[0] || 0;
    const textWidth = totalWidth - iconWidth;
    const scale = textWidth
      ? Math.min(1, Math.max(0, this.uiProps.clientWidth - iconWidth) / textWidth)
      : 1;
    this.fixedCells = Array.from(this.ol.firstChild?.children || []);
    this.fixedCells.forEach((cell, index) => {
      cell.style.boxSizing = "border-box";
      cell.style.width =
        index === 2 && this.uiProps.flexibleWord
          ? "auto"
          : `${this.uiProps.columnWidths[index] * (index === 0 ? 1 : scale)}px`;
    });
    if (this.suggestionListFollows === "Word") {
      // The fixed table may distribute rounding space differently from its
      // natural layout. Align against the final column, before it is painted.
      this.uiProps.marginLeft =
        marginLeft ?? -(rowParts.get(this.selectedLi)?.container.offsetLeft || 0);
      this.element.style["margin-left"] = `${this.uiProps.marginLeft}px`;
    } else {
      this.element.style.marginLeft = null;
    }
    if (!preserveScroll) {
      // The first row is already selected and at the top after renderItems.
      if (this.selectedIndex === 0 && this.selectedLi === this.rowAt(0))
        return this.updateInputAccessibility();
      return this.renderSelectedItem();
    }
  }

  // Splits the classes on spaces so as not to anger the DOM gods
  addClassToElement(element, classNames) {
    if (!classNames) {
      return;
    }
    const classes = classNames.split(" ");
    if (classes) {
      for (let i = 0; i < classes.length; i++) {
        let className = classes[i];
        className = className.trim();
        if (className) {
          element.classList.add(className);
        }
      }
    }
  }

  updateOptionId(row, suggestion) {
    const identity = getCompletionItemIdentity(suggestion);
    let id = this.optionIds.get(identity);
    if (!id) {
      id = `${this.ol.id}-${++this.nextOptionId}`;
      this.optionIds.set(identity, id);
    }
    if (row.id !== id) row.id = id;
  }

  renderItem(suggestion, index = 0, layoutKey) {
    const labels =
      this.descriptionSelection?.item === suggestion && this.descriptionSelection.labels;
    const presentation = labels ? { ...suggestion, ...labels } : suggestion;
    const {
      iconHTML,
      type,
      displayTextDetail,
      className,
      leftLabel,
      leftLabelHTML,
      rightLabel,
      rightLabelHTML,
    } = presentation;
    this.itemLayoutKeys[index] = layoutKey ?? layoutKeyFor(presentation);
    let li = this.rowAt(index);
    if (li === this.sizingRow) li = null;
    if (!li) {
      if (this.nodePool && this.nodePool.length > 0) {
        li = this.nodePool.pop();
      } else {
        this.rowTemplate ??= createRowTemplate(this.document);
        li = cloneRow(this.rowTemplate);
      }
      li.dataset.index = index;
      if (!this.viewport) this.ol.insertBefore(li, this.sizingRow || null);
    }

    this.updateOptionId(li, suggestion);
    const position = String(index + 1);
    const size = String(this.visibleItems().length || 1);
    if (li.getAttribute("aria-posinset") !== position) li.setAttribute("aria-posinset", position);
    if (li.getAttribute("aria-setsize") !== size) li.setAttribute("aria-setsize", size);
    const selected = index === this.selectedIndex;
    if (li.getAttribute("aria-selected") !== String(selected))
      li.setAttribute("aria-selected", String(selected));
    const base = selected ? "selected" : "";
    if (li.className !== base) li.className = base;
    if (className) this.addClassToElement(li, className);
    if (selected) this.selectedLi = li;

    // Keep the table cell: replacing row zero's cell loses its measured width
    // and redistributes the columns when asynchronous details arrive.
    const parts = rowParts.get(li);
    this.renderIcon(parts.icon, type, iconHTML);
    this.renderWord(suggestion, parts.word);
    renderLabel(parts.detail, displayTextDetail);
    renderLabel(parts.left, leftLabel, leftLabelHTML);
    renderLabel(parts.right, rightLabel, rightLabelHTML);
    return li;
  }

  renderIcon(iconContainer, type, iconHTML) {
    // Reuse only generated icons. Rich markup belongs to the provider and
    // must not survive a change to an ordinary suggestion in a pooled row.
    const sanitizedType = isString(type) ? type : "";
    if (
      iconHTML == null &&
      sanitizedType &&
      this.generatedIcons.get(iconContainer) === sanitizedType
    )
      return;
    this.generatedIcons.delete(iconContainer);
    iconContainer.replaceChildren();

    const sanitizedIconHTML = isString(iconHTML) ? iconHTML : undefined;
    if ((sanitizedIconHTML || sanitizedType) && iconHTML !== false) {
      let icon = this.document.createElement("i");
      icon.className = "icon";

      if (sanitizedIconHTML != null) {
        icon.innerHTML = sanitizedIconHTML;
      } else {
        let defaultIcon;

        // `hasOwn`, not a truthiness check: a suggestion of type
        // "constructor" would otherwise resolve through Object.prototype and
        // set the class name to the source of the Object function.
        if (Object.hasOwn(iconTypeToClass, sanitizedType)) {
          defaultIcon = this.document.createElement("i");
          defaultIcon.className = iconTypeToClass[sanitizedType];
        } else if (sanitizedType) {
          defaultIcon = this.document.createElement("span");
          defaultIcon.className = "icon-letter";
          defaultIcon.textContent = sanitizedType[0];
        }

        if (defaultIcon) {
          icon.appendChild(defaultIcon);
        }
      }

      if (type) {
        this.addClassToElement(icon, type);
      }

      iconContainer.appendChild(icon);
      if (iconHTML == null) this.generatedIcons.set(iconContainer, sanitizedType);
    }
  }

  getDisplayFragment(suggestion) {
    const fragment = this.document.createDocumentFragment();
    this.renderWord(suggestion, fragment);
    return fragment;
  }

  // Highlight the part already typed in plain words on screen while
  // syntax or the provider's new results are pending.
  // Only a provider response can change the list, ranking or insertion data.
  previewPrefix(context, isCurrent) {
    const { editor, position } = context;
    const { displayBufferPosition: start, overlayDecoration } = this.model;
    if (
      !start ||
      start.row !== position.row ||
      position.column <= start.column ||
      position.column - start.column > 256 ||
      !overlayDecoration ||
      this.viewport
    )
      return;
    const items = this.visibleItems();
    lumine.views.updateDocument(() => {
      if (
        !isCurrent() ||
        this.disposed ||
        !this.element.isConnected ||
        this.model.overlayDecoration !== overlayDecoration ||
        this.visibleItems() !== items ||
        this.model.activeEditor !== editor ||
        this.model.displayBufferPosition !== start ||
        context.buffer.getTextRevision() !== context.revision
      )
        return;
      const prefix = context.buffer.getTextInRange([start, position]);
      if (!/^[\p{L}\p{N}_]+$/u.test(prefix)) return;
      const count = Math.min(items.length, this.maxVisibleSuggestions + 1);
      if (this.ol.children.length !== count || this.sizingRow) return;
      for (let i = 0; i < count; i++) {
        const item = items[i];
        if (
          !canPreviewMatches(item) ||
          item.snippet ||
          item.textEdit ||
          item.ranges ||
          typeof item.text !== "string" ||
          (item.displayText != null && item.displayText !== item.text) ||
          !item.text.startsWith(prefix) ||
          !item.text.startsWith(item.replacementPrefix ?? "")
        )
          continue;
        const word = rowParts.get(this.rowAt(i))?.word;
        if (word) this.renderWord(item, word, prefix);
      }
    });
  }

  renderWord(suggestion, container, replacementPrefix = suggestion.replacementPrefix) {
    const { text, snippet, displayText } = suggestion;
    let replacementText = text;
    let snippetIndices;
    if (typeof displayText === "string") {
      replacementText = displayText;
    } else if (typeof snippet === "string") {
      replacementText = this.removeEmptySnippets(snippet);
      const snippets = this.snippetParser.findSnippets(replacementText);
      replacementText = this.removeSnippetsFromText(snippets, replacementText);
      snippetIndices = this.findSnippetIndices(snippets);
    }

    const indices = characterMatches(
      suggestion,
      replacementText,
      replacementPrefix,
      // Share the bounded prefix cache across fresh responses so deleting
      // back to a recent prefix can reuse its exact label matches.
      this.model?.overlayDecoration ?? this.model?.displayedItems,
    );
    if (!snippetIndices && !indices.length) {
      if (container.firstElementChild || container.textContent !== replacementText)
        container.textContent = replacementText;
      return;
    }

    // While typing a prefix, the same highlighted run grows one character
    // at a time. Keep both text nodes in place, even for fresh provider items.
    const span = container.firstChild;
    if (
      !snippetIndices &&
      span?.className === "character-match" &&
      container.childNodes.length === 2 &&
      container.lastChild.nodeType === 3 &&
      indices.length < replacementText.length &&
      indices.every((value, index) => value === index) &&
      !/[\uD800-\uDBFF]/.test(replacementText[indices.length - 1])
    ) {
      const prefix = replacementText.slice(0, indices.length);
      const suffix = replacementText.slice(indices.length);
      if (span.firstChild.data !== prefix) span.firstChild.data = prefix;
      if (container.lastChild.data !== suffix) container.lastChild.data = suffix;
      return;
    }
    const characterMatchIndices = new Set(indices);
    const fragment = this.document.createDocumentFragment();
    // Keep a run of matched letters together. A long prefix used to recreate
    // a span per UTF-16 unit on every key and split surrogate pairs in two.
    let parent = fragment;
    let start = 0;
    let highlighted = false;
    const flush = (end) => {
      if (end === start) return;
      const text = replacementText.slice(start, end);
      if (highlighted) {
        const span = this.document.createElement("span");
        span.className = "character-match";
        span.textContent = text;
        parent.appendChild(span);
      } else parent.appendChild(this.document.createTextNode(text));
      start = end;
    };
    for (let index = 0; index < replacementText.length;) {
      const open = snippetIndices?.[index];
      if (open === SnippetStart || open === SnippetStartAndEnd) {
        flush(index);
        parent = this.document.createElement("span");
        parent.className = "snippet-completion";
        fragment.appendChild(parent);
      }
      const pair = replacementText.codePointAt(index) > 0xffff;
      const matched =
        characterMatchIndices.has(index) || (pair && characterMatchIndices.has(index + 1));
      if (highlighted !== matched) {
        flush(index);
        highlighted = matched;
      }
      index += pair ? 2 : 1;
      const close = snippetIndices?.[index - 1];
      if (close === SnippetEnd || close === SnippetStartAndEnd) {
        flush(index);
        parent = fragment;
      }
    }
    flush(replacementText.length);
    container.replaceChildren(fragment);
  }

  removeEmptySnippets(text) {
    if (!text || !text.length || text.indexOf("$") === -1) {
      return text;
    } // No snippets
    return text.replace(this.emptySnippetGroupRegex, ""); // Remove all occurrences of $0 or ${0} or ${0:}
  }

  // Will convert 'abc(${1:d}, ${2:e})f' => 'abc(d, e)f'
  //
  // * `snippets` {Array} from `SnippetParser.findSnippets`
  // * `text` {String} to remove snippets from
  //
  // Returns {String}
  removeSnippetsFromText(snippets, text) {
    if (!text || !text.length || !snippets || !snippets.length) {
      return text;
    }
    let index = 0;
    let result = "";
    for (const { snippetStart, snippetEnd, body } of snippets) {
      result += text.slice(index, snippetStart) + body;
      index = snippetEnd + 1;
    }
    if (index !== text.length) {
      result += text.slice(index, text.length);
    }
    result = result.replace(this.slashesInSnippetRegex, "\\");
    return result;
  }

  // Computes the indices of snippets in the resulting string from
  // `removeSnippetsFromText`.
  //
  // * `snippets` {Array} from `SnippetParser.findSnippets`
  //
  // e.g. A replacement of 'abc(${1:d})e' is replaced to 'abc(d)e' will result in
  //
  // `{4: SnippetStartAndEnd}`
  //
  // Returns {Object} of {index: SnippetStart|End|StartAndEnd}
  findSnippetIndices(snippets) {
    if (!snippets) {
      return;
    }
    const indices = {};
    let offsetAccumulator = 0;
    for (const { snippetStart, snippetEnd, body } of snippets) {
      const bodyLength = body.length;
      const snippetLength = snippetEnd - snippetStart + 1;
      const startIndex = snippetStart - offsetAccumulator;
      const endIndex = startIndex + bodyLength - 1;
      offsetAccumulator += snippetLength - bodyLength;

      if (startIndex === endIndex) {
        indices[startIndex] = SnippetStartAndEnd;
      } else {
        indices[startIndex] = SnippetStart;
        indices[endIndex] = SnippetEnd;
      }
    }

    return indices;
  }

  dispose() {
    this.disposed = true;
    this.rowRequest = null;
    this.resetColumnMeasurements();
    this.clearInputAccessibility();
    this.cancelInitialPresentation();
    this.cancelDescriptionTransition();
    this.retainedDescriptionItem = null;
    this.descriptionSelection = null;
    this.itemIdentities = [];
    this.itemLayoutKeys = [];
    this.cancelExtraItems();
    this.clearDescription();
    this.subscriptions.dispose();
    this.element.remove();
  }
};
