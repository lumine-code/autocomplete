const { describe, beforeEach, mock, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
beforeEach(require("../../spec/spec-helper").prepare);
const { typeText } = require("../../spec/editor-input");

describe("Dynamically enabled autocomplete providers", () => {
  let manager, providerManager, editor, provider, registration, fallback;

  beforeEach(async () => {
    const textGrammarPackage = await lumine.packages.activatePackage("language-text");
    await textGrammarPackage.resourceLoadPromise;
    lumine.config.set("autocomplete.enableBuiltinProvider", true);
    lumine.config.set("autocomplete.enableAutoActivation", false);
    lumine.config.set("autocomplete.autoActivationDelay", 0);
    globalThis.attachToDOM(lumine.views.getView(lumine.workspace));
    editor = await lumine.workspace.open("");
    const pack = await lumine.packages.activatePackage("autocomplete");
    manager = pack.mainModule.autocompleteManager;
    // These specs exercise requests after preparation; cold input has its own suite.
    await manager.prepareCompletion();
    providerManager = manager.providerManager;
    lumine.views.getView(editor).focus();
    editor.setText("a");
    editor.moveToEndOfLine();

    fallback = providerManager.defaultProvider;
    const getSuggestionsResult = [{ text: "alpha" }];
    mock.method(fallback, "getSuggestions", () => getSuggestionsResult);
    const result = [{ text: "active" }];
    provider = {
      enabled: false,
      scopeSelector: "*",
      inclusionPriority: 10,
      suggestionPriority: 10,
      excludeLowerPriority: true,
      getSuggestions: mock.fn(() => result),
    };
    registration = pack.mainModule.consumeAutocomplete(provider);
  });

  afterEach(() => {
    manager.cancelSuggestions();
    registration.dispose();
  });

  const requestSuggestions = () => {
    manager.shouldDisplaySuggestions = true;
    return manager.findSuggestions(false);
  };

  it("does not query a disabled provider or let it exclude the built-in fallback", async () => {
    await requestSuggestions();

    assert.equal(provider.getSuggestions.mock.callCount(), 0);
    assert.equal(fallback.getSuggestions.mock.callCount(), 1);
    assert.deepEqual(
      manager.suggestionList.items.map((item) => item.text),
      ["alpha"],
    );
  });

  it("releases the previous popup when the last eligible provider is disabled", async () => {
    lumine.config.set("autocomplete.enableBuiltinProvider", false);
    provider.enabled = true;
    await requestSuggestions();
    assert.equal(manager.suggestionList.isActive(), true);

    provider.enabled = false;
    typeText(editor, "b");
    await manager.currentSuggestionsPromise;
    assert.equal(provider.getSuggestions.mock.callCount(), 1);
    assert.equal(manager.suggestionList.isActive(), false);
    assert.equal(manager.suggestionList.items, null);
    assert.equal(editor.getElement().classList.contains("autocomplete-active"), false);
  });

  it("retires the popup and pending refresh when the file becomes blacklisted", async () => {
    editor.getBuffer().setPath("example.txt");
    provider.enabled = true;
    await requestSuggestions();
    assert.equal(manager.suggestionList.isActive(), true);
    const pending = Promise.withResolvers();
    provider.getSuggestions.mock.mockImplementation(() => pending.promise);
    const refresh = requestSuggestions();
    const { signal } = provider.getSuggestions.mock.calls.at(-1).arguments[0];
    assert.equal(signal.aborted, false);

    lumine.config.set("autocomplete.fileBlacklist", ["*.txt"]);
    pending.resolve([{ text: "abandoned" }]);
    await refresh;
    assert.equal(signal.aborted, true);
    assert.equal(manager.suggestionList.isActive(), false);
    assert.equal(manager.suggestionList.items, null);
  });

  it("re-reads an enabled getter and resumes without another registration", async () => {
    let enabled = false;
    Object.defineProperty(provider, "enabled", { get: () => enabled });
    const metadata = providerManager.metadataForProvider(provider);
    await requestSuggestions();
    assert.equal(provider.getSuggestions.mock.callCount(), 0);

    enabled = true;
    await requestSuggestions();
    assert.equal(provider.getSuggestions.mock.callCount(), 1);
    assert.deepEqual(
      manager.suggestionList.items.map((item) => item.text),
      ["active"],
    );
    assert.equal(fallback.getSuggestions.mock.callCount(), 1);
    assert.equal(providerManager.metadataForProvider(provider), metadata);

    enabled = false;
    await requestSuggestions();
    assert.equal(provider.getSuggestions.mock.callCount(), 1);
    assert.equal(fallback.getSuggestions.mock.callCount(), 2);
    assert.deepEqual(
      manager.suggestionList.items.map((item) => item.text),
      ["alpha"],
    );
  });

  it("keeps the previous behavior for every enabled value except explicit false", () => {
    for (const enabled of [undefined, null, 0, "", true]) {
      provider.enabled = enabled;
      assert.deepEqual(providerManager.applicableProviders(["workspace-center"], ".text.plain"), [
        provider,
      ]);
    }
    delete provider.enabled;
    assert.deepEqual(providerManager.applicableProviders(["workspace-center"], ".text.plain"), [
      provider,
    ]);
  });

  it("declines before consulting scope selectors or ranking fields", () => {
    const metadata = providerManager.metadataForProvider(provider);
    for (const property of ["scopeSelectors", "disableForScopeSelectors"]) {
      Object.defineProperty(metadata, property, {
        get() {
          throw new Error(`Disabled provider consulted ${property}`);
        },
      });
    }
    for (const property of ["suggestionPriority", "inclusionPriority", "excludeLowerPriority"]) {
      Object.defineProperty(provider, property, {
        get() {
          throw new Error(`Disabled provider consulted ${property}`);
        },
      });
    }

    assert.deepEqual(providerManager.applicableProviders(["workspace-center"], ".text.plain"), [
      fallback,
    ]);
  });

  it("does not activate on a disabled provider's trigger characters", () => {
    provider.triggerCharacters = new Set(["."]);
    typeText(editor, ".");
    assert.equal(provider.getSuggestions.mock.callCount(), 0);
    assert.equal(fallback.getSuggestions.mock.callCount(), 0);

    provider.enabled = true;
    typeText(editor, ".");
    assert.equal(provider.getSuggestions.mock.callCount(), 1);
  });
});
