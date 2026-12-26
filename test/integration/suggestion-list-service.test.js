const { describe, beforeEach, afterEach, it, mock } = require("node:test");
const assert = require("node:assert/strict");
beforeEach(require("../../spec/spec-helper").prepare);
const { CompositeDisposable, Disposable } = require("lumine");

describe("autocomplete.suggestion-list", () => {
  let listService, watchEditor, registrations, center, embedded;

  beforeEach(async () => {
    const textGrammar = await lumine.packages.activatePackage("language-text");
    await textGrammar.resourceLoadPromise;

    globalThis.attachToDOM(lumine.workspace.getElement());
    const hub = lumine.packages.serviceHub;
    registrations = new CompositeDisposable(
      hub.consume("autocomplete.suggestion-list", "^1.0.0", (service) => {
        listService = service;
        return new Disposable(() => (listService = undefined));
      }),
      hub.consume("autocomplete.watch-editor", "^1.0.0", (service) => {
        watchEditor = service;
        return new Disposable(() => (watchEditor = undefined));
      }),
    );
    center = await lumine.workspace.open();
    center.element.focus();
  });

  afterEach(async () => {
    registrations.dispose();
    embedded?.destroy();
    embedded = null;
    center.destroy();
    await lumine.packages.deactivatePackage("autocomplete");
  });

  function buildEmbeddedEditor() {
    embedded = lumine.workspace.buildTextEditor({ mini: true });
    embedded.setGrammar(lumine.grammars.grammarForScopeName("text.plain"));
    lumine.workspace.getElement().append(embedded.element);
    embedded.setText("wrod");
    embedded.setCursorBufferPosition([0, 2]);
    return embedded;
  }

  it("publishes passively and retires the facade with its package generation", async () => {
    assert.equal(listService, undefined);
    assert.equal(lumine.packages.isPackageActive("autocomplete"), false);
    await lumine.packages.activatePackage("autocomplete");
    const retiredService = listService;
    assert.notEqual(retiredService, undefined);

    await lumine.packages.deactivatePackage("autocomplete");
    assert.equal(listService, undefined);
    const { mainModule } = await lumine.packages.activatePackage("autocomplete");
    assert.notEqual(listService, retiredService);
    const findSuggestions = mock.method(
      mainModule.autocompleteManager,
      "findSuggestions",
      () => {},
    );
    assert.equal(retiredService.activate(center), undefined);
    assert.equal(retiredService.cancel(center), undefined);
    assert.equal(findSuggestions.mock.callCount(), 0);
  });

  it("shows only the supplied suggestions in the requested watched mini editor", async () => {
    const { mainModule } = await lumine.packages.activatePackage("autocomplete");
    const { suggestionList } = mainModule.autocompleteManager;
    const editor = buildEmbeddedEditor();
    const getSuggestions = mock.fn();
    registrations.add(
      lumine.packages.serviceHub.provide("autocomplete.provider", "1.0.0", {
        labels: ["embedded"],
        scopeSelector: "*",
        getSuggestions,
      }),
    );
    const ranges = [
      [
        [0, 0],
        [0, 4],
      ],
    ];
    const suggestions = [
      { text: "word", ranges },
      { text: "ward", ranges },
    ];

    await listService.activate(editor, { suggestions });
    assert.equal(suggestionList.isActive(), false);
    registrations.add(watchEditor(editor, ["embedded"]));
    await listService.activate(editor, { suggestions });

    assert.equal(suggestionList.activeEditor, editor);
    assert.deepEqual(
      suggestionList.items.map((item) => item.text),
      ["word", "ward"],
    );
    assert.equal(getSuggestions.mock.callCount(), 0);
    assert.equal(center.element.classList.contains("autocomplete-active"), false);

    listService.cancel(center);
    assert.equal(suggestionList.activeEditor, editor);
    listService.cancel(editor);
    assert.equal(suggestionList.isActive(), false);
  });

  it("queries providers manually and cancels pending work only for the requested editor", async () => {
    await lumine.packages.activatePackage("autocomplete");
    const editor = buildEmbeddedEditor();
    registrations.add(watchEditor(editor, ["embedded"]));
    const getSuggestions = mock.fn(
      ({ signal }) => new Promise((resolve) => signal.addEventListener("abort", () => resolve([]))),
    );
    registrations.add(
      lumine.packages.serviceHub.provide("autocomplete.provider", "1.0.0", {
        labels: ["embedded"],
        scopeSelector: "*",
        getSuggestions,
      }),
    );

    const request = listService.activate(editor);
    await conditionPromise(() => getSuggestions.mock.callCount() > 0);
    const [options] = getSuggestions.mock.calls.at(-1).arguments;
    assert.equal(options.editor, editor);
    assert.equal(options.activatedManually, true);
    listService.cancel(center);
    assert.equal(options.signal.aborted, false);
    listService.cancel(editor);
    assert.equal(options.signal.aborted, true);
    await request;
  });

  it("confirms a sole supplied correction using its entire replacement range", async () => {
    await lumine.packages.activatePackage("autocomplete");
    lumine.config.set("autocomplete.enableAutoConfirmSingleSuggestion", true);
    const editor = buildEmbeddedEditor();
    registrations.add(watchEditor(editor, ["embedded"]));

    await listService.activate(editor, {
      suggestions: [
        {
          text: "word",
          ranges: [
            [
              [0, 0],
              [0, 4],
            ],
          ],
        },
      ],
    });

    assert.equal(editor.getText(), "word");
    assert.equal(center.getText(), "");
  });
});
