const { CompositeDisposable, Disposable } = require("lumine");

describe("autocomplete.suggestion-list", () => {
  let listService, watchEditor, registrations, center, embedded;

  beforeEach(async () => {
    const textGrammar = await lumine.packages.activatePackage("language-text");
    await textGrammar.resourceLoadPromise;
    jasmine.useRealClock();
    jasmine.attachToDOM(lumine.workspace.getElement());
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
    expect(listService).toBeUndefined();
    expect(lumine.packages.isPackageActive("autocomplete")).toBe(false);
    await lumine.packages.activatePackage("autocomplete");
    const retiredService = listService;
    expect(retiredService).toBeDefined();

    await lumine.packages.deactivatePackage("autocomplete");
    expect(listService).toBeUndefined();
    const { mainModule } = await lumine.packages.activatePackage("autocomplete");
    expect(listService).not.toBe(retiredService);
    const findSuggestions = spyOn(mainModule.autocompleteManager, "findSuggestions");
    expect(retiredService.activate(center)).toBeUndefined();
    expect(retiredService.cancel(center)).toBeUndefined();
    expect(findSuggestions).not.toHaveBeenCalled();
  });

  it("shows only the supplied suggestions in the requested watched mini editor", async () => {
    const { mainModule } = await lumine.packages.activatePackage("autocomplete");
    const { suggestionList } = mainModule.autocompleteManager;
    const editor = buildEmbeddedEditor();
    const getSuggestions = jasmine.createSpy("getSuggestions");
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
    expect(suggestionList.isActive()).toBe(false);
    registrations.add(watchEditor(editor, ["embedded"]));
    await listService.activate(editor, { suggestions });

    expect(suggestionList.activeEditor).toBe(editor);
    expect(suggestionList.items.map((item) => item.text)).toEqual(["word", "ward"]);
    expect(getSuggestions).not.toHaveBeenCalled();
    expect(center.element.classList.contains("autocomplete-active")).toBe(false);

    listService.cancel(center);
    expect(suggestionList.activeEditor).toBe(editor);
    listService.cancel(editor);
    expect(suggestionList.isActive()).toBe(false);
  });

  it("queries providers manually and cancels pending work only for the requested editor", async () => {
    await lumine.packages.activatePackage("autocomplete");
    const editor = buildEmbeddedEditor();
    registrations.add(watchEditor(editor, ["embedded"]));
    const getSuggestions = jasmine
      .createSpy("getSuggestions")
      .and.callFake(
        ({ signal }) =>
          new Promise((resolve) => signal.addEventListener("abort", () => resolve([]))),
      );
    registrations.add(
      lumine.packages.serviceHub.provide("autocomplete.provider", "1.0.0", {
        labels: ["embedded"],
        scopeSelector: "*",
        getSuggestions,
      }),
    );

    const request = listService.activate(editor);
    await conditionPromise(() => getSuggestions.calls.any());
    const [options] = getSuggestions.calls.mostRecent().args;
    expect(options.editor).toBe(editor);
    expect(options.activatedManually).toBe(true);
    listService.cancel(center);
    expect(options.signal.aborted).toBe(false);
    listService.cancel(editor);
    expect(options.signal.aborted).toBe(true);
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

    expect(editor.getText()).toBe("word");
    expect(center.getText()).toBe("");
  });
});
