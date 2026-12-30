const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
beforeEach(require("../../spec/spec-helper").prepare);
const ProviderManager = require("../../lib/provider-manager");

describe("Provider Manager", () => {
  let [providerManager, testProvider, registration] = [];

  beforeEach(() => {
    lumine.config.set("autocomplete.enableBuiltinProvider", true);
    providerManager = new ProviderManager();
    providerManager.initialize();
    testProvider = {
      getSuggestions(_options) {
        return [
          {
            text: "ohai",
            replacementPrefix: "ohai",
          },
        ];
      },
      scopeSelector: ".source.js",
      dispose() {},
    };
  });

  afterEach(() => {
    if (registration && registration.dispose) {
      registration.dispose();
    }
    registration = null;
    if (testProvider && testProvider.dispose) {
      testProvider.dispose();
    }
    testProvider = null;
    if (providerManager && providerManager.dispose) {
      providerManager.dispose();
    }
    providerManager = null;
  });

  it("ranks only eligible providers and keeps trigger snapshots independent of registration changes", (t) => {
    const labels = ["workspace-center"];
    const low = { scopeSelector: "*", getSuggestions: () => [] };
    const high = {
      ...low,
      inclusionPriority: 3,
      excludeLowerPriority: true,
      triggerCharacters: new Set(["."]),
    };
    const first = providerManager.registerProvider(low);
    const second = providerManager.registerProvider(high);
    const ranked = t.mock.method(providerManager.metadataForProvider(low), "getSpecificity");
    try {
      const selected = providerManager.applicableProviders(labels, "*");
      assert.ok(selected.length === 1 && selected[0] === high, "only the higher priority provider");
      assert.equal(ranked.mock.callCount(), 0);
      const snapshot = providerManager.getProvidersForLabels(labels);
      second.dispose();
      assert.ok(
        snapshot.some(({ provider }) => provider === high),
        "stable registration snapshot",
      );
      assert.equal(providerManager.hasTriggerCharacter(labels, "."), false);
      assert.ok(providerManager.applicableProviders(labels, "*").includes(low));
    } finally {
      second.dispose();
      first.dispose();
    }
  });

  describe("when no providers have been registered, and enableBuiltinProvider is true", () => {
    beforeEach(() => lumine.config.set("autocomplete.enableBuiltinProvider", true));

    it("is constructed correctly", () => {
      assert.notEqual(providerManager.providers, undefined);
      assert.notEqual(providerManager.subscriptions, undefined);
      assert.notEqual(providerManager.defaultProvider, undefined);
    });

    it("disposes correctly", () => {
      providerManager.dispose();
      assert.equal(providerManager.providers, null);
      assert.equal(providerManager.subscriptions, null);
      assert.equal(providerManager.defaultProvider, null);
    });

    it("registers the default provider for all scopes", () => {
      assert.equal(providerManager.applicableProviders(["workspace-center"], "*").length, 1);
      assert.equal(
        providerManager.applicableProviders(["workspace-center"], "*")[0],
        providerManager.defaultProvider,
      );
    });

    it("adds providers", () => {
      assert.deepEqual(providerManager.isProviderRegistered(testProvider), false);
      assert.equal(hasDisposable(providerManager.subscriptions, testProvider), false);

      providerManager.addProvider(testProvider);
      assert.deepEqual(providerManager.isProviderRegistered(testProvider), true);
      assert.equal(hasDisposable(providerManager.subscriptions, testProvider), true);
    });

    it("removes providers", () => {
      assert.ok(!providerManager.metadataForProvider(testProvider));
      assert.equal(hasDisposable(providerManager.subscriptions, testProvider), false);

      providerManager.addProvider(testProvider);
      assert.ok(providerManager.metadataForProvider(testProvider));
      assert.equal(hasDisposable(providerManager.subscriptions, testProvider), true);

      providerManager.removeProvider(testProvider);
      assert.ok(!providerManager.metadataForProvider(testProvider));
      assert.equal(hasDisposable(providerManager.subscriptions, testProvider), false);
    });

    it("can identify a provider with a missing getSuggestions", () => {
      let bogusProvider = {
        badgetSuggestions(_options) {},
        scopeSelector: ".source.js",
        dispose() {},
      };
      assert.deepEqual(providerManager.isValidProvider({}, 3), false);
      assert.deepEqual(providerManager.isValidProvider(bogusProvider, 3), false);
      assert.deepEqual(providerManager.isValidProvider(testProvider, 3), true);
    });

    it("can identify a provider with an invalid getSuggestions", () => {
      let bogusProvider = {
        getSuggestions: "yo, this is a bad handler",
        scopeSelector: ".source.js",
        dispose() {},
      };
      assert.deepEqual(providerManager.isValidProvider({}, 3), false);
      assert.deepEqual(providerManager.isValidProvider(bogusProvider, 3), false);
      assert.deepEqual(providerManager.isValidProvider(testProvider, 3), true);
    });

    it("can identify a provider with a missing scope selector", () => {
      let bogusProvider = {
        getSuggestions(_options) {},
        aSelector: ".source.js",
        dispose() {},
      };
      assert.deepEqual(providerManager.isValidProvider(bogusProvider, 3), false);
      assert.deepEqual(providerManager.isValidProvider(testProvider, 3), true);
    });

    it("can identify a provider with an invalid scope selector", () => {
      let bogusProvider = {
        getSuggestions(_options) {},
        scopeSelector: "",
        dispose() {},
      };
      assert.deepEqual(providerManager.isValidProvider(bogusProvider, 3), false);
      assert.deepEqual(providerManager.isValidProvider(testProvider, 3), true);

      bogusProvider = {
        getSuggestions(_options) {},
        scopeSelector: false,
        dispose() {},
      };

      assert.deepEqual(providerManager.isValidProvider(bogusProvider, 3), false);
    });

    it("names the legacy fields when a pre-5.0 provider is rejected", () => {
      const legacyProvider = {
        getSuggestions(_options) {},
        selector: ".source.python",
        disableForSelector: ".source.python .comment",
        dispose() {},
      };
      const errors = providerManager.providerValidationErrors(legacyProvider);
      assert.equal(
        errors.some((error) => error.includes("rename it to `scopeSelector`")),
        true,
      );
      assert.equal(
        errors.some((error) => error.includes("rename it to `disableForScopeSelector`")),
        true,
      );
    });

    it("rejects an invalid provider with literal provider context and validation diagnostics", () => {
      lumine.notifications.clear();
      const name = String.raw`C:\Projects\[demo]\_legacy`;
      const legacyProvider = {
        constructor: { name },
        getSuggestions(_options) {},
        selector: ".source.python",
        disableForSelector: ".source.python .comment",
        dispose() {},
      };
      const disposable = providerManager.registerProvider(legacyProvider);
      assert.ok(!providerManager.metadataForProvider(legacyProvider));
      assert.equal(typeof disposable.dispose, "function");

      const notifications = lumine.notifications.getNotifications();
      assert.equal(notifications.length, 1);
      assert.equal(notifications[0].getType(), "error");
      assert.equal(notifications[0].getMessage(), "Invalid autocomplete provider rejected");
      assert.equal(notifications[0].getOptions().detailCollapsed, true);
      assert.equal(
        notifications[0].getOptions().description,
        "A package registered an autocomplete provider that does not satisfy the `autocomplete.provider` service contract.",
      );
      assert.equal(
        notifications[0].getDetail(),
        `Provider: ${name}\n\n` +
          "`selector` is no longer supported; rename it to `scopeSelector`\n" +
          "`disableForSelector` is no longer supported; rename it to `disableForScopeSelector`",
      );
    });

    it("registers a valid provider", () => {
      assert.deepEqual(
        providerManager.applicableProviders(["workspace-center"], ".source.js").length,
        1,
      );
      assert.equal(
        providerManager
          .applicableProviders(["workspace-center"], ".source.js")
          .indexOf(testProvider),
        -1,
      );
      assert.ok(!providerManager.metadataForProvider(testProvider));

      registration = providerManager.registerProvider(testProvider);
      assert.deepEqual(
        providerManager.applicableProviders(["workspace-center"], ".source.js").length,
        2,
      );
      assert.notEqual(
        providerManager
          .applicableProviders(["workspace-center"], ".source.js")
          .indexOf(testProvider),
        -1,
      );
      assert.ok(providerManager.metadataForProvider(testProvider));
    });

    it("removes a registration", () => {
      assert.deepEqual(
        providerManager.applicableProviders(["workspace-center"], ".source.js").length,
        1,
      );
      assert.equal(
        providerManager
          .applicableProviders(["workspace-center"], ".source.js")
          .indexOf(testProvider),
        -1,
      );
      assert.ok(!providerManager.metadataForProvider(testProvider));

      registration = providerManager.registerProvider(testProvider);
      assert.deepEqual(
        providerManager.applicableProviders(["workspace-center"], ".source.js").length,
        2,
      );
      assert.notEqual(
        providerManager
          .applicableProviders(["workspace-center"], ".source.js")
          .indexOf(testProvider),
        -1,
      );
      assert.ok(providerManager.metadataForProvider(testProvider));
      registration.dispose();

      assert.deepEqual(
        providerManager.applicableProviders(["workspace-center"], ".source.js").length,
        1,
      );
      assert.equal(
        providerManager
          .applicableProviders(["workspace-center"], ".source.js")
          .indexOf(testProvider),
        -1,
      );
      assert.ok(!providerManager.metadataForProvider(testProvider));
    });

    it("does not create duplicate registrations for the same scope", () => {
      assert.deepEqual(
        providerManager.applicableProviders(["workspace-center"], ".source.js").length,
        1,
      );
      assert.equal(
        providerManager
          .applicableProviders(["workspace-center"], ".source.js")
          .indexOf(testProvider),
        -1,
      );
      assert.ok(!providerManager.metadataForProvider(testProvider));

      registration = providerManager.registerProvider(testProvider);
      assert.deepEqual(
        providerManager.applicableProviders(["workspace-center"], ".source.js").length,
        2,
      );
      assert.notEqual(
        providerManager
          .applicableProviders(["workspace-center"], ".source.js")
          .indexOf(testProvider),
        -1,
      );
      assert.ok(providerManager.metadataForProvider(testProvider));

      registration = providerManager.registerProvider(testProvider);
      assert.deepEqual(
        providerManager.applicableProviders(["workspace-center"], ".source.js").length,
        2,
      );
      assert.notEqual(
        providerManager
          .applicableProviders(["workspace-center"], ".source.js")
          .indexOf(testProvider),
        -1,
      );
      assert.ok(providerManager.metadataForProvider(testProvider));

      registration = providerManager.registerProvider(testProvider);
      assert.deepEqual(
        providerManager.applicableProviders(["workspace-center"], ".source.js").length,
        2,
      );
      assert.notEqual(
        providerManager
          .applicableProviders(["workspace-center"], ".source.js")
          .indexOf(testProvider),
        -1,
      );
      assert.ok(providerManager.metadataForProvider(testProvider));
    });

    it("does not register an invalid provider", () => {
      let bogusProvider = {
        getSuggestions: "yo, this is a bad handler",
        scopeSelector: ".source.js",
        dispose() {},
      };

      assert.deepEqual(
        providerManager.applicableProviders(["workspace-center"], ".source.js").length,
        1,
      );
      assert.equal(
        providerManager
          .applicableProviders(["workspace-center"], ".source.js")
          .indexOf(bogusProvider),
        -1,
      );
      assert.ok(!providerManager.metadataForProvider(bogusProvider));

      registration = providerManager.registerProvider(bogusProvider);
      assert.deepEqual(
        providerManager.applicableProviders(["workspace-center"], ".source.js").length,
        1,
      );
      assert.equal(
        providerManager
          .applicableProviders(["workspace-center"], ".source.js")
          .indexOf(bogusProvider),
        -1,
      );
      assert.ok(!providerManager.metadataForProvider(bogusProvider));
    });

    it("registers a provider with a blacklist", () => {
      testProvider = {
        getSuggestions(_options) {
          return [
            {
              text: "ohai",
              replacementPrefix: "ohai",
            },
          ];
        },
        scopeSelector: ".source.js",
        disableForScopeSelector: ".source.js .comment",
        dispose() {},
      };

      assert.deepEqual(providerManager.isValidProvider(testProvider, 3), true);

      assert.deepEqual(
        providerManager.applicableProviders(["workspace-center"], ".source.js").length,
        1,
      );
      assert.equal(
        providerManager
          .applicableProviders(["workspace-center"], ".source.js")
          .indexOf(testProvider),
        -1,
      );
      assert.ok(!providerManager.metadataForProvider(testProvider));

      registration = providerManager.registerProvider(testProvider);
      assert.deepEqual(
        providerManager.applicableProviders(["workspace-center"], ".source.js").length,
        2,
      );
      assert.notEqual(
        providerManager
          .applicableProviders(["workspace-center"], ".source.js")
          .indexOf(testProvider),
        -1,
      );
      assert.ok(providerManager.metadataForProvider(testProvider));
    });
  });

  describe("when no providers have been registered, and enableBuiltinProvider is false", () => {
    beforeEach(() => lumine.config.set("autocomplete.enableBuiltinProvider", false));

    it("does not register the default provider for all scopes", () => {
      assert.equal(providerManager.applicableProviders(["workspace-center"], "*").length, 0);
      assert.deepEqual(providerManager.defaultProvider, null);
      assert.deepEqual(providerManager.defaultProviderRegistration, null);
    });
  });

  describe("when providers have been registered", () => {
    let [testProvider1, testProvider2, testProvider3, testProvider4, testProvider5] = [];

    beforeEach(() => {
      lumine.config.set("autocomplete.enableBuiltinProvider", true);
      providerManager = new ProviderManager();
      providerManager.initialize();

      testProvider1 = {
        scopeSelector: ".source.js",
        getSuggestions(_options) {
          return [
            {
              text: "ohai2",
              replacementPrefix: "ohai2",
            },
          ];
        },
        dispose() {},
      };

      testProvider2 = {
        scopeSelector: ".source.js .variable.js",
        disableForScopeSelector: ".source.js .variable.js .comment2",
        getSuggestions(_options) {
          return [
            {
              text: "ohai2",
              replacementPrefix: "ohai2",
            },
          ];
        },
        dispose() {},
      };

      testProvider3 = {
        scopeSelector: "*",
        getSuggestions(_options) {
          return [
            {
              text: "ohai3",
              replacementPrefix: "ohai3",
            },
          ];
        },
        dispose() {},
      };

      testProvider4 = {
        labels: ["workspace-center", "label1"],
        scopeSelector: ".source.js .comment",
        getSuggestions(_options) {
          return [
            {
              text: "ohai4",
              replacementPrefix: "ohai4",
            },
          ];
        },
        dispose() {},
      };

      testProvider5 = {
        labels: ["label1"],
        scopeSelector: "*",
        getSuggestions(_options) {
          return [
            {
              text: "ohai5",
              replacementPrefix: "ohai5",
            },
          ];
        },
        dispose() {},
      };

      providerManager.registerProvider(testProvider1);
      providerManager.registerProvider(testProvider2);
      providerManager.registerProvider(testProvider3);
      providerManager.registerProvider(testProvider4);
      providerManager.registerProvider(testProvider5);
    });

    it("returns providers in the correct order for the given scope chain and labels", () => {
      let { defaultProvider } = providerManager;

      let providers = providerManager.applicableProviders(["workspace-center"], ".source.other");
      assert.equal(providers.length, 2);
      assert.deepEqual(providers[0], testProvider3);
      assert.deepEqual(providers[1], defaultProvider);

      providers = providerManager.applicableProviders(["workspace-center"], ".source.js");
      assert.equal(providers.length, 3);
      assert.deepEqual(providers[0], testProvider1);
      assert.deepEqual(providers[1], testProvider3);
      assert.deepEqual(providers[2], defaultProvider);

      providers = providerManager.applicableProviders(["workspace-center"], ".source.js .comment");
      assert.equal(providers.length, 4);
      assert.deepEqual(providers[0], testProvider4);
      assert.deepEqual(providers[1], testProvider1);
      assert.deepEqual(providers[2], testProvider3);
      assert.deepEqual(providers[3], defaultProvider);

      providers = providerManager.applicableProviders(
        ["workspace-center"],
        ".source.js .variable.js",
      );
      assert.equal(providers.length, 4);
      assert.deepEqual(providers[0], testProvider2);
      assert.deepEqual(providers[1], testProvider1);
      assert.deepEqual(providers[2], testProvider3);
      assert.deepEqual(providers[3], defaultProvider);

      providers = providerManager.applicableProviders(["workspace-center"], ".source.js .other.js");
      assert.equal(providers.length, 3);
      assert.deepEqual(providers[0], testProvider1);
      assert.deepEqual(providers[1], testProvider3);
      assert.deepEqual(providers[2], defaultProvider);

      providers = providerManager.applicableProviders(["label1"], ".source.js .comment");
      assert.equal(providers.length, 2);
      assert.deepEqual(providers[0], testProvider4);
      assert.deepEqual(providers[1], testProvider5);

      providers = providerManager.applicableProviders(
        ["label1", "workspace-center"],
        ".source.js .comment",
      );
      assert.equal(providers.length, 5);
    });

    it("does not return providers if the scopeChain exactly matches a global blacklist item", () => {
      assert.equal(
        providerManager.applicableProviders(["workspace-center"], ".source.js .comment").length,
        4,
      );
      lumine.config.set("autocomplete.scopeBlacklist", [".source.js .comment"]);
      assert.equal(
        providerManager.applicableProviders(["workspace-center"], ".source.js .comment").length,
        0,
      );
    });

    it("does not return providers if the scopeChain matches a global blacklist item with a wildcard", () => {
      assert.equal(
        providerManager.applicableProviders(["workspace-center"], ".source.js .comment").length,
        4,
      );
      lumine.config.set("autocomplete.scopeBlacklist", [".source.js *"]);
      assert.equal(
        providerManager.applicableProviders(["workspace-center"], ".source.js .comment").length,
        0,
      );
    });

    it("does not return providers if the scopeChain matches a global blacklist item with a wildcard one level of depth below the current scope", () => {
      assert.equal(
        providerManager.applicableProviders(["workspace-center"], ".source.js .comment").length,
        4,
      );
      lumine.config.set("autocomplete.scopeBlacklist", [".source.js *"]);
      assert.equal(
        providerManager.applicableProviders(["workspace-center"], ".source.js .comment .other")
          .length,
        0,
      );
    });

    it("does return providers if the scopeChain does not match a global blacklist item with a wildcard", () => {
      assert.equal(
        providerManager.applicableProviders(["workspace-center"], ".source.js .comment").length,
        4,
      );
      lumine.config.set("autocomplete.scopeBlacklist", [".source.coffee *"]);
      assert.equal(
        providerManager.applicableProviders(["workspace-center"], ".source.js .comment").length,
        4,
      );
    });

    it("filters a provider if the scopeChain matches a provider blacklist item", () => {
      let { defaultProvider } = providerManager;

      let providers = providerManager.applicableProviders(
        ["workspace-center"],
        ".source.js .variable.js .other.js",
      );
      assert.equal(providers.length, 4);
      assert.deepEqual(providers[0], testProvider2);
      assert.deepEqual(providers[1], testProvider1);
      assert.deepEqual(providers[2], testProvider3);
      assert.deepEqual(providers[3], defaultProvider);

      providers = providerManager.applicableProviders(
        ["workspace-center"],
        ".source.js .variable.js .comment2.js",
      );
      assert.equal(providers.length, 3);
      assert.deepEqual(providers[0], testProvider1);
      assert.deepEqual(providers[1], testProvider3);
      assert.deepEqual(providers[2], defaultProvider);
    });
  });

  describe("when inclusion priorities are used", () => {
    let [
      accessoryProvider1,
      accessoryProvider2,
      verySpecificProvider,
      mainProvider,
      defaultProvider,
    ] = [];

    beforeEach(() => {
      lumine.config.set("autocomplete.enableBuiltinProvider", true);
      providerManager = new ProviderManager();
      providerManager.initialize();
      defaultProvider = providerManager.defaultProvider;

      accessoryProvider1 = {
        scopeSelector: "*",
        inclusionPriority: 2,
        getSuggestions(_options) {},
        dispose() {},
      };

      accessoryProvider2 = {
        scopeSelector: ".source.js",
        inclusionPriority: 2,
        excludeLowerPriority: false,
        getSuggestions(_options) {},
        dispose() {},
      };

      verySpecificProvider = {
        scopeSelector: ".source.js .comment",
        inclusionPriority: 2,
        excludeLowerPriority: true,
        getSuggestions(_options) {},
        dispose() {},
      };

      mainProvider = {
        scopeSelector: ".source.js",
        inclusionPriority: 1,
        excludeLowerPriority: true,
        getSuggestions(_options) {},
        dispose() {},
      };

      providerManager.registerProvider(accessoryProvider1);
      providerManager.registerProvider(accessoryProvider2);
      providerManager.registerProvider(verySpecificProvider);
      providerManager.registerProvider(mainProvider);
    });

    it("returns the default provider and higher when nothing with a higher proirity is excluding the lower", () => {
      let providers = providerManager.applicableProviders(["workspace-center"], ".source.coffee");
      assert.equal(providers.length, 2);
      assert.deepEqual(providers[0], accessoryProvider1);
      assert.deepEqual(providers[1], defaultProvider);
    });

    it("exclude the lower priority provider, the default, when one with a higher proirity excludes the lower", () => {
      let providers = providerManager.applicableProviders(["workspace-center"], ".source.js");
      assert.equal(providers.length, 3);
      assert.deepEqual(providers[0], accessoryProvider2);
      assert.deepEqual(providers[1], mainProvider);
      assert.deepEqual(providers[2], accessoryProvider1);
    });

    it("excludes the all lower priority providers when multiple providers of lower priority", () => {
      let providers = providerManager.applicableProviders(
        ["workspace-center"],
        ".source.js .comment",
      );
      assert.equal(providers.length, 3);
      assert.deepEqual(providers[0], verySpecificProvider);
      assert.deepEqual(providers[1], accessoryProvider2);
      assert.deepEqual(providers[2], accessoryProvider1);
    });
  });

  describe("when suggestionPriorities are the same", () => {
    let [provider1, provider2, provider3] = [];
    beforeEach(() => {
      lumine.config.set("autocomplete.enableBuiltinProvider", true);
      providerManager = new ProviderManager();
      providerManager.initialize();

      provider1 = {
        scopeSelector: "*",
        suggestionPriority: 2,
        getSuggestions(_options) {},
        dispose() {},
      };

      provider2 = {
        scopeSelector: ".source.js",
        suggestionPriority: 3,
        getSuggestions(_options) {},
        dispose() {},
      };

      provider3 = {
        scopeSelector: ".source.js .comment",
        suggestionPriority: 2,
        getSuggestions(_options) {},
        dispose() {},
      };

      providerManager.registerProvider(provider1);
      providerManager.registerProvider(provider2);
      providerManager.registerProvider(provider3);
    });

    it("sorts by specificity", () => {
      let providers = providerManager.applicableProviders(
        ["workspace-center"],
        ".source.js .comment",
      );
      assert.equal(providers.length, 4);
      assert.deepEqual(providers[0], provider2);
      assert.deepEqual(providers[1], provider3);
      assert.deepEqual(providers[2], provider1);
    });
  });
});

var hasDisposable = (compositeDisposable, disposable) => {
  if (
    compositeDisposable &&
    compositeDisposable.disposables &&
    compositeDisposable.disposables.has
  ) {
    return compositeDisposable.disposables.has(disposable);
  }
  if (
    compositeDisposable &&
    compositeDisposable.disposables &&
    compositeDisposable.disposables.indexOf
  ) {
    return compositeDisposable.disposables.indexOf(disposable) > -1;
  }

  return false;
};
